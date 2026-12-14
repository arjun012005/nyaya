// Edit proposals (only Claude emits these, so they are tested here without a
// model): what the server accepts from the model, and what approval does.
// store.js reads NYAYA_DATA_DIR when first imported, so it is set first.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { tempDir, rmDir } from "../helpers/server.js";

const dir = tempDir();
process.env.NYAYA_DATA_DIR = dir;
const store = await import("../../server/store.js");
store.load();
const chat = await import("../../server/chat.js");
after(() => { store.close(); rmDir(dir); });

const who = { name: "Test DDA", role: "Deputy District Attorney" };

function fixture() {
  const c = store.insert("cases", { title: "People v. Unit (fictional)", mode: "prosecution", team: [who] });
  const s = store.insert("sources", { caseId: c.id, name: "Roe.txt", status: "processed" });
  const p = store.insert("passages", { id: `${s.id}.p001`, caseId: c.id, sourceId: s.id, text: "At about 9:12 p.m. I saw a man leave." });
  const e = store.insert("events", { caseId: c.id, title: "Man leaves", date: "", time: "21:30", supports: [{ passageId: p.id, claimedTime: "about 9:12 p.m." }], state: "unreviewed", method: "ai" });
  const a = store.insert("assertions", { caseId: c.id, text: "Roe saw a man at 9:30.", support: [p.id], status: "unreviewed", history: [], method: "ai" });
  const message = store.insert("messages", { caseId: c.id, threadId: "TH-x", role: "assistant", mode: "claude", model: "claude-opus-5-5", proposals: [] });
  return { c, p, e, a, message };
}
const blank = { reason: "", title: "", date: "", time: "", time_text: "", text: "", attributed_to: "", passage_ids: [], passage_a: "", passage_b: "", category: "", description: "", table_id: "", column_label: "", column_question: "", concern: "", target_id: "", merge_id: "" };
const proposals = (c, raw) => chat.normalizeProposals(raw.map((r) => ({ ...blank, ...r })), c.id, chat.workProduct(c.id));

test("edit_event: only real changes to a live event are kept, with the before values for the card", () => {
  const { c, e, p } = fixture();
  const { proposals: out, dropped } = proposals(c, [
    { type: "edit_event", target_id: e.id, time: "21:12", passage_ids: [p.id], reason: "The statement says 9:12 p.m." },
    { type: "edit_event", target_id: e.id, time: "21:30" }, // no change
    { type: "edit_event", target_id: "EV-nope", time: "21:12" }, // unknown
    { type: "edit_event", target_id: e.id, time: "9pm" }, // invalid time
  ]);
  assert.equal(out.length, 1);
  assert.equal(dropped, 3);
  assert.deepEqual(out[0].payload, { eventId: e.id, time: "21:12" });
  assert.deepEqual(out[0].before, { time: "21:30" });
  assert.match(out[0].summary, /time 21:30 → 21:12/);
});

test("approving an edit_event changes only that field and records Nyaya as the suggester", () => {
  const { c, e, p, message } = fixture();
  const { proposals: out } = proposals(c, [{ type: "edit_event", target_id: e.id, time: "21:12", passage_ids: [p.id], reason: "Statement says 9:12 p.m." }]);
  store.update("messages", message.id, { proposals: out });
  chat.decideProposal({ message: store.get("messages", message.id), proposalId: out[0].id, action: "approve", who });
  assert.equal(store.get("events", e.id).time, "21:12");
  assert.equal(store.get("events", e.id).title, "Man leaves");
  const log = store.all("audit", { caseId: c.id }).find((r) => r.action === "event.updated");
  assert.deepEqual(log.detail.before, { time: "21:30" });
  assert.equal(log.detail.origin.model, "claude-opus-5-5");
});

test("an edit cannot be approved once the event changed after Nyaya suggested it", () => {
  const { c, e, message } = fixture();
  const { proposals: out } = proposals(c, [{ type: "edit_event", target_id: e.id, time: "21:12" }]);
  store.update("messages", message.id, { proposals: out });
  store.update("events", e.id, { time: "21:15" }); // a person changed it meanwhile
  assert.throws(() => chat.decideProposal({ message: store.get("messages", message.id), proposalId: out[0].id, action: "approve", who }), /changed after Nyaya suggested/);
  assert.equal(store.get("events", e.id).time, "21:15");
});

test("edit_assertion: rewording is recorded as an edit with the old text and Nyaya as the suggester", () => {
  const { c, a, message } = fixture();
  const { proposals: out } = proposals(c, [{ type: "edit_assertion", target_id: a.id, text: "Roe saw a man at about 9:12 p.m.", reason: "Matches the statement's wording." }]);
  assert.equal(out[0].before.text, "Roe saw a man at 9:30.");
  store.update("messages", message.id, { proposals: out });
  chat.decideProposal({ message: store.get("messages", message.id), proposalId: out[0].id, action: "approve", who });
  const after = store.get("assertions", a.id);
  assert.equal(after.text, "Roe saw a man at about 9:12 p.m.");
  assert.equal(after.status, "edited");
  assert.equal(after.history.at(-1).before, "Roe saw a man at 9:30.");
  assert.equal(after.history.at(-1).proposedBy, "Nyaya (claude-opus-5-5)");
});

test("remove_item needs a reason and an existing case item; removed items are out of Nyaya's view", () => {
  const { c, a, e } = fixture();
  const { proposals: out, dropped } = proposals(c, [
    { type: "remove_item", target_id: a.id, reason: "" },
    { type: "remove_item", target_id: "SRC-anything", reason: "evidence" },
    { type: "remove_item", target_id: e.id, reason: "Duplicate." },
  ]);
  assert.equal(dropped, 2);
  assert.equal(out[0].payload.collection, "events");
  store.update("events", e.id, { removed: { by: "x", at: "2026-01-01T00:00:00Z", reason: "dup" } });
  assert.ok(!chat.workProduct(c.id).events.some((x) => x.id === e.id), "Nyaya no longer sees the removed event");
});
