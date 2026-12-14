// Change history for any case item, read from the audit log, with restore.
// Restoring puts back the values an earlier change replaced, as a new recorded
// change; nothing is erased.
import React, { useCallback, useEffect, useState } from "react";
import { History, RotateCcw } from "lucide-react";
import { api } from "./api.js";
import { ErrorNote, LABELS, Modal, fmtDate, label, useAction, useCase } from "./ui.jsx";

const FIELD = {
  title: "Title", caseNumber: "Case number", jurisdiction: "Jurisdiction", matterType: "Matter type", status: "Status",
  expected: "Expected material", deadlines: "Deadlines", team: "Team", state: "Status", note: "Note", date: "Date", time: "Time",
  supports: "Supporting sources", label: "Label", description: "Description", authority: "Authority note", links: "Linked passages",
  missing: "Missing material", questions: "Open questions", disposition: "Disposition", rationale: "Rationale",
  productionId: "Production ID", text: "Text", columns: "Columns", rows: "Rows", value: "Value", review: "Review",
  notesAdded: "Notes added", notesRemoved: "Notes removed", notesEdited: "Notes edited", linksAdded: "Threads added", linksRemoved: "Threads removed",
  restoredFromAt: "Restored values from before the change of", concern: "Concern", question: "Question", revision: "Revision",
  previous: "Previous revision", mode: "Mode", model: "Model", cells: "Cells", reason: "Reason", name: "File",
};
const fieldName = (k) => FIELD[k] ?? k.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase());

const ACTIONS = {
  "case.created": "Case opened", "case.updated": "Case details changed", "case.restored": "Case details restored", "board.updated": "Board changed",
  "event.created": "Timeline event added", "event.updated": "Timeline event changed", "event.restored": "Timeline event restored",
  "issue.created": "Element/issue added", "issue.updated": "Element/issue changed", "issue.restored": "Element/issue restored",
  "contradiction.created": "Contradiction added", "contradiction.reviewed": "Contradiction reviewed", "contradiction.restored": "Contradiction review restored",
  "disclosure.flagged": "Flagged for disclosure review", "disclosure.decided": "Disclosure decision recorded", "disclosure.restored": "Disclosure decision restored",
  "assertion.created": "Assertion added", "assertion.accepted": "Assertion accepted", "assertion.edited": "Assertion edited", "assertion.rejected": "Assertion rejected",
  "assertion.flagged": "Assertion flagged", "assertion.unreviewed": "Assertion reopened", "assertion.restored": "Assertion restored",
  "table.created": "Review table created", "table.updated": "Review table changed", "table.restored": "Review table restored", "table.archived": "Review table archived",
  "table.unarchived": "Review table restored from archive", "table.deleted": "Review table deleted", "table.filled": "Review table filled",
  "source.ingested": "Source added", "source.original_viewed": "Original file viewed", "source.analyzed": "Facts extracted from source",
  "nyaya.asked": "Question asked", "nyaya.challenge": "Adversarial review run", "contradictions.scanned": "Contradiction scan run",
  "document.created": "Draft created", "document.saved": "Draft saved", "document.restored": "Draft revision restored", "document.exported": "Draft exported",
  "audit.verified": "Audit log integrity checked",
};
export const actionName = (a) => ACTIONS[a] ?? (a.startsWith("table.cell_") ? `Table cell ${a.slice(11)}` : a.replace(/[._]/g, " ").replace(/^./, (c) => c.toUpperCase()));

// The kind of thing an action is about, for filtering.
export const actionKind = (a) => {
  const k = a.split(".")[0];
  return { nyaya: "AI runs", contradictions: "AI runs", source: "Sources", case: "Case details", board: "Board", event: "Timeline", issue: "Elements / issues", contradiction: "Contradictions", disclosure: "Disclosure", assertion: "Assertions", table: "Review tables", document: "Drafts", suggestion: "Drafts", incoming: "Incoming documents", audit: "Audit log" }[k] ?? "Other";
};

function fmtVal(v) {
  if (v == null || v === "") return "(empty)";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "string") return LABELS[v] ? label(v) : v;
  if (typeof v === "number") return String(v);
  if (Array.isArray(v)) {
    if (!v.length) return "(none)";
    if (v.every((x) => typeof x === "string")) return v.join("; ");
    if (v.every((x) => x?.passageId)) return `${v.length} passage${v.length === 1 ? "" : "s"}${v[0].relation ? ` (${v.filter((x) => x.relation === "supporting").length} supporting, ${v.filter((x) => x.relation === "contrary").length} contrary)` : ""}`;
    return v.map((x) => (typeof x === "object" ? [x.label ?? x.name ?? x.title, x.date ?? x.role ?? x.status].filter(Boolean).join(" — ") || JSON.stringify(x) : String(x))).join("; ");
  }
  return v.label ?? v.title ?? JSON.stringify(v);
}

// Readable rows for one audit entry: changed fields, then other details.
export function Changes({ d }) {
  if (!d || !Object.keys(d).length) return null;
  const { before, after, restoredFrom, ...rest } = d;
  const rows = [];
  if (before && typeof before === "object") {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after ?? {})])];
    for (const k of keys) {
      if (after && JSON.stringify(before[k]) === JSON.stringify(after[k])) continue;
      rows.push(<li key={k}><span className="hx-f">{fieldName(k)}</span> <span className="hx-old">{fmtVal(before[k])}</span> <span aria-hidden>→</span> <span className="hx-new">{after ? fmtVal(after[k]) : "?"}</span></li>);
    }
  }
  for (const [k, v] of Object.entries(rest)) {
    if (v == null || v === "" || (Array.isArray(v) && !v.length)) continue;
    if (k === "notesEdited") {
      v.forEach((x, i) => rows.push(<li key={`ne${i}`}><span className="hx-f">Note edited</span> <span className="hx-old">{x.before}</span> <span aria-hidden>→</span> <span className="hx-new">{x.after}</span></li>));
      continue;
    }
    if (k === "restoredFromAt") { rows.push(<li key={k}><span className="hx-f">{fieldName(k)}</span> {fmtDate(v)}</li>); continue; }
    rows.push(<li key={k}><span className="hx-f">{k === "note" && restoredFrom ? "Reason" : fieldName(k)}</span> {fmtVal(v)}</li>);
  }
  return rows.length ? <ul className="hx-changes">{rows}</ul> : null;
}

function Restore({ entry, current, onDone, onCancel }) {
  const { busy, error, run } = useAction();
  const [note, setNote] = useState("");
  const keys = Object.keys(entry.restore).filter((k) => JSON.stringify(current[k]) !== JSON.stringify(entry.restore[k]));
  return (
    <div className="hx-restore">
      {keys.length ? (
        <>
          <p className="small">Restoring sets these back to what they were before this change. It is recorded as a new change under your name; this entry and everything since stay in the log.</p>
          <ul className="hx-changes">{keys.map((k) => <li key={k}><span className="hx-f">{fieldName(k)}</span> <span className="hx-old">{fmtVal(current[k])}</span> <span aria-hidden>→</span> <span className="hx-new">{fmtVal(entry.restore[k])}</span></li>)}</ul>
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Reason for restoring (recommended)" />
        </>
      ) : <p className="small muted">The item already has these values.</p>}
      <ErrorNote error={error} />
      <div className="btn-row">
        <button className="btn sm primary" disabled={busy || !keys.length} onClick={() => run(async () => { await api.post(`/api/audit/${entry.id}/restore`, { note }); await onDone(); })}><RotateCcw />Restore</button>
        <button className="btn sm" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

export function HistoryModal({ id, title, onClose }) {
  const ctx = useCase();
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);
  const [restoring, setRestoring] = useState(null);
  const load = useCallback(() => api.get(`/api/items/${id}/history`).then(setData).catch((e) => setErr(e.message)), [id]);
  useEffect(() => { load(); }, [load]);
  return (
    <Modal title={title ?? "Change history"} onClose={onClose} wide>
      <ErrorNote error={err} />
      {data && !data.entries.length && <p className="muted">No changes recorded.</p>}
      <ol className="hx-list">
        {data?.entries.map((e) => (
          <li key={e.id}>
            <div className="hx-head">
              <strong>{actionName(e.action)}</strong>
              <span className="muted small">{e.actor} ({e.role}) · {fmtDate(e.at)}</span>
              {e.restore && restoring !== e.id && <button className="btn xs ghost ml-auto" onClick={() => setRestoring(e.id)}><RotateCcw />Restore previous values</button>}
            </div>
            <Changes d={e.detail} />
            {restoring === e.id && <Restore entry={e} current={data.current} onCancel={() => setRestoring(null)} onDone={async () => { setRestoring(null); await ctx.reload(); await load(); }} />}
          </li>
        ))}
      </ol>
    </Modal>
  );
}

export function HistoryButton({ id, title, className = "btn xs ghost", children }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className={className} onClick={() => setOpen(true)} title="Who changed this, when, and what it was before"><History />{children ?? "History"}</button>
      {open && <HistoryModal id={id} title={title} onClose={() => setOpen(false)} />}
    </>
  );
}
