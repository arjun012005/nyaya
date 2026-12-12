// Changing existing work product: recoverable removal with a reason, restore,
// merging duplicate events, and Nyaya proposals for these that change nothing
// until a person approves.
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

He got into a white van and drove east on Main Street at 2245 hours.

I did not see his face.`;

async function setup() {
  const c = await newCase(api);
  const [s] = await api.upload(c.id, [{ name: "Roe statement.txt", text: DOC }]);
  const p2 = `${s.id}.p002`;
  const p3 = `${s.id}.p003`;
  const e1 = await api.post(`/api/cases/${c.id}/events`, { title: "Man in red jacket leaves store", time: "22:45", passageId: p2 });
  const e2 = await api.post(`/api/cases/${c.id}/events`, { title: "Man drives off in white van", time: "22:45", passageId: p3 });
  const a = await api.post(`/api/cases/${c.id}/assertions`, { text: "Roe saw a man in a red jacket.", support: [p2] });
  return { c, s, p2, p3, e1, e2, a };
}
const bundle = (c) => api.get(`/api/cases/${c.id}`);
const history = (c, col, id) => api.get(`/api/cases/${c.id}/history/${col}/${id}`);
const remove = (c, col, id, reason) => api.call("POST", `/api/cases/${c.id}/items/${col}/${id}/remove`, { reason });

test("remove needs a reason, hides the item everywhere, and restore brings it back", async () => {
  const { c, e1, a } = await setup();
  assert.equal((await remove(c, "events", e1.id, "")).status, 400, "a reason is required");
  assert.equal((await remove(c, "events", e1.id, "   ")).status, 400);
  assert.equal((await remove(c, "sources", e1.id, "x")).status, 400, "evidence is not removable");
  assert.equal((await remove(c, "disclosures", e1.id, "x")).status, 400, "disclosure flags are not removable");

  const para = client(srv.url, PARALEGAL);
  await para.post(`/api/cases/${c.id}/items/events/${e1.id}/remove`, { reason: "Entered twice." });
  let b = await bundle(c);
  assert.ok(!b.events.some((e) => e.id === e1.id), "removed event is not in the case's events");
  const gone = b.removed.events.find((e) => e.id === e1.id);
  assert.equal(gone.removed.by, "Test Paralegal");
  assert.equal(gone.removed.reason, "Entered twice.");
  assert.equal((await remove(c, "events", e1.id, "again")).status, 400, "already removed");
  assert.equal((await api.call("PATCH", `/api/events/${e1.id}`, { title: "x" })).status, 400, "a removed event cannot be edited");

  await api.post(`/api/cases/${c.id}/items/events/${e1.id}/restore`, {});
  b = await bundle(c);
  assert.ok(b.events.some((e) => e.id === e1.id && !e.removed));
  assert.equal(b.removed.events.length, 0);
  assert.equal((await api.call("POST", `/api/cases/${c.id}/items/events/${e1.id}/restore`, {})).status, 400, "not removed");

  const h = await history(c, "events", e1.id);
  assert.deepEqual(h.map((r) => r.action), ["event.created", "event.removed", "event.restored"]);
  assert.equal(h[1].actor, "Test Paralegal");
  assert.equal(h[1].detail.reason, "Entered twice.");
  assert.equal(h[2].detail.removedReason, "Entered twice.");

  await remove(c, "assertions", a.id, "Wrong case.");
  assert.equal((await bundle(c)).assertions.length, 0);
  const res = await api.call("GET", `/api/cases/${c.id}/export/ledger.csv`);
  const csv = typeof res.data === "string" ? res.data : String(res.raw ?? "");
  assert.ok(csv.includes("assertion_id"), "the export ran");
  assert.ok(!String(csv).includes("red jacket"), "removed assertions are not exported");
});

test("outsiders cannot remove or restore", async () => {
  const { c, e1 } = await setup();
  const out = client(srv.url, OUTSIDER);
  assert.equal((await out.call("POST", `/api/cases/${c.id}/items/events/${e1.id}/remove`, { reason: "x" })).status, 404);
  assert.equal((await out.call("POST", `/api/cases/${c.id}/events/merge`, { keepId: e1.id, mergeId: e1.id })).status, 404);
});

test("merge: the kept event gains the duplicate's citations; the duplicate is removed and points to it", async () => {
  const { c, e1, e2, p2, p3 } = await setup();
  assert.equal((await api.call("POST", `/api/cases/${c.id}/events/merge`, { keepId: e1.id, mergeId: e1.id })).status, 400);
  await api.post(`/api/cases/${c.id}/events/merge`, { keepId: e1.id, mergeId: e2.id });
  const b = await bundle(c);
  const keep = b.events.find((e) => e.id === e1.id);
  assert.deepEqual(keep.supports.map((s) => s.passageId), [p2, p3]);
  assert.ok(!b.events.some((e) => e.id === e2.id));
  const dup = b.removed.events.find((e) => e.id === e2.id);
  assert.equal(dup.removed.mergedInto, e1.id);
  assert.match(dup.removed.reason, /Duplicate of "Man in red jacket leaves store"/);
  assert.ok((await history(c, "events", e1.id)).some((r) => r.action === "event.merged" && r.detail.merged === e2.id));
  assert.ok((await history(c, "events", e2.id)).some((r) => r.action === "event.removed" && r.detail.mergedInto === e1.id));
});

test("Nyaya proposes merging duplicates; nothing changes until approved; the merge records who suggested and approved it", async () => {
  const { c, e1, e2 } = await setup();
  const t = await api.post(`/api/cases/${c.id}/threads`, {});
  const r = await api.post(`/api/threads/${t.id}/messages`, { text: "Are there any duplicate events on the timeline?" });
  const p = r.assistant.proposals.find((x) => x.type === "merge_events");
  assert.ok(p, "offline rules propose a merge for two events at the same time");
  assert.deepEqual([p.payload.keepId, p.payload.mergeId].sort(), [e1.id, e2.id].sort());
  assert.ok(p.before.keep.title && p.before.merge.title, "the card can show what is kept and what is folded in");
  assert.equal((await bundle(c)).events.length, 2, "a proposal alone changes nothing");

  await client(srv.url, PARALEGAL).post(`/api/messages/${r.assistant.id}/proposals/${p.id}`, { action: "approve" });
  const b = await bundle(c);
  assert.equal(b.events.length, 1);
  const dup = b.removed.events[0];
  assert.equal(dup.removed.by, "Test Paralegal");
  assert.equal(dup.removed.proposedBy, "Nyaya (offline rules)");
  const h = await history(c, "events", dup.id);
  const rm = h.find((x) => x.action === "event.removed");
  assert.equal(rm.detail.origin.via, "nyaya_proposal");
});

test("Nyaya proposes a removal only with a reason; a proposal whose item changed since cannot be approved", async () => {
  const { c, a, e1 } = await setup();
  const t = await api.post(`/api/cases/${c.id}/threads`, {});
  const noReason = await api.post(`/api/threads/${t.id}/messages`, { text: `Remove ${a.id}` });
  assert.ok(!noReason.assistant.proposals.some((x) => x.type === "remove_item"), "no reason, no removal proposal");

  const r = await api.post(`/api/threads/${t.id}/messages`, { text: `Remove ${a.id} because it belongs to a different case.` });
  const p = r.assistant.proposals.find((x) => x.type === "remove_item");
  assert.ok(p);
  assert.equal(p.payload.reason, "it belongs to a different case");
  const r2 = await api.post(`/api/threads/${t.id}/messages`, { text: `Remove ${e1.id} because it was entered by mistake.` });
  const p2 = r2.assistant.proposals.find((x) => x.type === "remove_item");

  // Someone removes the assertion by hand before the card is approved.
  await remove(c, "assertions", a.id, "Handled by hand.");
  const late = await api.call("POST", `/api/messages/${r.assistant.id}/proposals/${p.id}`, { action: "approve" });
  assert.equal(late.status, 400);
  assert.match(late.data.error, /changed after Nyaya suggested/);

  // The reviewer can reword the recorded reason before approving.
  await api.post(`/api/messages/${r2.assistant.id}/proposals/${p2.id}`, { action: "approve", edits: { reason: "Entered twice by mistake." } });
  const gone = (await bundle(c)).removed.events.find((e) => e.id === e1.id);
  assert.equal(gone.removed.reason, "Entered twice by mistake.");
  assert.equal(gone.removed.proposedBy, "Nyaya (offline rules)");
});
