import React, { useEffect, useState } from "react";
import { Search } from "lucide-react";
import { api } from "../api.js";
import { ErrorNote, PageHead, fmtDate, useCase } from "../ui.jsx";

function Detail({ d }) {
  if (!d || !Object.keys(d).length) return null;
  const { before, after, ...rest } = d;
  return (
    <div className="audit-detail">
      {Object.entries(rest).map(([k, v]) => <span key={k}><span className="muted">{k}:</span> {typeof v === "object" ? JSON.stringify(v) : String(v)}</span>)}
      {before && <span><span className="muted">before:</span> {JSON.stringify(before)}</span>}
      {after && <span><span className="muted">after:</span> {JSON.stringify(after)}</span>}
    </div>
  );
}

export default function Audit() {
  const ctx = useCase();
  const [rows, setRows] = useState(null);
  const [q, setQ] = useState("");
  const [err, setErr] = useState(null);
  useEffect(() => {
    api.get(`/api/cases/${ctx.c.id}/audit`).then(setRows).catch((e) => setErr(e.message));
  }, [ctx.c.id, ctx.assertions, ctx.contradictions, ctx.disclosures]);
  const shown = (rows || []).filter((r) => !q || JSON.stringify(r).toLowerCase().includes(q.toLowerCase()));
  return (
    <>
      <PageHead title="Audit log" sub="Append-only record of every ingestion, AI run, review decision, export and source view in this case, with the model used where applicable.">
        <div className="search-input"><Search aria-hidden /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter entries…" /></div>
      </PageHead>
      <ErrorNote error={err} />
      <div className="table-card"><table className="table audit">
        <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Target</th><th>Detail</th></tr></thead>
        <tbody>
          {shown.map((r) => (
            <tr key={r.id}>
              <td className="small nowrap">{fmtDate(r.at)}</td>
              <td className="small"><strong>{r.actor}</strong><div className="muted">{r.role}</div></td>
              <td><code>{r.action}</code></td>
              <td className="mono small">{r.target}</td>
              <td className="small"><Detail d={r.detail} /></td>
            </tr>
          ))}
        </tbody>
      </table></div>
      {rows && !shown.length && <p className="muted">No entries.</p>}
    </>
  );
}
