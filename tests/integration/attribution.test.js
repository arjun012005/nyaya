// Attribution: every item records who added it (a person, or Nyaya with the
// person who ran or approved it), and each item has its own history, like
// `git log` for one file.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer, client, newCase, PARALEGAL, OUTSIDER } from "../helpers/server.js";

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

async function caseWithDoc() {
  const c = await newCase(api);
  const [s] = await api.upload(c.id, [{ name: "Roe statement.txt", text: DOC }]);
  return { c, s, pid: `${s.id}.p002` };
}
const history = (c, collection, id) => api.get(`/api/cases/${c.id}/history/${collection}/${id}`);

test("a person's additions record who added them and when", async () => {
  const { c, pid } = await caseWithDoc();
  const a = await api.post(`/api/cases/${c.id}/assertions`, { text: "Roe saw a man in a red jacket.", support: [pid] });
  assert.equal(a.createdBy, "Test DDA");
  assert.ok(a.createdAt);
  assert.equal(a.proposedBy, undefined);
  const e = await api.post(`/api/cases/${c.id}/events`, { title: "Man leaves store", time: "22:45", passageId: pid });
  assert.equal(e.createdBy, "Test DDA");
  assert.ok(e.createdAt);
  const x = await api.post(`/api/cases/${c.id}/contradictions`, { a: pid, b: `${(await api.get(`/api/cases/${c.id}`)).sources[0].id}.p003`, category: "ambiguity", description: "Test pairing." });
  assert.equal(x.createdBy, "Test DDA");
});

test("items Nyaya finds record the model and the person who ran it", async () => {
  const { c, s } = await caseWithDoc();
  const para = client(srv.url, PARALEGAL);
  await para.post(`/api/sources/${s.id}/analyze`);
  const b = await api.get(`/api/cases/${c.id}`);
  for (const item of [...b.assertions, ...b.events]) {
    assert.equal(item.method, "heuristic");
    assert.equal(item.createdBy, "Test Paralegal", "the person who clicked Analyze");
    assert.ok(item.createdAt);
    assert.equal(item.fromSource, s.id);
  }
});

test("history: a Nyaya-found item starts with a synthesized 'added' entry naming Nyaya and who ran it", async () => {
  const { c, s } = await caseWithDoc();
  await client(srv.url, PARALEGAL).post(`/api/sources/${s.id}/analyze`);
  const [e] = (await api.get(`/api/cases/${c.id}`)).events;
  await api.patch(`/api/events/${e.id}`, { title: "Man in red jacket leaves store" });
  const h = await history(c, "events", e.id);
  assert.equal(h[0].action, "item.added");
  assert.equal(h[0].actor, "Nyaya (offline rules)");
  assert.equal(h[0].detail.runBy, "Test Paralegal");
  assert.equal(h[0].detail.fromSource, "Roe statement.txt");
  const edit = h.find((r) => r.action === "event.updated");
  assert.equal(edit.actor, "Test DDA");
  assert.equal(edit.detail.after.title, "Man in red jacket leaves store");
});

test("history: a person's item lists its recorded creation and every review, oldest first", async () => {
  const { c, pid } = await caseWithDoc();
  const a = await api.post(`/api/cases/${c.id}/assertions`, { text: "Roe saw a man.", support: [pid] });
  await api.patch(`/api/assertions/${a.id}`, { action: "edit", text: "Roe saw a man in a red jacket." });
  await client(srv.url, PARALEGAL).patch(`/api/assertions/${a.id}`, { action: "accept" });
  const h = await history(c, "assertions", a.id);
  assert.deepEqual(h.map((r) => r.action), ["assertion.created", "assertion.edited", "assertion.accepted"]);
  assert.deepEqual(h.map((r) => r.actor), ["Test DDA", "Test DDA", "Test Paralegal"]);
  assert.ok(!h.some((r) => r.synthesized), "no synthesized entry when creation was audited");
});

test("approved Nyaya proposals record who suggested and who approved", async () => {
  const { c } = await caseWithDoc();
  const t = await api.post(`/api/cases/${c.id}/threads`, {});
  const r = await api.post(`/api/threads/${t.id}/messages`, { text: "Add a note: Check the white van's plates" });
  const p = r.assistant.proposals.find((x) => x.type === "add_board_note");
  await client(srv.url, PARALEGAL).post(`/api/messages/${r.assistant.id}/proposals/${p.id}`, { action: "approve" });
  const [note] = (await api.get(`/api/cases/${c.id}`)).case.board.notes;
  assert.equal(note.by, "Test Paralegal");
  assert.equal(note.proposedBy, "Nyaya (offline rules)");
  assert.ok(note.at);
});

test("approved event proposal: byline fields and history show Nyaya suggested it and who approved", async () => {
  const { c } = await caseWithDoc();
  const t = await api.post(`/api/cases/${c.id}/threads`, {});
  const r = await api.post(`/api/threads/${t.id}/messages`, { text: "What time did the man leave the store? Add it to the timeline." });
  const p = r.assistant.proposals.find((x) => x.type === "add_event");
  assert.ok(p, "offline rules propose a timeline event for a timed passage");
  const done = await api.post(`/api/messages/${r.assistant.id}/proposals/${p.id}`, { action: "approve" });
  const e = (await api.get(`/api/cases/${c.id}`)).events.find((x) => x.id === done.result.id);
  assert.equal(e.method, "nyaya_proposal");
  assert.equal(e.proposedBy, "Nyaya (offline rules)");
  assert.equal(e.approvedBy, "Test DDA");
  const h = await history(c, "events", e.id);
  const created = h.find((x) => x.action === "event.created");
  assert.equal(created.actor, "Test DDA");
  assert.equal(created.detail.origin.via, "nyaya_proposal");
  assert.ok(h.some((x) => x.action === "proposal.approved"), "the approval entry is part of the item's history");
});

test("history endpoint: unknown type is 400, wrong case is 404, outsiders get 404", async () => {
  const { c, pid } = await caseWithDoc();
  const a = await api.post(`/api/cases/${c.id}/assertions`, { text: "Roe saw a man.", support: [pid] });
  assert.equal((await api.call("GET", `/api/cases/${c.id}/history/users/${a.id}`)).status, 400);
  assert.equal((await api.call("GET", `/api/cases/${c.id}/history/assertions/nope`)).status, 404);
  const other = await newCase(api, "People v. Other (fictional)");
  assert.equal((await api.call("GET", `/api/cases/${other.id}/history/assertions/${a.id}`)).status, 404, "an item is only reachable through its own case");
  assert.equal((await client(srv.url, OUTSIDER).call("GET", `/api/cases/${c.id}/history/assertions/${a.id}`)).status, 404);
});

test("a reviewer flagging a Nyaya-found item does not hide how it was added", async () => {
  const { c, s } = await caseWithDoc();
  await api.post(`/api/sources/${s.id}/analyze`);
  const [a] = (await api.get(`/api/cases/${c.id}`)).assertions;
  await api.patch(`/api/assertions/${a.id}`, { action: "flag", note: "Check against BWC." });
  const h = await history(c, "assertions", a.id);
  assert.deepEqual(h.map((r) => r.action), ["item.added", "assertion.flagged"]);
});

test("demo cases show a realistic mix of authors, and their history reads true", async () => {
  const b = await api.get("/api/cases/CASE-hale");
  const methods = new Set([...b.assertions, ...b.events, ...b.contradictions].map((x) => x.method));
  assert.deepEqual([...methods].sort(), ["ai", "manual", "nyaya_proposal"], "no item is left as bare 'demo data'");
  for (const x of [...b.assertions, ...b.events, ...b.contradictions]) assert.ok(x.createdBy && x.createdAt, `${x.id} has an author and date`);
  const team = new Set(b.case.team.map((t) => t.name));
  for (const x of b.assertions) assert.ok(team.has(x.createdBy), `${x.id} author is on the case team`);
  const cx = b.contradictions.find((x) => x.reviewer === "J. Whitfield");
  assert.deepEqual((await history({ id: "CASE-hale" }, "contradictions", cx.id)).map((r) => r.action), ["contradiction.created", "contradiction.reviewed"]);
  const log = await api.get("/api/cases/CASE-hale/audit");
  assert.equal(log.at(-1).action, "case.created", "audit log is in time order, case creation first");
  assert.ok(log.every((r, i) => i === 0 || String(log[i - 1].at) >= String(r.at)), "newest first");
});
