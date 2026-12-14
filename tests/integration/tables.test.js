// Review tables: "process once, update only what changes".
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer, client, newCase, auditActions } from "../helpers/server.js";

let srv;
let api;
before(async () => {
  srv = await startServer();
  api = client(srv.url);
});
after(async () => srv?.stop());

const DOCS = [
  {
    name: "Statement - Ana Diaz.txt",
    text: `STATEMENT OF ANA DIAZ (fictional)

At about 2140 hours I saw a man in a green parka and black beanie break the window of the pharmacy.

I was across the street at the bus stop under a working streetlight, about 40 feet away.

He carried a grey duffel bag. I would recognise him again, I am sure of it.`,
  },
  {
    name: "Officer report - Officer Lin.txt",
    text: `REPORT OF OFFICER B. LIN (fictional)

I arrived at the pharmacy at 2152 hours and found the front window broken.

A grey duffel bag containing pill bottles was recovered in the alley and booked as item 3.

The suspect was described to me as wearing a green parka.`,
  },
];

async function setup() {
  const c = await newCase(api);
  const sources = await api.upload(c.id, DOCS.map((d) => ({ name: d.name, text: d.text })));
  const t = await api.post(`/api/cases/${c.id}/tables`, { template: "witness_accounts" });
  return { c, sources, t };
}

const getTable = async (caseId, id) => (await api.get(`/api/cases/${caseId}`)).tables.find((x) => x.id === id);

test("create from template: columns copied, rows default to all, audited", async () => {
  const { c, t } = await setup();
  assert.deepEqual(t.columns.map((x) => x.id), ["times", "description", "identification", "vantage", "property"]);
  assert.equal(t.rows, "all");
  assert.deepEqual(t.cells, {});
  assert.ok((await auditActions(api, c.id)).includes("table.created"));
});

test("create validates columns and filters foreign rows", async () => {
  const c = await newCase(api);
  assert.equal((await api.call("POST", `/api/cases/${c.id}/tables`, { columns: [{ label: "No question" }] })).status, 400);
  const t = await api.post(`/api/cases/${c.id}/tables`, { title: "Custom", columns: [{ label: "Vehicle", question: "What vehicle?" }, { label: "Vehicle", question: "Plate?" }], rows: ["SRC-hale-ir"] });
  assert.deepEqual(t.columns.map((x) => x.id), ["vehicle", "vehicle_"], "duplicate labels get unique ids");
  assert.deepEqual(t.rows, [], "a source from another case is dropped");
});

test("first fill fills every cell with citations into the row's own source", async () => {
  const { c, sources, t } = await setup();
  const r = await api.post(`/api/tables/${t.id}/fill`);
  assert.equal(r.mode, "offline");
  assert.equal(r.rows, 2);
  assert.equal(r.reused, 0);
  assert.equal(r.filled + r.notStated + r.unsupported, 10);
  assert.deepEqual(r.errors, []);
  const tt = await getTable(c.id, t.id);
  assert.equal(Object.keys(tt.cells).length, 10);
  for (const s of sources) {
    for (const col of tt.columns) {
      const cell = tt.cells[`${s.id}::${col.id}`];
      assert.ok(cell, `${s.id}::${col.id}`);
      assert.equal(cell.review, "unreviewed");
      assert.equal(cell.sourceSha, s.sha256);
      assert.equal(cell.question, col.question);
      assert.ok(cell.passageIds.every((id) => id.startsWith(`${s.id}.`)), "cells cite only their row's source");
      if (cell.status === "filled") assert.ok(cell.passageIds.length > 0);
    }
  }
  assert.ok((await auditActions(api, c.id)).includes("table.filled"));
});

test("second fill reuses every cell and changes nothing", async () => {
  const { c, t } = await setup();
  await api.post(`/api/tables/${t.id}/fill`);
  const before1 = await getTable(c.id, t.id);
  const r = await api.post(`/api/tables/${t.id}/fill`);
  assert.equal(r.rows, 0);
  assert.equal(r.reused, 10);
  assert.equal(r.filled + r.notStated + r.unsupported, 0);
  assert.deepEqual((await getTable(c.id, t.id)).cells, before1.cells);
});

test("adding a column fills only the new column's cells", async () => {
  const { c, t } = await setup();
  await api.post(`/api/tables/${t.id}/fill`);
  const before1 = await getTable(c.id, t.id);
  await api.patch(`/api/tables/${t.id}`, { addColumn: { label: "Vehicle", question: "What vehicle is mentioned?" } });
  const r = await api.post(`/api/tables/${t.id}/fill`);
  assert.equal(r.reused, 10);
  assert.equal(r.filled + r.notStated + r.unsupported, 2);
  const after1 = await getTable(c.id, t.id);
  for (const [k, v] of Object.entries(before1.cells)) assert.deepEqual(after1.cells[k], v, k);
  assert.equal(Object.keys(after1.cells).filter((k) => k.endsWith("::vehicle")).length, 2);
});

test("a new source becomes a new row; only its cells are filled", async () => {
  const { c, t } = await setup();
  await api.post(`/api/tables/${t.id}/fill`);
  await api.upload(c.id, [{ name: "Note.txt", text: "Detective note.\n\nCanvass at 2300 hours found no cameras." }]);
  const r = await api.post(`/api/tables/${t.id}/fill`);
  assert.equal(r.rows, 1);
  assert.equal(r.reused, 10);
  assert.equal(r.filled + r.notStated + r.unsupported, 5);
});

test("cell review: accept, edit, reject (needs a note), reopen; all audited", async () => {
  const { c, sources, t } = await setup();
  await api.post(`/api/tables/${t.id}/fill`);
  const row = sources[0].id;
  const cellUrl = `/api/tables/${t.id}/cell`;
  assert.equal((await api.call("PATCH", cellUrl, { row, col: "nope", action: "accept" })).status, 400, "unfilled cell");
  assert.equal((await api.call("PATCH", cellUrl, { row, col: "times", action: "approve" })).status, 400);
  assert.equal((await api.call("PATCH", cellUrl, { row, col: "times", action: "reject" })).status, 400, "reject needs a note");
  assert.equal((await api.call("PATCH", cellUrl, { row, col: "times", action: "reject", note: "   " })).status, 400);
  assert.equal((await api.call("PATCH", cellUrl, { row, col: "times", action: "edit", value: " " })).status, 400);

  const acc = await api.patch(cellUrl, { row, col: "times", action: "accept" });
  assert.equal(acc.review, "accepted");
  const ed = await api.patch(cellUrl, { row, col: "description", action: "edit", value: "Green parka, black beanie." });
  assert.equal(ed.review, "edited");
  assert.equal(ed.value, "Green parka, black beanie.");
  assert.ok(ed.history.at(-1).before !== undefined);
  const rej = await api.patch(cellUrl, { row, col: "property", action: "reject", note: "Wrong item." });
  assert.equal(rej.review, "rejected");
  assert.equal(rej.history.at(-1).note, "Wrong item.");
  const re = await api.patch(cellUrl, { row, col: "property", action: "reopen" });
  assert.equal(re.review, "unreviewed");
  const acts = await auditActions(api, c.id);
  for (const x of ["table.cell_accepted", "table.cell_edited", "table.cell_rejected", "table.cell_unreviewed"]) assert.ok(acts.includes(x), x);
});

test("reviewed cells are never overwritten: a changed question marks them stale instead", async () => {
  const { c, sources, t } = await setup();
  await api.post(`/api/tables/${t.id}/fill`);
  const [r0, r1] = sources.map((s) => s.id);
  await api.patch(`/api/tables/${t.id}/cell`, { row: r0, col: "description", action: "edit", value: "Reviewer's own wording." });
  await api.patch(`/api/tables/${t.id}/cell`, { row: r1, col: "description", action: "accept" });
  const accepted = (await getTable(c.id, t.id)).cells[`${r1}::description`];
  await api.patch(`/api/tables/${t.id}`, { updateColumn: { id: "description", question: "Describe the suspect's clothing and build." } });
  const r = await api.post(`/api/tables/${t.id}/fill`);
  assert.equal(r.filled + r.notStated + r.unsupported, 0, "both description cells are reviewed, so nothing is re-extracted");
  const tt = await getTable(c.id, t.id);
  assert.equal(tt.cells[`${r0}::description`].value, "Reviewer's own wording.");
  assert.equal(tt.cells[`${r0}::description`].stale, "question_changed");
  assert.equal(tt.cells[`${r1}::description`].value, accepted.value);
  assert.equal(tt.cells[`${r1}::description`].stale, "question_changed");
  // Re-accepting clears the stale flag and adopts the new question.
  const reacc = await api.patch(`/api/tables/${t.id}/cell`, { row: r1, col: "description", action: "accept" });
  assert.equal(reacc.stale, undefined);
  assert.equal(reacc.question, "Describe the suspect's clothing and build.");
});

test("unreviewed cells ARE refreshed when the question changes", async () => {
  const { c, t } = await setup();
  await api.post(`/api/tables/${t.id}/fill`);
  await api.patch(`/api/tables/${t.id}`, { updateColumn: { id: "property", question: "What bag or container is mentioned?" } });
  const r = await api.post(`/api/tables/${t.id}/fill`);
  assert.equal(r.filled + r.notStated + r.unsupported, 2);
  assert.equal(r.reused, 8);
  const tt = await getTable(c.id, t.id);
  for (const [k, v] of Object.entries(tt.cells)) if (k.endsWith("::property")) assert.equal(v.question, "What bag or container is mentioned?");
});

test("rename / remove column / delete table are audited", async () => {
  const { c, t } = await setup();
  const up = await api.patch(`/api/tables/${t.id}`, { title: "Renamed", removeColumn: "vantage" });
  assert.equal(up.title, "Renamed");
  assert.ok(!up.columns.some((x) => x.id === "vantage"));
  await api.del(`/api/tables/${t.id}`);
  // Deleting archives the table (its reviewed cells stay in the record) and
  // it can no longer be changed until it is restored.
  assert.equal((await api.call("POST", `/api/tables/${t.id}/fill`)).status, 400);
  assert.ok(!(await api.get(`/api/cases/${c.id}`)).tables.some((x) => x.id === t.id), "hidden from the case");
  await api.post(`/api/tables/${t.id}/unarchive`);
  assert.ok((await api.get(`/api/cases/${c.id}`)).tables.some((x) => x.id === t.id), "restore brings it back");
  const acts = await auditActions(api, c.id);
  assert.ok(acts.includes("table.updated") && acts.includes("table.archived") && acts.includes("table.unarchived"));
});

test("every mutating endpoint appends exactly one audit entry", async () => {
  const c = await newCase(api);
  const count = async () => (await api.get(`/api/cases/${c.id}/audit`)).length;
  const [s] = await api.upload(c.id, [{ name: DOCS[0].name, text: DOCS[0].text }]);
  const pid = (n) => `${s.id}.p00${n}`;
  let state = {};
  const steps = [
    ["patch case", () => api.patch(`/api/cases/${c.id}`, { status: "Charged" })],
    ["analyze", () => api.post(`/api/sources/${s.id}/analyze`)],
    ["ask", () => api.post(`/api/cases/${c.id}/ask`, { question: "What bag?" })],
    ["challenge", () => api.post(`/api/cases/${c.id}/challenge`, { theory: "x" })],
    ["create assertion", async () => (state.a = await api.post(`/api/cases/${c.id}/assertions`, { text: "Diaz saw a green parka.", support: [pid(2)] }))],
    ["review assertion", () => api.patch(`/api/assertions/${state.a.id}`, { action: "flag", note: "Check lighting." })],
    ["create event", async () => (state.e = await api.post(`/api/cases/${c.id}/events`, { title: "Window broken", passageId: pid(2) }))],
    ["update event", () => api.patch(`/api/events/${state.e.id}`, { state: "confirmed" })],
    ["create issue", async () => (state.i = await api.post(`/api/cases/${c.id}/issues`, { label: "Entry" }))],
    ["update issue", () => api.patch(`/api/issues/${state.i.id}`, { addMissing: "Pharmacy CCTV" })],
    ["manual contradiction", async () => (state.x = await api.post(`/api/cases/${c.id}/contradictions`, { a: pid(2), b: pid(4), category: "ambiguity", description: "d" }))],
    ["review contradiction", () => api.patch(`/api/contradictions/${state.x.id}`, { disposition: "not_material", rationale: "r" })],
    ["scan", () => api.post(`/api/cases/${c.id}/contradictions/scan`)],
    ["flag disclosure", async () => (state.d = await api.post(`/api/cases/${c.id}/disclosures`, { passageId: pid(3), concern: "potential_impeachment" }))],
    ["decide disclosure", () => api.patch(`/api/disclosures/${state.d.id}`, { status: "needs_supervisor" })],
    ["create table", async () => (state.t = await api.post(`/api/cases/${c.id}/tables`, { template: "witness_accounts" }))],
    ["fill table", () => api.post(`/api/tables/${state.t.id}/fill`)],
    ["review cell", () => api.patch(`/api/tables/${state.t.id}/cell`, { row: s.id, col: "times", action: "accept" })],
    ["update table", () => api.patch(`/api/tables/${state.t.id}`, { title: "T2" })],
    ["delete table", () => api.del(`/api/tables/${state.t.id}`)],
    ["board note", () => api.call("PUT", `/api/cases/${c.id}/board`, { notes: [{ id: "n1", text: "hi" }] })],
    ["upload", () => api.upload(c.id, [{ name: "n.txt", text: "New note at 2201 hours." }])],
  ];
  for (const [name, fn] of steps) {
    const n0 = await count();
    await fn();
    assert.equal(await count(), n0 + 1, `${name} should add exactly one audit entry`);
  }
});

test("board: moving cards only (layout) is deliberately not audited", async () => {
  const c = await newCase(api);
  const n0 = (await api.get(`/api/cases/${c.id}/audit`)).length;
  await api.call("PUT", `/api/cases/${c.id}/board`, { positions: { "SRC-x": { x: 10, y: 20 } } });
  assert.equal((await api.get(`/api/cases/${c.id}/audit`)).length, n0);
});
