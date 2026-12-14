// HTTP API against a real server process on a free port with a fresh,
// seeded temp data folder. Each test creates its own case unless it only
// reads the seeded demo data.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer, client, newCase, auditActions, PARALEGAL } from "../helpers/server.js";

let srv;
let api;
before(async () => {
  srv = await startServer();
  api = client(srv.url);
});
after(async () => srv?.stop());

const DOC = `WRITTEN STATEMENT OF JANE ROE (fictional)

At about 2245 hours I saw a man in a red jacket leave the store.

He got into a white van and drove east on Main Street.

I did not see his face.`;

test("status reports offline mode", async () => {
  const s = await api.get("/api/status");
  assert.equal(s.ai.mode, "offline");
});

test("lists the seeded demo cases with counts", async () => {
  const cases = await api.get("/api/cases");
  const ids = cases.map((c) => c.id);
  assert.ok(ids.includes("CASE-hale"));
  assert.ok(!ids.includes("CASE-ramirez"), "another office's case is not listed, even to an administrator");
  const hale = cases.find((c) => c.id === "CASE-hale");
  for (const k of ["sources", "failed", "unreviewed", "openContradictions", "pendingDisclosures"]) assert.equal(typeof hale.counts[k], "number", k);
  assert.ok(hale.counts.failed >= 2, "seed includes unsupported/failed sources");
});

test("get case returns the full bundle and mode-filtered templates", async () => {
  const b = await api.get("/api/cases/CASE-hale");
  for (const k of ["case", "sources", "passages", "assertions", "events", "issues", "contradictions", "disclosures", "qa", "tables", "templates"]) assert.ok(k in b, k);
  const tpl = b.templates.map((t) => t.id);
  assert.ok(tpl.includes("witness_accounts"));
  assert.ok(!tpl.includes("termination_accounts"), "professional template hidden in a prosecution case");
  // Every passage belongs to a source in the same case.
  const srcIds = new Set(b.sources.map((s) => s.id));
  assert.ok(b.passages.every((p) => srcIds.has(p.sourceId) && p.caseId === "CASE-hale"));
});

test("unknown case is 404 with a JSON error", async () => {
  const r = await api.call("GET", "/api/cases/CASE-nope");
  assert.equal(r.status, 404);
  assert.match(r.data.error, /not found/);
});

test("create case validates mode and title", async () => {
  assert.equal((await api.call("POST", "/api/cases", { mode: "civil", title: "x" })).status, 400);
  assert.equal((await api.call("POST", "/api/cases", { mode: "prosecution", title: "   " })).status, 400);
  const c = await newCase(api);
  assert.match(c.id, /^CASE-/);
  assert.equal(c.status, "Open");
  assert.deepEqual(await auditActions(api, c.id), ["case.created"]);
});

test("patch case only applies allowed fields", async () => {
  const c = await newCase(api);
  const out = await api.patch(`/api/cases/${c.id}`, { title: "Renamed (fictional)", id: "CASE-hijack", mode: "professional" });
  assert.equal(out.title, "Renamed (fictional)");
  assert.equal(out.id, c.id);
  assert.equal(out.mode, "prosecution");
  assert.ok((await auditActions(api, c.id)).includes("case.updated"));
});

test("upload a text source: passages created with stable IDs and audit entry", async () => {
  const c = await newCase(api);
  const [s] = await api.upload(c.id, [{ name: "Roe statement.txt", text: DOC }], { kind: "witness_statement", custodian: "Det. Fictional" });
  assert.equal(s.status, "processed");
  assert.equal(s.passageCount, 4);
  assert.equal(s.kind, "witness_statement");
  assert.equal(s.custodian, "Det. Fictional");
  const b = await api.get(`/api/cases/${c.id}`);
  const ps = b.passages.filter((p) => p.sourceId === s.id);
  assert.deepEqual(ps.map((p) => p.id), [1, 2, 3, 4].map((n) => `${s.id}.p00${n}`));
  assert.equal(ps[1].text, "At about 2245 hours I saw a man in a red jacket leave the store.");
  const audit = await api.get(`/api/cases/${c.id}/audit`);
  const ing = audit.find((a) => a.action === "source.ingested");
  assert.equal(ing.target, s.id);
  assert.equal(ing.detail.passages, 4);
  assert.equal(ing.actor, "Test DDA");
});

test("upload multiple files and a duplicate in one request", async () => {
  const c = await newCase(api);
  const out = await api.upload(c.id, [{ name: "a.txt", text: DOC }, { name: "b.txt", text: DOC }, { name: "c.md", text: "# Note\n\nOfficer arrived 2250 hours." }]);
  assert.deepEqual(out.map((s) => s.status), ["processed", "duplicate", "processed"]);
});

test("upload with no files is a 400", async () => {
  const c = await newCase(api);
  const r = await api.call("POST", `/api/cases/${c.id}/sources`, new FormData());
  assert.equal(r.status, 400);
});

test("download original returns identical bytes and audits the view", async () => {
  const c = await newCase(api);
  const [s] = await api.upload(c.id, [{ name: "Roe statement.txt", text: DOC }]);
  const r = await api.call("GET", `/api/sources/${s.id}/original`);
  assert.equal(r.status, 200);
  assert.equal(r.raw, DOC);
  assert.ok((await auditActions(api, c.id)).includes("source.original_viewed"));
});

test("analyze extracts heuristic assertions + events citing the source; re-analyze adds no duplicate assertions", async () => {
  const c = await newCase(api);
  const [s] = await api.upload(c.id, [{ name: "Roe statement.txt", text: DOC }]);
  const r = await api.post(`/api/sources/${s.id}/analyze`);
  assert.equal(r.mode, "offline");
  assert.equal(r.assertions, 1);
  assert.equal(r.events, 1);
  const b = await api.get(`/api/cases/${c.id}`);
  assert.equal(b.events[0].time, "22:45");
  assert.equal(b.events[0].supports[0].passageId, `${s.id}.p002`);
  assert.equal(b.assertions[0].method, "heuristic");
  assert.deepEqual(b.assertions[0].support, [`${s.id}.p002`]);
  const again = await api.post(`/api/sources/${s.id}/analyze`);
  assert.equal(again.assertions, 0);
  assert.ok((await auditActions(api, c.id)).includes("source.analyzed"));
});

test("analyze refuses a source without indexed text", async () => {
  const c = await newCase(api);
  const [s] = await api.upload(c.id, [{ name: "clip.mp4", text: "x", type: "video/mp4" }]);
  assert.equal(s.status, "unsupported");
  assert.equal((await api.call("POST", `/api/sources/${s.id}/analyze`)).status, 400);
});

test("ask: offline excerpts cite real passages, QA stored and audited", async () => {
  const c = await newCase(api);
  const [s] = await api.upload(c.id, [{ name: "Roe statement.txt", text: DOC }]);
  const r = await api.post(`/api/cases/${c.id}/ask`, { question: "What vehicle did the man get into?" });
  assert.equal(r.mode, "offline");
  assert.equal(r.sentences[0].passageIds[0], `${s.id}.p003`);
  assert.equal((await api.call("POST", `/api/cases/${c.id}/ask`, { question: "  " })).status, 400);
  const b = await api.get(`/api/cases/${c.id}`);
  assert.equal(b.qa.length, 1);
  assert.ok((await auditActions(api, c.id)).includes("nyaya.asked"));
});

test("assertions: manual create requires a passage from this case; review actions", async () => {
  const c = await newCase(api);
  const [s] = await api.upload(c.id, [{ name: "Roe statement.txt", text: DOC }]);
  const pid = `${s.id}.p002`;
  assert.equal((await api.call("POST", `/api/cases/${c.id}/assertions`, { text: "x", support: [] })).status, 400);
  assert.equal((await api.call("POST", `/api/cases/${c.id}/assertions`, { text: "x", support: ["CASE-hale-nope.p001", "SRC-hale-ir.p001"] })).status, 400, "passage from another case is not valid support");
  const a = await api.post(`/api/cases/${c.id}/assertions`, { text: "Roe saw a man in a red jacket.", support: [pid], attributedTo: "Jane Roe" });
  assert.equal(a.method, "manual");
  assert.equal((await api.call("PATCH", `/api/assertions/${a.id}`, { action: "reject" })).status, 400, "reject needs a reason");
  assert.equal((await api.call("PATCH", `/api/assertions/${a.id}`, { action: "edit", text: " " })).status, 400);
  assert.equal((await api.call("PATCH", `/api/assertions/${a.id}`, { action: "bogus" })).status, 400);
  const ed = await api.patch(`/api/assertions/${a.id}`, { action: "edit", text: "Roe saw a man in a red jacket leave the store." });
  assert.equal(ed.status, "edited");
  assert.equal(ed.history.at(-1).before, "Roe saw a man in a red jacket.");
  const ac = await api.patch(`/api/assertions/${a.id}`, { action: "accept" });
  assert.equal(ac.status, "accepted");
  const acts = await auditActions(api, c.id);
  for (const x of ["assertion.created", "assertion.edited", "assertion.accepted"]) assert.ok(acts.includes(x), x);
});

test("timeline: create event, update, add support; validation", async () => {
  const c = await newCase(api);
  const [s] = await api.upload(c.id, [{ name: "Roe statement.txt", text: DOC }]);
  assert.equal((await api.call("POST", `/api/cases/${c.id}/events`, { title: "x", passageId: "SRC-hale-ir.p001" })).status, 400);
  const e = await api.post(`/api/cases/${c.id}/events`, { title: "Man leaves store", time: "22:45", passageId: `${s.id}.p002`, claimedTime: "about 2245 hours" });
  assert.equal(e.state, "unreviewed");
  assert.equal((await api.call("PATCH", `/api/events/${e.id}`, { state: "maybe" })).status, 400);
  const up = await api.patch(`/api/events/${e.id}`, { state: "confirmed", addSupport: { passageId: `${s.id}.p003`, claimedTime: "" } });
  assert.equal(up.state, "confirmed");
  assert.equal(up.supports.length, 2);
  const acts = await auditActions(api, c.id);
  assert.ok(acts.includes("event.created") && acts.includes("event.updated"));
});

test("contradictions: scan finds time differences on a shared event; dispositions need a rationale", async () => {
  const c = await newCase(api);
  const [a, b] = await api.upload(c.id, [
    { name: "Roe statement.txt", text: DOC },
    { name: "Officer note.txt", text: "Officer note.\n\nCaller reported the man leaving at 2310 hours." },
  ]);
  const e = await api.post(`/api/cases/${c.id}/events`, { title: "Man leaves store", passageId: `${a.id}.p002`, claimedTime: "2245 hours" });
  await api.patch(`/api/events/${e.id}`, { addSupport: { passageId: `${b.id}.p002`, claimedTime: "2310 hours" } });
  const scan = await api.post(`/api/cases/${c.id}/contradictions/scan`);
  assert.equal(scan.mode, "offline");
  assert.equal(scan.added, 1);
  const again = await api.post(`/api/cases/${c.id}/contradictions/scan`);
  assert.equal(again.added, 0, "re-scan does not duplicate");
  const [x] = (await api.get(`/api/cases/${c.id}`)).contradictions;
  assert.equal(x.category, "non_comparable_time");
  assert.equal((await api.call("PATCH", `/api/contradictions/${x.id}`, { disposition: "material" })).status, 400);
  assert.equal((await api.call("PATCH", `/api/contradictions/${x.id}`, { disposition: "guilty", rationale: "x" })).status, 400);
  const d = await api.patch(`/api/contradictions/${x.id}`, { disposition: "needs_investigation", rationale: "Get CAD log." });
  assert.equal(d.reviewer, "Test DDA");
  const acts = await auditActions(api, c.id);
  assert.ok(acts.includes("contradictions.scanned") && acts.includes("contradiction.reviewed"));
});

test("manual contradiction: validation and de-duplication in either order", async () => {
  const c = await newCase(api);
  const [s] = await api.upload(c.id, [{ name: "Roe statement.txt", text: DOC }]);
  const [p2, p3] = [`${s.id}.p002`, `${s.id}.p003`];
  const body = { a: p2, b: p3, category: "ambiguity", description: "Direction unclear." };
  assert.equal((await api.call("POST", `/api/cases/${c.id}/contradictions`, { ...body, b: p2 })).status, 400, "same passage twice");
  assert.equal((await api.call("POST", `/api/cases/${c.id}/contradictions`, { ...body, category: "lie" })).status, 400);
  assert.equal((await api.call("POST", `/api/cases/${c.id}/contradictions`, { ...body, description: " " })).status, 400);
  assert.equal((await api.call("POST", `/api/cases/${c.id}/contradictions`, { ...body, b: "SRC-hale-ir.p001" })).status, 400, "cross-case passage");
  const x = await api.post(`/api/cases/${c.id}/contradictions`, body);
  assert.equal(x.method, "manual");
  const dupe = await api.call("POST", `/api/cases/${c.id}/contradictions`, { ...body, a: p3, b: p2 });
  assert.equal(dupe.status, 400);
  assert.match(dupe.data.error, /already paired/);
  assert.equal((await api.get(`/api/cases/${c.id}`)).contradictions.length, 1);
  assert.ok((await auditActions(api, c.id)).includes("contradiction.created"));
});

test("disclosures: only an attorney role may decide; rationale required", async () => {
  const c = await newCase(api);
  const [s] = await api.upload(c.id, [{ name: "Roe statement.txt", text: DOC }]);
  const d = await api.post(`/api/cases/${c.id}/disclosures`, { passageId: `${s.id}.p004`, concern: "potentially_exculpatory" });
  const para = client(srv.url, PARALEGAL);
  assert.equal((await para.call("PATCH", `/api/disclosures/${d.id}`, { status: "disclose", rationale: "x" })).status, 403);
  assert.equal((await api.call("PATCH", `/api/disclosures/${d.id}`, { status: "disclose" })).status, 400);
  const ok = await api.patch(`/api/disclosures/${d.id}`, { status: "disclose", rationale: "Non-identification is discoverable." });
  assert.equal(ok.decidedBy, "Test DDA");
  const acts = await auditActions(api, c.id);
  assert.ok(acts.includes("disclosure.flagged") && acts.includes("disclosure.decided"));
});

test("issues and board updates are audited", async () => {
  const c = await newCase(api);
  const [s] = await api.upload(c.id, [{ name: "Roe statement.txt", text: DOC }]);
  const i = await api.post(`/api/cases/${c.id}/issues`, { label: "Identity" });
  assert.equal(i.kind, "element");
  await api.patch(`/api/issues/${i.id}`, { addLink: { passageId: `${s.id}.p004`, relation: "contrary" } });
  assert.equal((await api.call("PATCH", `/api/issues/${i.id}`, { addLink: { passageId: `${s.id}.p004`, relation: "maybe" } })).status, 400);
  await api.call("PUT", `/api/cases/${c.id}/board`, { notes: [{ id: "n1", text: "Check van plates" }] });
  const acts = await auditActions(api, c.id);
  for (const x of ["issue.created", "issue.updated", "board.updated"]) assert.ok(acts.includes(x), x);
});

test("exports: report and CSVs are produced and audited", async () => {
  const c = await newCase(api);
  await api.upload(c.id, [{ name: "Roe statement.txt", text: DOC }]);
  const rep = await api.call("GET", `/api/cases/${c.id}/export/report`);
  assert.equal(rep.status, 200);
  assert.match(rep.headers.get("content-type"), /html/);
  const man = await api.call("GET", `/api/cases/${c.id}/export/manifest.csv`);
  assert.equal(man.status, 200);
  assert.match(man.raw.split("\r\n")[0], /^source_id,name/);
  assert.equal((await api.call("GET", `/api/cases/${c.id}/export/secrets.csv`)).status, 404);
  const acts = await auditActions(api, c.id);
  for (const x of ["export.report", "export.manifest"]) assert.ok(acts.includes(x), x);
});

test("audit log is newest-first and attributes the acting user", async () => {
  const c = await newCase(api);
  const para = client(srv.url, PARALEGAL);
  await para.patch(`/api/cases/${c.id}`, { status: "Closed" });
  const log = await api.get(`/api/cases/${c.id}/audit`);
  assert.equal(log[0].action, "case.updated");
  assert.equal(log[0].actor, "Test Paralegal");
  assert.equal(log[0].role, "Paralegal");
  assert.equal(log.at(-1).action, "case.created");
  // Closing a case also records when, since retention runs from that date.
  assert.equal(log[0].detail.after.status, "Closed");
  assert.ok(!Number.isNaN(Date.parse(log[0].detail.after.closedAt)), "closedAt recorded");
});
