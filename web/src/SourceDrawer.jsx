import React, { useEffect, useRef, useState } from "react";
import { Download, X } from "lucide-react";
import { api } from "./api.js";
import { ErrorNote, Pill, fmtDate, label, useAction, useCase } from "./ui.jsx";

// Source viewer: the original text of a source, passage by passage, with the
// cited passage highlighted. Every passage can be linked into the case model.
export default function SourceDrawer({ sourceId, passageId, onClose }) {
  const ctx = useCase();
  const s = ctx.bySource[sourceId];
  const passages = ctx.passages.filter((p) => p.sourceId === sourceId).sort((a, b) => a.seq - b.seq);
  const [active, setActive] = useState(passageId ?? null);
  const ref = useRef(null);

  useEffect(() => setActive(passageId ?? null), [passageId, sourceId]);
  useEffect(() => {
    if (!active) return;
    const el = ref.current?.querySelector(`[data-pid="${CSS.escape(active)}"]`);
    el?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [active, sourceId]);

  if (!s) return null;
  const dupOf = s.duplicateOf ? ctx.bySource[s.duplicateOf] : null;

  return (
    <aside className="drawer" aria-label="Source viewer">
      <div className="drawer-head">
        <div>
          <div className="eyebrow">Source · {label(s.kind)}</div>
          <h2>{s.name}</h2>
        </div>
        <button className="icon-btn" onClick={onClose} aria-label="Close source"><X /></button>
      </div>
      <div className="drawer-body">
      <dl className="meta-grid">
        <dt>Status</dt><dd><Pill value={s.status} /></dd>
        <dt>Custodian</dt><dd>{s.custodian || "—"}</dd>
        <dt>Origin</dt><dd>{s.origin}</dd>
        <dt>Ingested</dt><dd>{fmtDate(s.ingestedAt)} by {s.ingestedBy}</dd>
        <dt>SHA-256</dt><dd className="mono small" title={s.sha256}>{s.sha256.slice(0, 24)}…</dd>
        <dt>Pages · passages</dt><dd>{s.pageCount} · {s.passageCount}</dd>
      </dl>
      <div className="drawer-tools">
        <button className="btn sm" onClick={() => api.download(`/api/sources/${s.id}/original`, s.name)}><Download />Download original</button>
        <span className="muted small">Viewing the original is logged.</span>
      </div>
      {s.error && <div className={`notice ${s.status === "duplicate" ? "notice-warn" : "notice-bad"}`}>{s.error}{dupOf && <> <button className="link" onClick={() => ctx.openSource(dupOf.id)}>Open original</button></>}</div>}
      <div className="passages" ref={ref}>
        {passages.map((p) => (
          <PassageRow key={p.id} p={p} active={active === p.id} onSelect={() => setActive(active === p.id ? null : p.id)} />
        ))}
        {!passages.length && <p className="muted">No indexed text for this source.</p>}
      </div>
      </div>
    </aside>
  );
}

function PassageRow({ p, active, onSelect }) {
  const ctx = useCase();
  const usedIn = [
    ...ctx.assertions.filter((a) => a.support.includes(p.id) || a.conflicts.includes(p.id)).map((a) => ({ kind: "Assertion", id: a.id })),
    ...ctx.events.filter((e) => e.supports.some((x) => x.passageId === p.id)).map((e) => ({ kind: "Event", id: e.id })),
    ...ctx.issues.filter((i) => i.links.some((l) => l.passageId === p.id)).map((i) => ({ kind: "Issue", id: i.id })),
    ...ctx.disclosures.filter((d) => d.passageId === p.id).map((d) => ({ kind: "Disclosure", id: d.id })),
  ];
  return (
    <div className={`passage ${active ? "active" : ""}`} data-pid={p.id}>
      <button className="passage-main" onClick={onSelect} aria-expanded={active}>
        <span className="passage-anchor mono">p.{p.page} ¶{p.para}{p.timecode ? ` · ${p.timecode}` : ""}</span>
        <span className="passage-text">
          {p.speaker && <strong className="speaker">{p.speaker}: </strong>}
          {p.text}
        </span>
        {usedIn.length > 0 && <span className="used-in" title={usedIn.map((u) => u.kind).join(", ")}>{usedIn.length}</span>}
      </button>
      {active && <PassageActions p={p} />}
    </div>
  );
}

function PassageActions({ p }) {
  const ctx = useCase();
  const [mode, setMode] = useState(null);
  const { busy, error, run } = useAction();
  const [text, setText] = useState(p.text);
  const [attr, setAttr] = useState(p.speaker ?? ctx.bySource[p.sourceId]?.custodian ?? "");
  const [issueId, setIssueId] = useState(ctx.issues[0]?.id ?? "");
  const [relation, setRelation] = useState("supporting");
  const [eventId, setEventId] = useState(ctx.events[0]?.id ?? "");
  const [claimed, setClaimed] = useState("");
  const [concern, setConcern] = useState("potentially_exculpatory");
  const [note, setNote] = useState("");
  const [done, setDone] = useState(null);

  const submit = (fn, msg) => run(async () => {
    await fn();
    await ctx.reload();
    setDone(msg);
    setMode(null);
  });

  return (
    <div className="passage-actions">
      <div className="mono small muted">{p.id}</div>
      <div className="btn-row">
        <button className={`btn sm ${mode === "assert" ? "on" : ""}`} onClick={() => setMode("assert")}>New assertion</button>
        {ctx.issues.length > 0 && <button className={`btn sm ${mode === "issue" ? "on" : ""}`} onClick={() => setMode("issue")}>Link to {ctx.c.mode === "prosecution" ? "element" : "issue"}</button>}
        {ctx.events.length > 0 && <button className={`btn sm ${mode === "event" ? "on" : ""}`} onClick={() => setMode("event")}>Add to event</button>}
        {ctx.c.mode === "prosecution" && <button className={`btn sm ${mode === "dq" ? "on" : ""}`} onClick={() => setMode("dq")}>Flag for disclosure review</button>}
      </div>
      {done && <div className="ok-note">{done}</div>}
      <ErrorNote error={error} />
      {mode === "assert" && (
        <div className="mini-form">
          <label className="field">Proposition<textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} /></label>
          <label className="field">Attributed to<input value={attr} onChange={(e) => setAttr(e.target.value)} /></label>
          <button className="btn primary sm" disabled={busy} onClick={() => submit(() => api.post(`/api/cases/${ctx.c.id}/assertions`, { text, attributedTo: attr, support: [p.id] }), "Assertion added to the ledger as unreviewed.")}>Add to ledger</button>
        </div>
      )}
      {mode === "issue" && (
        <div className="mini-form">
          <label className="field">{ctx.c.mode === "prosecution" ? "Element / issue" : "Issue"}
            <select value={issueId} onChange={(e) => setIssueId(e.target.value)}>{ctx.issues.map((i) => <option key={i.id} value={i.id}>{i.label}</option>)}</select>
          </label>
          <label className="field">Relation
            <select value={relation} onChange={(e) => setRelation(e.target.value)}><option value="supporting">Supporting / relevant</option><option value="contrary">Contrary</option></select>
          </label>
          <button className="btn primary sm" disabled={busy} onClick={() => submit(() => api.patch(`/api/issues/${issueId}`, { addLink: { passageId: p.id, relation } }), "Linked.")}>Link passage</button>
        </div>
      )}
      {mode === "event" && (
        <div className="mini-form">
          <label className="field">Event<select value={eventId} onChange={(e) => setEventId(e.target.value)}>{ctx.events.map((e) => <option key={e.id} value={e.id}>{e.time || "--:--"} {e.title}</option>)}</select></label>
          <label className="field">Time as this source states it<input value={claimed} placeholder="e.g. about 9:30 p.m." onChange={(e) => setClaimed(e.target.value)} /></label>
          <button className="btn primary sm" disabled={busy} onClick={() => submit(() => api.patch(`/api/events/${eventId}`, { addSupport: { passageId: p.id, claimedTime: claimed } }), "Added as a source for the event.")}>Add source to event</button>
        </div>
      )}
      {mode === "dq" && (
        <div className="mini-form">
          <label className="field">Concern<select value={concern} onChange={(e) => setConcern(e.target.value)}><option value="potentially_exculpatory">Potentially exculpatory</option><option value="potential_impeachment">Potential impeachment</option><option value="other_review">Other review</option></select></label>
          <label className="field">Note for the reviewing attorney<textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></label>
          <button className="btn primary sm" disabled={busy} onClick={() => submit(() => api.post(`/api/cases/${ctx.c.id}/disclosures`, { passageId: p.id, concern, note }), "Queued for attorney review.")}>Queue for review</button>
        </div>
      )}
    </div>
  );
}
