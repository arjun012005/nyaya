// Chat threads (approval-gated proposals) and Delta-lite (withdraw, reinstate,
// replace, out-of-date flags, AI usage ledger) over HTTP, offline mode.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer, client, newCase, auditActions, OUTSIDER } from "../helpers/server.js";

let srv;
let api;
before(async () => {
  srv = await startServer();
  api = client(srv.url);
});
after(async () => srv?.stop());

const ROE = `WRITTEN STATEMENT OF JANE ROE (fictional)

At 10:45 p.m. I saw a man in a red jacket leave the store.

He got into a white van and drove east on Main Street.

I did not see his face clearly.`;

const POE = `INTERVIEW OF SAM POE (fictional)

The man who left the store wore a blue jacket.

He walked away on foot toward the park.`;

async function caseWith(...docs) {
  const c = await newCase(api);
  const sources = await api.upload(c.id, docs.map(([name, text]) => ({ name, text })));
  return { c, sources };
}

const send = (threadId, text) => api.post(`/api/threads/${threadId}/messages`, { text });
const proposalsOf = (reply, type) => reply.assistant.proposals.filter((p) => !type || p.type === type);

// --- Threads ----------------------------------------------------------------------

test("threads: create, converse, rename, archive and restore", async () => {
  const { c } = await caseWith(["Roe statement.txt", ROE]);
  const t = await api.post(`/api/cases/${c.id}/threads`, {});
  assert.equal(t.title, "New chat");
  const r = await send(t.id, "What colour jacket was the man wearing?");
  assert.equal(r.assistant.role, "assistant");
  assert.equal(r.assistant.mode, "offline");
  assert.ok(r.assistant.sentences.length > 0);
  assert.equal(r.thread.title, "What colour jacket was the man wearing?", "first message names the thread");
  assert.equal(r.assistant.stale, null);

  const full = await api.get(`/api/threads/${t.id}`);
  assert.deepEqual(full.messages.map((m) => m.role), ["user", "assistant"]);
  assert.equal(full.messages[0].author, "Test DDA");

  await api.patch(`/api/threads/${t.id}`, { title: "Jacket colour" });
  await api.patch(`/api/threads/${t.id}`, { archived: true });
  assert.ok(!(await api.get(`/api/cases/${c.id}/threads`)).some((x) => x.id === t.id), "archived threads are hidden by default");
  assert.ok((await api.get(`/api/cases/${c.id}/threads?archived=1`)).some((x) => x.id === t.id && x.title === "Jacket colour"));
  assert.equal((await api.call("POST", `/api/threads/${t.id}/messages`, { text: "More?" })).status, 400, "archived threads take no new messages");
  await api.patch(`/api/threads/${t.id}`, { archived: false });
  assert.ok((await api.get(`/api/cases/${c.id}/threads`)).some((x) => x.id === t.id));

  const acts = await auditActions(api, c.id);
  for (const a of ["thread.created", "nyaya.chat", "thread.updated"]) assert.ok(acts.includes(a), a);
});

test("threads: empty and oversized messages are refused", async () => {
  const { c } = await caseWith(["Roe statement.txt", ROE]);
  const t = await api.post(`/api/cases/${c.id}/threads`, { title: "Limits" });
  assert.equal((await api.call("POST", `/api/threads/${t.id}/messages`, { text: "   " })).status, 400);
  assert.equal((await api.call("POST", `/api/threads/${t.id}/messages`, { text: "x".repeat(8001) })).status, 400);
  assert.equal((await api.get(`/api/threads/${t.id}`)).messages.length, 0);
});

// --- Proposals --------------------------------------------------------------------

test("proposals: nothing changes until a person approves; approval runs the normal action and is audited", async () => {
  const { c } = await caseWith(["Roe statement.txt", ROE]);
  const t = await api.post(`/api/cases/${c.id}/threads`, {});
  const r = await send(t.id, "Add a note: Check the white van's plates");
  const [p] = proposalsOf(r, "add_board_note");
  assert.ok(p, "a board-note proposal was offered");
  assert.equal(p.status, "pending");
  assert.equal((await api.get(`/api/cases/${c.id}`)).case.board?.notes?.length ?? 0, 0, "proposal alone changes nothing");

  const done = await api.post(`/api/messages/${r.assistant.id}/proposals/${p.id}`, { action: "approve" });
  assert.equal(done.status, "approved");
  assert.equal(done.decidedBy, "Test DDA");
  const notes = (await api.get(`/api/cases/${c.id}`)).case.board.notes;
  assert.equal(notes.length, 1);
  assert.match(notes[0].text, /white van/);

  assert.equal((await api.call("POST", `/api/messages/${r.assistant.id}/proposals/${p.id}`, { action: "approve" })).status, 400, "a proposal is decided once");
  assert.equal((await api.call("POST", `/api/messages/${r.assistant.id}/proposals/nope`, { action: "approve" })).status, 404);
  assert.equal((await api.call("POST", `/api/messages/${r.assistant.id}/proposals/${p.id}`, { action: "maybe" })).status, 400);

  const log = await api.get(`/api/cases/${c.id}/audit`);
  const approved = log.find((a) => a.action === "proposal.approved");
  assert.ok(approved);
  assert.match(approved.detail.proposedBy, /offline/);
  assert.ok(log.some((a) => a.action === "board.updated" && a.detail.origin?.via === "nyaya_proposal"), "the board change records it came from a proposal");
});

test("proposals: timeline event can be edited before approval; dismissals keep a note", async () => {
  const { c, sources } = await caseWith(["Roe statement.txt", ROE]);
  const t = await api.post(`/api/cases/${c.id}/threads`, {});
  const r = await send(t.id, "What time did the man leave the store?");
  const [ev] = proposalsOf(r, "add_event");
  assert.ok(ev, `an add_event proposal was offered: ${JSON.stringify(r.assistant.proposals)}`);
  assert.equal(ev.payload.time, "22:45");
  assert.ok(ev.payload.passageId.startsWith(sources[0].id));

  const done = await api.post(`/api/messages/${r.assistant.id}/proposals/${ev.id}`, { action: "approve", edits: { title: "Man in red jacket leaves store" } });
  assert.equal(done.edited, true);
  const events = (await api.get(`/api/cases/${c.id}`)).events;
  assert.equal(events.length, 1);
  assert.equal(events[0].title, "Man in red jacket leaves store");
  assert.equal(events[0].method, "nyaya_proposal");
  assert.equal(events[0].state, "unreviewed", "approved proposals still land unreviewed");

  const r2 = await send(t.id, "Add a note: Canvass for cameras on Main Street");
  const [n] = proposalsOf(r2, "add_board_note");
  const dismissed = await api.post(`/api/messages/${r2.assistant.id}/proposals/${n.id}`, { action: "dismiss", note: "Already assigned" });
  assert.equal(dismissed.status, "dismissed");
  assert.equal(dismissed.note, "Already assigned");
  assert.equal((await api.get(`/api/cases/${c.id}`)).case.board?.notes?.length ?? 0, 0);
  assert.ok((await auditActions(api, c.id)).includes("proposal.dismissed"));
  const list = await api.get(`/api/cases/${c.id}/threads`);
  assert.equal(list.find((x) => x.id === t.id).pending, 0, "no proposals left pending");
});

test("chat answers are marked out of date when a cited source is withdrawn", async () => {
  const { c, sources } = await caseWith(["Roe statement.txt", ROE]);
  const t = await api.post(`/api/cases/${c.id}/threads`, {});
  const r = await send(t.id, "What colour jacket was the man wearing?");
  assert.ok(r.assistant.sentences.some((s) => s.passageIds.length), "answer cites passages");
  await api.post(`/api/sources/${sources[0].id}/retract`, { reason: "Wrong witness file" });
  const [, asst] = (await api.get(`/api/threads/${t.id}`)).messages;
  assert.ok(asst.stale?.some((x) => /withdrawn/.test(x)), JSON.stringify(asst.stale));
});

test("chat threads, messages and proposals are invisible to users outside the case team", async () => {
  const { c } = await caseWith(["Roe statement.txt", ROE]);
  const t = await api.post(`/api/cases/${c.id}/threads`, {});
  const r = await send(t.id, "Add a note: Private plan");
  const [p] = proposalsOf(r, "add_board_note");
  const out = client(srv.url, OUTSIDER);
  assert.equal((await out.call("GET", `/api/cases/${c.id}/threads`)).status, 404);
  assert.equal((await out.call("GET", `/api/threads/${t.id}`)).status, 404);
  assert.equal((await out.call("POST", `/api/threads/${t.id}/messages`, { text: "hi" })).status, 404);
  assert.equal((await out.call("POST", `/api/messages/${r.assistant.id}/proposals/${p.id}`, { action: "approve" })).status, 404);
  assert.equal((await api.get(`/api/cases/${c.id}`)).case.board?.notes?.length ?? 0, 0);
});

// --- Delta-lite -------------------------------------------------------------------

test("withdraw: reason required, nothing deleted, citing work flagged, AI stops using the source", async () => {
  const { c, sources } = await caseWith(["Roe statement.txt", ROE], ["Poe interview.txt", POE]);
  const [roe, poe] = sources;
  const a = await api.post(`/api/cases/${c.id}/assertions`, { text: "Man wore a red jacket", support: [`${roe.id}.p002`] });
  const both = await api.post(`/api/cases/${c.id}/assertions`, { text: "A man left the store", support: [`${roe.id}.p002`, `${poe.id}.p002`] });
  const e = await api.post(`/api/cases/${c.id}/events`, { title: "Man leaves store", time: "22:45", passageId: `${roe.id}.p002` });
  const x = await api.post(`/api/cases/${c.id}/contradictions`, { a: `${roe.id}.p002`, b: `${poe.id}.p002`, category: "direct_conflict", description: "Red vs blue jacket" });

  const impact = await api.get(`/api/sources/${roe.id}/impact`);
  assert.equal(impact.assertions, 2);
  assert.equal(impact.events, 1);
  assert.equal(impact.contradictions, 1);

  assert.equal((await api.call("POST", `/api/sources/${roe.id}/retract`, {})).status, 400, "a reason is required");
  const res = await api.post(`/api/sources/${roe.id}/retract`, { reason: "Statement belongs to another case" });
  assert.equal(res.source.status, "retracted");
  assert.equal(res.source.retracted.by, "Test DDA");
  assert.equal(res.source.retracted.previousStatus, "processed");
  assert.equal((await api.call("POST", `/api/sources/${roe.id}/retract`, { reason: "again" })).status, 400);

  const d = await api.get(`/api/cases/${c.id}`);
  const byId = (col, id) => d[col].find((r) => r.id === id);
  assert.ok(d.sources.some((s) => s.id === roe.id), "withdrawn source is kept");
  assert.match(byId("assertions", a.id).staleReasons[0].text, /no remaining live source/);
  assert.match(byId("assertions", both.id).staleReasons[0].text, /1 other citation still supports/);
  assert.ok(byId("events", e.id).staleReasons?.length);
  assert.ok(byId("contradictions", x.id).staleReasons?.length);
  assert.equal((await api.call("GET", `/api/sources/${roe.id}/original`)).status, 200, "the original file is still retrievable");

  const ans = await api.post(`/api/cases/${c.id}/ask`, { question: "What colour jacket did the man wear?" });
  const cited = ans.sentences.flatMap((s) => s.passageIds ?? s.citations ?? []);
  assert.ok(!JSON.stringify(cited).includes(roe.id), "answers no longer cite the withdrawn source");

  assert.ok((await auditActions(api, c.id)).includes("source.retracted"));
});

test("reinstate clears the flags that the withdrawal added", async () => {
  const { c, sources } = await caseWith(["Roe statement.txt", ROE]);
  const a = await api.post(`/api/cases/${c.id}/assertions`, { text: "Man wore a red jacket", support: [`${sources[0].id}.p002`] });
  await api.post(`/api/sources/${sources[0].id}/retract`, { reason: "Checking provenance" });
  const r = await api.post(`/api/sources/${sources[0].id}/reinstate`, {});
  assert.equal(r.source.status, "processed");
  assert.equal(r.cleared.assertions, 1);
  const d = await api.get(`/api/cases/${c.id}`);
  assert.ok(!d.assertions.find((x) => x.id === a.id).staleReasons?.length);
  assert.ok((await auditActions(api, c.id)).includes("source.reinstated"));
});

test("replace: new version supersedes the old one; identical files are refused", async () => {
  const { c, sources } = await caseWith(["Roe statement.txt", ROE], ["Poe interview.txt", POE]);
  const [roe] = sources;
  const a = await api.post(`/api/cases/${c.id}/assertions`, { text: "Man wore a red jacket", support: [`${roe.id}.p002`] });
  const fd = (name, text) => {
    const f = new FormData();
    f.append("reason", "Corrected transcript");
    f.append("file", new Blob([text], { type: "text/plain" }), name);
    return f;
  };
  assert.equal((await api.call("POST", `/api/sources/${roe.id}/replace`, fd("same.txt", ROE))).status, 400, "identical to current version");
  assert.equal((await api.call("POST", `/api/sources/${roe.id}/replace`, fd("twin.txt", POE))).status, 400, "identical to another live source");

  const r = await api.post(`/api/sources/${roe.id}/replace`, fd("Roe statement v2.txt", ROE.replace("red jacket", "dark red jacket")));
  assert.equal(r.source.version, 2);
  assert.equal(r.source.supersedes, roe.id);
  assert.equal(r.replaced.status, "retracted");
  assert.equal(r.replaced.retracted.replacedBy, r.source.id);
  assert.equal(r.replaced.retracted.reason, "Corrected transcript");
  const d = await api.get(`/api/cases/${c.id}`);
  assert.match(d.assertions.find((x) => x.id === a.id).staleReasons[0].text, /replaced by Roe statement v2\.txt \(version 2\)/);
  assert.equal((await api.call("POST", `/api/sources/${roe.id}/replace`, fd("v3.txt", "new"))).status, 400, "a withdrawn version cannot be replaced again");
});

test("mark re-checked clears the flag and is audited; unknown collections are refused", async () => {
  const { c, sources } = await caseWith(["Roe statement.txt", ROE]);
  const a = await api.post(`/api/cases/${c.id}/assertions`, { text: "Man wore a red jacket", support: [`${sources[0].id}.p002`] });
  await api.post(`/api/sources/${sources[0].id}/retract`, { reason: "Wrong file" });
  const cleared = await api.post(`/api/stale/assertions/${a.id}/clear`, { note: "Confirmed by officer report" });
  assert.equal(cleared.staleReasons, undefined);
  const log = await api.get(`/api/cases/${c.id}/audit`);
  const entry = log.find((x) => x.action === "stale.cleared");
  assert.equal(entry.detail.note, "Confirmed by officer report");
  assert.equal(entry.detail.cleared.length, 1);
  assert.equal((await api.call("POST", `/api/stale/users/${a.id}/clear`, {})).status, 400);
  assert.equal((await api.call("POST", `/api/stale/assertions/ASR-nope/clear`, {})).status, 404);
  assert.equal((await client(srv.url, OUTSIDER).call("POST", `/api/stale/assertions/${a.id}/clear`, {})).status, 404);
});

test("withdrawn sources are left out of duplicate detection and case counts", async () => {
  const { c, sources } = await caseWith(["Roe statement.txt", ROE]);
  await api.post(`/api/sources/${sources[0].id}/retract`, { reason: "Re-uploading" });
  const [again] = await api.upload(c.id, [{ name: "Roe statement (again).txt", text: ROE }]);
  assert.equal(again.status, "processed", "re-uploading a withdrawn file is not marked duplicate");
  const listed = (await api.get("/api/cases")).find((x) => x.id === c.id);
  assert.equal(listed.counts.failed, 0);
});

test("contradiction scan reports its scope; AI usage ledger is empty offline and costs nothing", async () => {
  const { c } = await caseWith(["Roe statement.txt", ROE], ["Poe interview.txt", POE]);
  const scan = await api.post(`/api/cases/${c.id}/contradictions/scan`, {});
  assert.equal(scan.mode, "offline");
  assert.equal(scan.scope, "full");
  assert.equal(scan.sourcesChecked, 2);
  assert.ok((await api.get(`/api/cases/${c.id}`)).case.cxScan?.at, "scan state is recorded");
  const ledger = await api.get(`/api/cases/${c.id}/ledger`);
  assert.equal(ledger.priced, false);
  assert.equal(ledger.total.calls, 0);
  assert.equal(ledger.total.cost, 0);
  assert.equal(scan.cost, null, "no AI call, so no cost line");
});
