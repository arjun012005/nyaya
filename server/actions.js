// Case actions shared by the manual endpoints and by approved Nyaya proposals.
// One code path means an approved proposal is validated and audited exactly
// like the same action taken by hand. `origin` is recorded in the audit entry
// when the action came from a Nyaya proposal.
import crypto from "node:crypto";
import * as store from "./store.js";
import { CX_CATEGORIES } from "./ai.js";
import { slug } from "./tables.js";

export function bad(msg) {
  return Object.assign(new Error(msg), { status: 400 });
}

const inCase = (caseId, passageId) => typeof passageId === "string" && store.get("passages", passageId)?.caseId === caseId;
const text = (v, name) => {
  if (v == null) return "";
  if (typeof v !== "string") throw bad(`${name} must be text`);
  return v;
};
const withOrigin = (detail, origin) => (origin ? { ...detail, origin } : detail);
// Who suggested an item that a person approved from a Nyaya proposal.
export const proposer = (origin) => (origin ? (origin.mode === "claude" ? `Nyaya (${origin.model})` : "Nyaya (offline rules)") : null);
const byline = (who, origin) => ({ createdBy: who.name, createdAt: new Date().toISOString(), ...(origin ? { proposedBy: proposer(origin), approvedBy: who.name } : {}) });

export const CONCERNS = ["potentially_exculpatory", "potential_impeachment", "other_review"];

export function createEvent(c, who, { title, date = "", time = "", passageId, claimedTime = "", note = "", location = "", actors = [] }, origin) {
  [title, date, time, claimedTime, note, location] = [text(title, "title"), text(date, "date"), text(time, "time"), text(claimedTime, "claimedTime"), text(note, "note"), text(location, "location")];
  if (!Array.isArray(actors)) throw bad("actors must be a list");
  if (!title.trim()) throw bad("title is required");
  if (!passageId || !inCase(c.id, passageId)) throw bad("An event must cite a passage from this case.");
  if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw bad("time must be HH:MM (24-hour) or empty");
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw bad("date must be YYYY-MM-DD or empty");
  const e = store.insert("events", {
    caseId: c.id, title: String(title).trim().slice(0, 200), date, time, supports: [{ passageId, claimedTime }],
    state: "unreviewed", location, actors, note, method: origin ? "nyaya_proposal" : "manual", ...byline(who, origin),
  });
  store.audit(c.id, who, "event.created", e.id, withOrigin({ title: e.title }, origin));
  return e;
}

export function createAssertion(c, who, { text: body, attributedTo = "", support = [], kind = "fact" }, origin) {
  body = text(body, "text");
  attributedTo = text(attributedTo, "attributedTo");
  if (support != null && !Array.isArray(support)) throw bad("support must be a list of passage IDs");
  if (!body.trim()) throw bad("text is required");
  const valid = (support || []).filter((id) => inCase(c.id, id));
  if (!valid.length) throw bad("An assertion must cite at least one passage from this case.");
  const a = store.insert("assertions", {
    caseId: c.id, text: body.trim(), attributedTo, kind: kind === "inference" ? "inference" : "fact",
    method: origin ? "nyaya_proposal" : "manual", model: origin?.model ?? null, confidence: 1, support: valid, conflicts: [],
    status: "unreviewed", history: [], ...byline(who, origin),
  });
  store.audit(c.id, who, "assertion.created", a.id, withOrigin({ text: a.text, support: valid }, origin));
  return a;
}

export function createContradiction(c, who, { a, b, category = "direct_conflict", description = "" }, origin) {
  description = text(description, "description");
  for (const id of [a, b]) if (!inCase(c.id, id)) throw bad("Both passages must belong to this case.");
  if (a === b) throw bad("Pick two different passages.");
  if (!CX_CATEGORIES.includes(category)) throw bad("invalid category");
  if (!String(description).trim()) throw bad("Describe how the two passages differ.");
  const key = [a, b].sort().join("|");
  if (store.all("contradictions", { caseId: c.id }).some((x) => !x.removed && [x.a, x.b].sort().join("|") === key)) throw bad("These two passages are already paired in Contradictions.");
  const x = store.insert("contradictions", {
    caseId: c.id, a, b, category, description: String(description).trim(), disposition: "open", rationale: "", reviewer: null, reviewedAt: null,
    method: origin ? "nyaya_proposal" : "manual", model: origin?.model ?? null, ...byline(who, origin),
  });
  store.audit(c.id, who, "contradiction.created", x.id, withOrigin({ a, b, category, description: x.description }, origin));
  return x;
}

export function flagDisclosure(c, who, { passageId, concern = "other_review", note = "" }, origin) {
  note = text(note, "note");
  if (!inCase(c.id, passageId)) throw bad("Passage not in this case.");
  if (!CONCERNS.includes(concern)) throw bad(`concern must be one of ${CONCERNS.join(", ")}`);
  const d = store.insert("disclosures", {
    caseId: c.id, passageId, concern, note, status: "pending_review", flaggedBy: who.name, flaggedAt: new Date().toISOString(),
    decidedBy: null, decidedAt: null, rationale: "", productionId: null,
    ...(origin ? { method: "nyaya_proposal", proposedBy: proposer(origin), approvedBy: who.name } : {}),
  });
  store.audit(c.id, who, "disclosure.flagged", d.id, withOrigin({ passageId, concern, note }, origin));
  return d;
}

export function cleanColumns(cols, existing = []) {
  const taken = new Set(existing.map((c) => c.id));
  return (cols || []).map((col) => {
    const lbl = String(col.label ?? "").trim().slice(0, 60);
    const question = String(col.question ?? "").trim().slice(0, 500);
    if (!lbl || !question) throw bad("Each column needs a label and a question.");
    let id = col.id && !taken.has(col.id) ? slug(col.id) : slug(lbl);
    while (taken.has(id)) id += "_";
    taken.add(id);
    return { id, label: lbl, question, kind: col.kind === "time" ? "time" : "text" };
  });
}

export function addTableColumn(c, who, { tableId, label, question, kind = "text" }, origin) {
  const t = store.get("tables", tableId);
  if (!t || t.caseId !== c.id) throw bad("That review table is not in this case.");
  const before = { title: t.title, columns: t.columns.map((x) => x.label), rows: t.rows };
  store.update("tables", t.id, { columns: [...t.columns, ...cleanColumns([{ label, question, kind }], t.columns)] });
  store.audit(c.id, who, "table.updated", t.id, withOrigin({ before, after: { title: t.title, columns: t.columns.map((x) => x.label), rows: t.rows } }, origin));
  return t;
}

export function addBoardNote(c, who, { text, color = "yellow" }, origin) {
  const body = String(text ?? "").trim().slice(0, 2000);
  if (!body) throw bad("A note needs text.");
  const prev = c.board ?? { positions: {}, notes: [], links: [] };
  const note = { id: `n${crypto.randomBytes(4).toString("hex")}`, text: body, color, by: who.name, at: new Date().toISOString(), ...(origin ? { proposedBy: proposer(origin) } : {}) };
  // Place it above the top-left of the existing layout so it is visible
  // without overlapping cards. Notes without a position are not drawn.
  const pts = Object.values(prev.positions ?? {});
  const at = pts.length ? { x: Math.min(...pts.map((p) => p.x)), y: Math.min(...pts.map((p) => p.y)) - 170 } : { x: 80, y: 80 };
  const positions = { ...(prev.positions ?? {}), [`note:${note.id}`]: at };
  store.update("cases", c.id, { board: { ...prev, positions, notes: [...(prev.notes ?? []), note] } });
  store.audit(c.id, who, "board.updated", c.id, withOrigin({ notesAdded: [note.id] }, origin));
  return note;
}

// --- Changing and removing existing work product ---------------------------------
// Edits, merges and removals go through these functions whether a person does
// them by hand or approves a Nyaya proposal. Nothing is ever hard-deleted: a
// removed item keeps its record, with who removed it, when and why, and can be
// restored. Sources (evidence) and disclosure flags are never removable here.

export const REMOVABLE = { events: "event", assertions: "assertion", contradictions: "contradiction" };
export const isLive = (x) => !x?.removed;

function itemIn(c, collection, id) {
  if (!REMOVABLE[collection]) throw bad("Only timeline events, assertions and contradictions can be changed this way.");
  const x = typeof id === "string" ? store.get(collection, id) : null;
  if (!x || x.caseId !== c.id) throw bad(`That ${REMOVABLE[collection]} is not in this case.`);
  return x;
}
function liveItem(c, collection, id) {
  const x = itemIn(c, collection, id);
  if (x.removed) throw bad(`That ${REMOVABLE[collection]} was removed. Restore it first.`);
  return x;
}
const reasonText = (reason) => {
  const r = text(reason, "reason").trim().slice(0, 500);
  if (!r) throw bad("Give a reason. Removals are recorded with who removed the item and why.");
  return r;
};

// Change an event's wording or time. Only the fields given are changed.
export function editEvent(c, who, { eventId, title, date, time, location }, origin) {
  const e = liveItem(c, "events", eventId);
  const patch = {};
  if (title != null) { if (!text(title, "title").trim()) throw bad("title cannot be empty"); patch.title = title.trim().slice(0, 200); }
  if (date != null) { if (text(date, "date") && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw bad("date must be YYYY-MM-DD or empty"); patch.date = date; }
  if (time != null) { if (text(time, "time") && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw bad("time must be HH:MM (24-hour) or empty"); patch.time = time; }
  if (location != null) patch.location = text(location, "location").slice(0, 200);
  for (const k of Object.keys(patch)) if (patch[k] === e[k]) delete patch[k];
  if (!Object.keys(patch).length) throw bad("Nothing to change: the event already says that.");
  const before = Object.fromEntries(Object.keys(patch).map((k) => [k, e[k]]));
  store.update("events", e.id, patch);
  store.audit(c.id, who, "event.updated", e.id, withOrigin({ before, after: patch }, origin));
  return e;
}

// Review actions on an assertion (accept, reject, flag, edit, reopen), shared by
// the ledger buttons and by approved Nyaya edits.
export const ASSERTION_ACTIONS = { accept: "accepted", reject: "rejected", flag: "flagged", edit: "edited", reopen: "unreviewed" };
export function reviewAssertion(c, who, { assertionId, action, text: newText, note = "" }, origin) {
  const a = liveItem(c, "assertions", assertionId);
  const status = ASSERTION_ACTIONS[action];
  if (!status) throw bad(`action must be one of ${Object.keys(ASSERTION_ACTIONS).join(", ")}`);
  note = text(note, "note");
  if ((action === "reject" || action === "flag") && !note.trim()) throw bad("A reason is required to reject or flag.");
  const before = { status: a.status, text: a.text };
  const patch = { status };
  if (action === "edit") {
    if (!text(newText, "text").trim()) throw bad("Edited text is required.");
    patch.text = newText.trim();
    if (patch.text === a.text) throw bad("Nothing to change: the assertion already says that.");
  }
  a.history.push({ at: new Date().toISOString(), by: who.name, role: who.role, action: status, note, before: action === "edit" ? before.text : undefined, ...(origin ? { proposedBy: proposer(origin) } : {}) });
  store.update("assertions", a.id, patch);
  store.audit(c.id, who, `assertion.${status}`, a.id, withOrigin({ before, after: { status, text: patch.text ?? a.text }, note }, origin));
  return a;
}

// Fold a duplicate event into the one that stays. The kept event gains the
// duplicate's citations (and any time, date or place it lacked); the duplicate
// is removed with a pointer to where it went.
export function mergeEvents(c, who, { keepId, mergeId, reason = "" }, origin) {
  if (keepId === mergeId) throw bad("Pick two different events.");
  const keep = liveItem(c, "events", keepId);
  const dup = liveItem(c, "events", mergeId);
  const seen = new Set(keep.supports.map((s) => s.passageId));
  const patch = { supports: [...keep.supports, ...dup.supports.filter((s) => !seen.has(s.passageId))] };
  for (const k of ["time", "date", "location"]) if (!keep[k] && dup[k]) patch[k] = dup[k];
  const actors = [...new Set([...(keep.actors ?? []), ...(dup.actors ?? [])])];
  if (actors.length !== (keep.actors ?? []).length) patch.actors = actors;
  const before = Object.fromEntries(Object.keys(patch).map((k) => [k, keep[k]]));
  const why = text(reason, "reason").trim().slice(0, 500) || `Duplicate of "${keep.title}"`;
  store.update("events", keep.id, patch);
  store.update("events", dup.id, { removed: { by: who.name, role: who.role, at: new Date().toISOString(), reason: why, mergedInto: keep.id, ...(origin ? { proposedBy: proposer(origin) } : {}) } });
  store.audit(c.id, who, "event.merged", keep.id, withOrigin({ merged: dup.id, mergedTitle: dup.title, before, after: patch, reason: why }, origin));
  store.audit(c.id, who, "event.removed", dup.id, withOrigin({ reason: why, mergedInto: keep.id, title: dup.title }, origin));
  return keep;
}

const summaryOf = (collection, x) => (collection === "events" ? { title: x.title } : collection === "assertions" ? { text: x.text } : { description: x.description });

export function removeItem(c, who, { collection, id, reason }, origin) {
  const x = liveItem(c, collection, id);
  const why = reasonText(reason);
  store.update(collection, x.id, { removed: { by: who.name, role: who.role, at: new Date().toISOString(), reason: why, ...(origin ? { proposedBy: proposer(origin) } : {}) } });
  store.audit(c.id, who, `${REMOVABLE[collection]}.removed`, x.id, withOrigin({ reason: why, ...summaryOf(collection, x) }, origin));
  return x;
}

export function restoreItem(c, who, { collection, id }) {
  const x = itemIn(c, collection, id);
  if (!x.removed) throw bad(`That ${REMOVABLE[collection]} is not removed.`);
  const was = x.removed;
  store.update(collection, x.id, { removed: null });
  store.audit(c.id, who, `${REMOVABLE[collection]}.restored`, x.id, { removedBy: was.by, removedReason: was.reason, ...(was.mergedInto ? { mergedInto: was.mergedInto } : {}), ...summaryOf(collection, x) });
  return x;
}
