// Ask Nyaya threads: saved, per-case conversations whose answers are always
// grounded in the current case record, plus approval-gated proposals.
import * as store from "./store.js";
import * as ai from "./ai.js";
import * as actions from "./actions.js";
import { usageCost } from "./pricing.js";
import { bad } from "./actions.js";
import { pairKey } from "./rejected.js";

export function workProduct(caseId) {
  const c = store.get("cases", caseId);
  return {
    events: store.all("events", { caseId }).filter((e) => actions.isLive(e) && e.state !== "rejected"),
    assertions: store.all("assertions", { caseId }).filter((a) => actions.isLive(a) && a.status !== "rejected"),
    contradictions: store.all("contradictions", { caseId }).filter(actions.isLive),
    tables: store.all("tables", { caseId }),
    notes: c?.board?.notes ?? [],
  };
}

const short = (s, n = 90) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
const lower = (s) => String(s ?? "").trim().toLowerCase();

// What people on the case already turned down: rejected or removed events
// and assertions, reviewed or removed contradictions, and dismissed cards.
// Nyaya does not suggest them again.
function decidedMemory(caseId) {
  const ptext = (id) => store.get("passages", id)?.text ?? "";
  const ev = store.all("events", { caseId }).filter((e) => e.state === "rejected" || !actions.isLive(e));
  const as = store.all("assertions", { caseId }).filter((a) => a.status === "rejected" || !actions.isLive(a));
  const cx = store.all("contradictions", { caseId }).filter((x) => x.disposition !== "open" || !actions.isLive(x));
  const dismissed = store.all("messages", { caseId }).flatMap((m) => m.proposals ?? []).filter((p) => p.status === "dismissed");
  return {
    eventTitles: new Set(ev.map((e) => lower(e.title))),
    assertionTexts: new Set(as.map((a) => lower(a.text))),
    cxPairs: new Set(cx.map((x) => x.fp ?? pairKey(ptext(x.a), ptext(x.b)))),
    summaries: new Set(dismissed.map((p) => lower(p.summary))),
    ptext,
  };
}

// Validate what the model (or the offline rules) proposed against the live
// case. Anything that does not resolve to real passages, tables or allowed
// values is dropped rather than shown.
export function normalizeProposals(raw, caseId, wp) {
  const inCase = (id) => store.get("passages", id)?.caseId === caseId;
  const out = [];
  let dropped = 0;
  let alreadyDecided = 0;
  const decided = decidedMemory(caseId);
  for (const p of raw ?? []) {
    let payload = null;
    let before = null;
    let summary = "";
    let passageIds = [];
    if (p.type === "add_event") {
      const ids = (p.passage_ids ?? []).filter(inCase);
      if (!p.title?.trim() || !ids.length) { dropped++; continue; }
      const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(p.time ?? "") ? p.time : "";
      const date = /^\d{4}-\d{2}-\d{2}$/.test(p.date ?? "") ? p.date : "";
      if (wp.events.some((e) => e.title.toLowerCase() === p.title.trim().toLowerCase())) { dropped++; continue; }
      if (decided.eventTitles.has(lower(p.title))) { alreadyDecided++; continue; }
      payload = { title: p.title.trim().slice(0, 200), date, time, passageId: ids[0], claimedTime: p.time_text ?? "" };
      passageIds = [ids[0]];
      summary = `Add to timeline: ${short(payload.title)}${time ? ` (${time})` : ""}`;
    } else if (p.type === "add_assertion") {
      const ids = (p.passage_ids ?? []).filter(inCase);
      if (!p.text?.trim() || !ids.length) { dropped++; continue; }
      if (wp.assertions.some((a) => a.text.toLowerCase() === p.text.trim().toLowerCase())) { dropped++; continue; }
      if (decided.assertionTexts.has(lower(p.text))) { alreadyDecided++; continue; }
      payload = { text: p.text.trim(), attributedTo: p.attributed_to ?? "", support: ids, kind: "fact" };
      passageIds = ids;
      summary = `Add to assertion ledger: ${short(payload.text)}`;
    } else if (p.type === "flag_contradiction") {
      if (!inCase(p.passage_a) || !inCase(p.passage_b) || p.passage_a === p.passage_b || !ai.CX_CATEGORIES.includes(p.category) || !p.description?.trim()) { dropped++; continue; }
      const key = [p.passage_a, p.passage_b].sort().join("|");
      if (wp.contradictions.some((x) => [x.a, x.b].sort().join("|") === key)) { dropped++; continue; }
      if (decided.cxPairs.has(pairKey(decided.ptext(p.passage_a), decided.ptext(p.passage_b)))) { alreadyDecided++; continue; }
      payload = { a: p.passage_a, b: p.passage_b, category: p.category, description: p.description.trim() };
      passageIds = [p.passage_a, p.passage_b];
      summary = `Flag contradiction: ${short(payload.description)}`;
    } else if (p.type === "add_table_column") {
      const t = wp.tables.find((x) => x.id === p.table_id);
      if (!t || !p.column_label?.trim() || !p.column_question?.trim()) { dropped++; continue; }
      if (t.columns.some((col) => col.label.toLowerCase() === p.column_label.trim().toLowerCase())) { dropped++; continue; }
      payload = { tableId: t.id, label: p.column_label.trim().slice(0, 60), question: p.column_question.trim().slice(0, 500), kind: /time|date|when/i.test(p.column_label) ? "time" : "text" };
      summary = `Add column "${payload.label}" to ${t.title}`;
    } else if (p.type === "add_board_note") {
      if (!p.text?.trim()) { dropped++; continue; }
      payload = { text: p.text.trim().slice(0, 2000) };
      summary = `Add note to investigation board: ${short(payload.text)}`;
    } else if (p.type === "flag_for_disclosure_review") {
      const ids = (p.passage_ids ?? []).filter(inCase);
      if (!ids.length || !actions.CONCERNS.includes(p.concern)) { dropped++; continue; }
      payload = { passageId: ids[0], concern: p.concern, note: (p.text ?? "").trim() };
      passageIds = [ids[0]];
      summary = `Queue for attorney disclosure review (${p.concern.replace(/_/g, " ")})`;
    } else if (p.type === "edit_event") {
      const e = wp.events.find((x) => x.id === p.target_id);
      if (!e) { dropped++; continue; }
      const change = {};
      if (p.title?.trim() && p.title.trim() !== e.title) change.title = p.title.trim().slice(0, 200);
      if (/^([01]\d|2[0-3]):[0-5]\d$/.test(p.time ?? "") && p.time !== e.time) change.time = p.time;
      if (/^\d{4}-\d{2}-\d{2}$/.test(p.date ?? "") && p.date !== e.date) change.date = p.date;
      if (!Object.keys(change).length) { dropped++; continue; }
      before = Object.fromEntries(Object.keys(change).map((k) => [k, e[k]]));
      payload = { eventId: e.id, ...change };
      passageIds = (p.passage_ids ?? []).filter(inCase);
      summary = `Edit timeline event "${short(e.title, 60)}": ${Object.keys(change).map((k) => `${k} ${before[k] || "(none)"} → ${change[k]}`).join(", ")}`;
    } else if (p.type === "edit_assertion") {
      const a = wp.assertions.find((x) => x.id === p.target_id);
      if (!a || !p.text?.trim() || p.text.trim() === a.text) { dropped++; continue; }
      before = { text: a.text };
      payload = { assertionId: a.id, action: "edit", text: p.text.trim(), note: String(p.reason ?? "").trim().slice(0, 500) };
      passageIds = (p.passage_ids ?? []).filter(inCase);
      summary = `Reword assertion: ${short(payload.text)}`;
    } else if (p.type === "merge_events") {
      const keep = wp.events.find((x) => x.id === p.target_id);
      const dup = wp.events.find((x) => x.id === p.merge_id);
      if (!keep || !dup || keep.id === dup.id) { dropped++; continue; }
      before = { keep: { id: keep.id, title: keep.title, time: keep.time }, merge: { id: dup.id, title: dup.title, time: dup.time } };
      payload = { keepId: keep.id, mergeId: dup.id, reason: String(p.reason ?? "").trim().slice(0, 500) };
      passageIds = [...new Set([...keep.supports, ...dup.supports].map((s) => s.passageId))].slice(0, 6);
      summary = `Merge duplicate event "${short(dup.title, 60)}" into "${short(keep.title, 60)}"`;
    } else if (p.type === "remove_item") {
      const collection = ["events", "assertions", "contradictions"].find((col) => wp[col].some((x) => x.id === p.target_id));
      if (!collection || !String(p.reason ?? "").trim()) { dropped++; continue; }
      const x = wp[collection].find((y) => y.id === p.target_id);
      const what = collection === "events" ? x.title : collection === "assertions" ? x.text : x.description;
      before = { collection, label: what };
      payload = { collection, id: x.id, reason: String(p.reason).trim().slice(0, 500) };
      passageIds = (p.passage_ids ?? []).filter(inCase);
      summary = `Remove ${collection === "events" ? "timeline event" : collection === "assertions" ? "assertion" : "contradiction"}: ${short(what)}`;
    } else {
      dropped++;
      continue;
    }
    if (decided.summaries.has(lower(summary))) { alreadyDecided++; continue; }
    out.push({ id: `PR${out.length + 1}`, type: p.type, reason: String(p.reason ?? "").trim(), summary, payload, ...(before ? { before } : {}), passageIds, status: "pending", decidedBy: null, decidedAt: null, note: "", result: null });
  }
  return { proposals: out, dropped, alreadyDecided };
}

const EXECUTE = {
  add_event: (c, who, p, origin) => ({ kind: "event", id: actions.createEvent(c, who, p, origin).id }),
  add_assertion: (c, who, p, origin) => ({ kind: "assertion", id: actions.createAssertion(c, who, p, origin).id }),
  flag_contradiction: (c, who, p, origin) => ({ kind: "contradiction", id: actions.createContradiction(c, who, p, origin).id }),
  add_table_column: (c, who, p, origin) => ({ kind: "table", id: actions.addTableColumn(c, who, p, origin).id }),
  add_board_note: (c, who, p, origin) => ({ kind: "note", id: actions.addBoardNote(c, who, p, origin).id }),
  flag_for_disclosure_review: (c, who, p, origin) => ({ kind: "disclosure", id: actions.flagDisclosure(c, who, p, origin).id }),
  edit_event: (c, who, p, origin) => ({ kind: "event", id: actions.editEvent(c, who, p, origin).id }),
  edit_assertion: (c, who, p, origin) => ({ kind: "assertion", id: actions.reviewAssertion(c, who, p, origin).id }),
  merge_events: (c, who, p, origin) => ({ kind: "event", id: actions.mergeEvents(c, who, p, origin).id }),
  remove_item: (c, who, p, origin) => ({ kind: actions.REMOVABLE[p.collection], id: actions.removeItem(c, who, p, origin).id, removed: true }),
};

// A suggested change to an existing item is only approved against the item as
// Nyaya saw it. If someone changed or removed it since, the card must be redone.
function checkUnchanged(c, p) {
  const changed = () => bad("This item changed after Nyaya suggested this. Dismiss the card and ask again.");
  if (p.type === "edit_event") {
    const e = store.get("events", p.payload.eventId);
    if (!e || e.removed || Object.entries(p.before ?? {}).some(([k, v]) => e[k] !== v)) throw changed();
  } else if (p.type === "edit_assertion") {
    const a = store.get("assertions", p.payload.assertionId);
    if (!a || a.removed || a.text !== p.before?.text) throw changed();
  } else if (p.type === "merge_events") {
    for (const id of [p.payload.keepId, p.payload.mergeId]) if (!store.get("events", id) || store.get("events", id).removed) throw changed();
  } else if (p.type === "remove_item") {
    const x = store.get(p.payload.collection, p.payload.id);
    if (!x || x.removed) throw changed();
  }
}

// Fields a reviewer may adjust on the card before approving.
const EDITABLE = { add_event: ["title", "time", "date"], add_assertion: ["text", "attributedTo"], flag_contradiction: ["description", "category"], add_table_column: ["label", "question"], add_board_note: ["text"], flag_for_disclosure_review: ["note", "concern"], edit_event: ["title", "time", "date"], edit_assertion: ["text"], merge_events: ["reason"], remove_item: ["reason"] };

export function decideProposal({ message, proposalId, action, edits = {}, note = "", who }) {
  const p = message.proposals?.find((x) => x.id === proposalId);
  if (!p) throw Object.assign(new Error("Proposal not found"), { status: 404 });
  if (p.status !== "pending") throw bad(`This proposal was already ${p.status}.`);
  const c = store.get("cases", message.caseId);
  const at = new Date().toISOString();
  if (action === "dismiss") {
    Object.assign(p, { status: "dismissed", decidedBy: who.name, decidedAt: at, note: String(note).slice(0, 500) });
    store.update("messages", message.id, { proposals: message.proposals });
    store.audit(c.id, who, "proposal.dismissed", message.id, { proposal: p.id, type: p.type, summary: p.summary, note: p.note });
    return p;
  }
  if (action !== "approve") throw bad("action must be approve or dismiss");
  const payload = { ...p.payload };
  for (const k of EDITABLE[p.type] ?? []) if (edits[k] != null) payload[k] = typeof edits[k] === "string" ? edits[k].trim() : edits[k];
  const edited = JSON.stringify(payload) !== JSON.stringify(p.payload);
  const origin = { via: "nyaya_proposal", threadId: message.threadId, messageId: message.id, proposal: p.id, mode: message.mode, model: message.model, edited };
  checkUnchanged(c, p);
  const result = EXECUTE[p.type](c, who, payload, origin);
  Object.assign(p, { status: "approved", decidedBy: who.name, decidedAt: at, note: String(note).slice(0, 500), result, payload, edited });
  store.update("messages", message.id, { proposals: message.proposals });
  store.audit(c.id, who, "proposal.approved", message.id, { proposal: p.id, type: p.type, summary: p.summary, edited, result, proposedBy: message.mode === "claude" ? `Nyaya (${message.model})` : "Nyaya (offline rules)" });
  return p;
}

// An answer is out of date when a passage it cites no longer exists, its
// source was retracted, or the source's content changed since the answer.
export function staleness(message) {
  if (message.role !== "assistant") return null;
  const ids = new Set([...(message.sentences ?? []).flatMap((s) => s.passageIds ?? []), ...(message.proposals ?? []).flatMap((p) => p.passageIds ?? [])].filter((id) => !String(id).startsWith("LAW-")));
  const reasons = new Set();
  for (const id of ids) {
    const p = store.get("passages", id);
    if (!p) { reasons.add("A cited passage no longer exists."); continue; }
    const s = store.get("sources", p.sourceId);
    if (!s || s.status === "retracted") reasons.add(`${s?.name ?? "A cited source"} was withdrawn from the case.`);
    else if (message.sourceShas?.[s.id] && message.sourceShas[s.id] !== s.sha256) reasons.add(`${s.name} changed after this answer.`);
  }
  return reasons.size ? [...reasons] : null;
}

export function sourceShas(message) {
  const out = {};
  const ids = [...(message.sentences ?? []).flatMap((s) => s.passageIds ?? []), ...(message.proposals ?? []).flatMap((p) => p.passageIds ?? [])];
  for (const id of ids) {
    const p = store.get("passages", id);
    const s = p && store.get("sources", p.sourceId);
    if (s) out[s.id] = s.sha256;
  }
  return out;
}

// One-time: earlier single-shot Ask Nyaya questions become a thread so no
// history is lost.
export function migrateQa(c) {
  if (c.qaMigrated) return;
  const qa = store.all("qa", { caseId: c.id });
  if (qa.length && !store.all("threads", { caseId: c.id }).length) {
    const first = qa[0];
    const last = qa[qa.length - 1];
    const t = store.insert("threads", { caseId: c.id, title: "Earlier questions", createdBy: first.askedBy ?? "Unknown user", createdAt: first.at, updatedAt: last.at, archived: false }, { persist: false });
    for (const q of qa) {
      store.insert("messages", { threadId: t.id, caseId: c.id, role: "user", text: q.question, author: q.askedBy, at: q.at }, { persist: false });
      const { id, question, askedBy, caseId, ...answer } = q; // eslint-disable-line no-unused-vars
      const m = { threadId: t.id, caseId: c.id, role: "assistant", ...answer, proposals: [], at: q.at };
      m.sourceShas = sourceShas(m);
      store.insert("messages", m, { persist: false });
    }
  }
  store.update("cases", c.id, { qaMigrated: true });
}

export async function sendMessage({ thread, text, who }) {
  const c = store.get("cases", thread.caseId);
  const history = store.all("messages", { threadId: thread.id });
  const sources = store.all("sources", { caseId: c.id }).filter((s) => s.status !== "retracted");
  const live = new Set(sources.map((s) => s.id));
  const passages = store.all("passages", { caseId: c.id }).filter((p) => live.has(p.sourceId));
  const wp = workProduct(c.id);
  const now = new Date().toISOString();
  const result = await ai.chatTurn({ caseRec: c, sources, passages, workProduct: wp, history, question: text });
  const userMsg = store.insert("messages", { threadId: thread.id, caseId: c.id, role: "user", text, author: who.name, at: now }, { persist: false });
  const { proposals, dropped, alreadyDecided } = normalizeProposals(result.proposals, c.id, wp);
  const reply = { threadId: thread.id, caseId: c.id, role: "assistant", mode: result.mode, model: result.model, usage: result.usage ?? null, cost: usageCost(result.model, result.usage), abstained: result.abstained, sentences: result.sentences, gaps: result.gaps, proposals, droppedProposals: dropped, alreadyDecidedProposals: alreadyDecided, contextSize: result.contextSize, law: result.law ?? {}, citationsRemoved: result.citationsRemoved ?? [], lawState: result.lawState ?? null, at: new Date().toISOString() };
  reply.sourceShas = sourceShas(reply);
  const asst = store.insert("messages", reply, { persist: false });
  const patch = { updatedAt: asst.at };
  if (!history.length && (!thread.title || thread.title === "New chat")) patch.title = short(text.replace(/\s+/g, " "), 60);
  Object.assign(thread, patch);
  store.audit(c.id, who, "nyaya.chat", thread.id, { message: userMsg.id, reply: asst.id, text, mode: result.mode, model: result.model, abstained: result.abstained, proposals: proposals.map((p) => p.type), usage: result.usage ?? null, lawCited: Object.keys(result.law ?? {}).length, citationsRemoved: result.citationsRemoved ?? [] }, { persist: false });
  store.save();
  return { user: userMsg, assistant: { ...asst, stale: staleness(asst) }, thread };
}
