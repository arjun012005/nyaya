// Suppression checklist: the stops, arrests, searches, statements and
// identification procedures the record shows, each with the passages that
// raise it and the facts to confirm. A worklist for a lawyer; it never says
// whether evidence would be suppressed. Decisions are kept on the case.
import React, { useEffect, useState } from "react";
import { ChevronRight, ShieldQuestion } from "lucide-react";
import { api } from "../api.js";
import { Cite, DraftLawCite, ErrorNote, Modal, Notice, fmtDate, useAction, useCase } from "../ui.jsx";

const DECISION_TONE = { checked: "t-ok", concern: "t-warn", not_applicable: "faint" };

function Decide({ item, decisions, onClose, onSaved }) {
  const ctx = useCase();
  const [status, setStatus] = useState(item.decision?.status ?? "checked");
  const [note, setNote] = useState(item.decision?.note ?? "");
  const { busy, error, run } = useAction();
  const needsNote = status === "concern" || status === "not_applicable";
  return (
    <Modal title={item.name} onClose={onClose}>
      <label className="field">Decision
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          {Object.entries(decisions).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </label>
      <label className="field">Note{needsNote ? "" : " (optional)"}
        <textarea rows={3} value={note} placeholder={status === "not_applicable" ? "Why this is not an issue in this case" : "What you checked or what to follow up"} onChange={(e) => setNote(e.target.value)} />
      </label>
      <ErrorNote error={error} />
      <div className="modal-actions">
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy || (needsNote && !note.trim())} onClick={() => run(async () => { onSaved(await api.patch(`/api/cases/${ctx.c.id}/suppression/${item.id}`, { status, note })); })}>Save</button>
      </div>
    </Modal>
  );
}

function Item({ item, decisions, onSaved }) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const d = item.decision;
  return (
    <div className="charge">
      <button className="charge-head" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <ChevronRight className={open ? "open" : ""} />
        <span className="charge-name"><strong>{item.name}</strong> <span className="muted">{item.basis}</span></span>
        <span className="ml-auto small">
          {d ? <span className={DECISION_TONE[d.status] ?? ""}>{d.label}</span> : <span className="faint">Not reviewed</span>}
          {item.newSinceDecision > 0 && <span className="t-warn"> · {item.newSinceDecision} new passage{item.newSinceDecision === 1 ? "" : "s"} since</span>}
        </span>
      </button>
      {open && (
        <div className="charge-body">
          <p className="small">{item.why}</p>
          {item.law.length > 0 && <div className="cites">{item.law.map((id) => <DraftLawCite key={id} id={id} />)}</div>}
          <div className="charge-sub">
            <div className="eyebrow">Where the record raises it ({item.matched} passage{item.matched === 1 ? "" : "s"})</div>
            <div className="cites">{item.passageIds.map((id) => <Cite key={id} id={id} compact />)}</div>
          </div>
          <div className="charge-sub">
            <div className="eyebrow">Facts to confirm</div>
            <ul>
              {item.facts.map((f, i) => (
                <li key={i}>
                  {f.text}{" "}
                  {f.found
                    ? <span className="small">Mentioned: <span className="cites">{f.passageIds.map((id) => <Cite key={id} id={id} compact />)}</span></span>
                    : <span className="small t-warn">Not found in the record. Ask the officer or get the report.</span>}
                </li>
              ))}
            </ul>
          </div>
          {d && <p className="small">{d.label} by <strong>{d.by}</strong>, {fmtDate(d.at)}{d.note ? `. ${d.note}` : ""}</p>}
          <div className="charge-actions"><button className="btn xs" onClick={() => setEditing(true)}>{d ? "Change decision" : "Record decision"}</button></div>
        </div>
      )}
      {editing && <Decide item={item} decisions={decisions} onClose={() => setEditing(false)} onSaved={(r) => { onSaved(r); setEditing(false); }} />}
    </div>
  );
}

export default function Suppression() {
  const ctx = useCase();
  const [r, setR] = useState(null);
  const [error, setError] = useState(null);
  const [showAll, setShowAll] = useState(false);
  useEffect(() => {
    let live = true;
    api.get(`/api/cases/${ctx.c.id}/suppression`).then((x) => live && setR(x)).catch((e) => live && setError(e));
    return () => { live = false; };
  }, [ctx.c.id, ctx.passages.length]);
  if (error) return <ErrorNote error={error} />;
  if (!r) return null;
  if (!r.available) return <section className="panel charges-panel"><h2 className="charges-title"><ShieldQuestion aria-hidden />Suppression issues to check</h2><p className="muted small">{r.reason}</p></section>;
  const raised = r.items.filter((x) => x.raised);
  const quiet = r.items.filter((x) => !x.raised);
  const open = raised.filter((x) => !x.decision).length;
  return (
    <section className="panel charges-panel">
      <h2 className="charges-title"><ShieldQuestion aria-hidden />Suppression issues to check</h2>
      <p className="small muted">{raised.length ? `${raised.length} area${raised.length === 1 ? "" : "s"} the record raises${open ? `, ${open} not reviewed yet` : ", all reviewed"}.` : "The record does not show a stop, arrest, search, statement or identification procedure yet."} Built from the case's own documents, without Claude.</p>
      <Notice tone="warn">{r.about}</Notice>
      {raised.map((x) => <Item key={x.id} item={x} decisions={r.decisions} onSaved={setR} />)}
      {quiet.length > 0 && (
        <p className="small muted">
          <button className="btn xs" onClick={() => setShowAll((v) => !v)}>{showAll ? "Hide" : "Show"} areas the record does not raise ({quiet.length})</button>
        </p>
      )}
      {showAll && <ul className="small muted">{quiet.map((x) => <li key={x.id}><strong>{x.name}</strong>: {x.why}</li>)}</ul>}
    </section>
  );
}
