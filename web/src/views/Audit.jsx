import React, { useEffect, useMemo, useState } from "react";
import { Search, ShieldCheck, ShieldX } from "lucide-react";
import { api } from "../api.js";
import { ErrorNote, Notice, PageHead, fmtDate, useAction, useCase } from "../ui.jsx";
import { Changes, HistoryModal, actionKind, actionName } from "../History.jsx";

const HAS_HISTORY = /^(CASE|EV|ISS|CX|DQ|AS|RT)-/;

function Integrity({ caseId }) {
  const { busy, error, run } = useAction();
  const [r, setR] = useState(null);
  const check = () => run(async () => setR(await api.get(`/api/audit/verify?caseId=${encodeURIComponent(caseId)}`)));
  return (
    <>
      {r?.ok && (
        <Notice tone="ok" icon={ShieldCheck}>
          <strong>Log intact.</strong> All {r.entries} entries across every case match their fingerprints and follow one another without gaps. Fingerprint of the latest entry: <code title={r.head}>{r.head.slice(0, 16)}…</code>
          <div className="small muted">To prove later that nothing was changed, record this fingerprint outside Nyaya (for example in the case file). Anyone with access to the server could rewrite the whole log and its fingerprints; a fingerprint kept elsewhere detects that.</div>
        </Notice>
      )}
      {r && !r.ok && (
        <Notice tone="bad" icon={ShieldX}>
          <strong>The audit log has been altered outside Nyaya.</strong> {r.problem}
          {r.at && <div className="small">At entry {r.at.index} of {r.entries} ({r.at.action}, recorded {fmtDate(r.at.at)}, case {r.at.caseId}).</div>}
          <div className="small">Entries before that point are intact. Report this to your system administrator and keep a copy of the data folder.</div>
        </Notice>
      )}
      <ErrorNote error={error} />
      <button className="btn sm" disabled={busy} onClick={check}><ShieldCheck />{busy ? "Checking…" : "Check integrity"}</button>
    </>
  );
}

export default function Audit() {
  const ctx = useCase();
  const [rows, setRows] = useState(null);
  const [q, setQ] = useState("");
  const [who, setWho] = useState("");
  const [kind, setKind] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [changesOnly, setChangesOnly] = useState(false);
  const [hist, setHist] = useState(null);
  const [err, setErr] = useState(null);
  useEffect(() => {
    api.get(`/api/cases/${ctx.c.id}/audit`).then(setRows).catch((e) => setErr(e.message));
  }, [ctx]);
  const people = useMemo(() => [...new Set((rows ?? []).map((r) => r.actor))].sort(), [rows]);
  const kinds = useMemo(() => [...new Set((rows ?? []).map((r) => actionKind(r.action)))].sort(), [rows]);
  const shown = (rows || []).filter((r) =>
    (!who || r.actor === who) &&
    (!kind || actionKind(r.action) === kind) &&
    (!from || r.at.slice(0, 10) >= from) &&
    (!to || r.at.slice(0, 10) <= to) &&
    (!changesOnly || r.detail?.before) &&
    (!q || `${actionName(r.action)} ${JSON.stringify(r)}`.toLowerCase().includes(q.toLowerCase())));
  return (
    <>
      <PageHead title="Audit log" sub="Every ingestion, AI run, review decision, edit, restore, export and source view in this case, with who did it, when, and what it replaced. Entries are fingerprinted in a chain, so any later change to the log is detectable." />
      <div className="audit-integrity"><Integrity caseId={ctx.c.id} /></div>
      <ErrorNote error={err} />
      <div className="toolbar audit-filters">
        <div className="search-input"><Search aria-hidden /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search entries…" /></div>
        <select value={who} onChange={(e) => setWho(e.target.value)} aria-label="Person"><option value="">Everyone</option>{people.map((p) => <option key={p}>{p}</option>)}</select>
        <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Kind of entry"><option value="">All kinds</option>{kinds.map((k) => <option key={k}>{k}</option>)}</select>
        <label className="row small">From<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="row small">To<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <label className="row small"><input type="checkbox" checked={changesOnly} onChange={(e) => setChangesOnly(e.target.checked)} />Changes only</label>
        <span className="muted small ml-auto">{shown.length} of {rows?.length ?? 0}</span>
      </div>
      <div className="table-card"><table className="table audit">
        <thead><tr><th>When</th><th>Who</th><th>What</th><th>Details</th></tr></thead>
        <tbody>
          {shown.map((r) => (
            <tr key={r.id}>
              <td className="small nowrap">{fmtDate(r.at)}</td>
              <td className="small"><strong>{r.actor}</strong><div className="muted">{r.role}</div></td>
              <td className="small">
                <strong>{actionName(r.action)}</strong>
                <div>{HAS_HISTORY.test(r.target)
                  ? <button className="link small mono" title="Show this item's history" onClick={() => setHist(r.target)}>{r.target}</button>
                  : <span className="mono muted">{r.target}</span>}</div>
              </td>
              <td className="small"><Changes d={r.detail} /></td>
            </tr>
          ))}
        </tbody>
      </table></div>
      {rows && !shown.length && <p className="muted">No entries match.</p>}
      {hist && <HistoryModal id={hist} onClose={() => setHist(null)} />}
    </>
  );
}
