import React, { useState } from "react";
import { api } from "../api.js";
import { ScanSearch } from "lucide-react";
import { Cite, ErrorNote, PageHead, Pill, Quote, Seg, fmtDate, label, useAction, useCase } from "../ui.jsx";

const DISPOSITIONS = ["material", "needs_investigation", "not_material", "not_a_conflict"];

function Card({ x }) {
  const ctx = useCase();
  const [disp, setDisp] = useState(null);
  const [why, setWhy] = useState("");
  const { busy, error, run } = useAction();
  const save = (disposition, rationale) => run(async () => {
    await api.patch(`/api/contradictions/${x.id}`, { disposition, rationale });
    setDisp(null);
    setWhy("");
    await ctx.reload();
  });
  return (
    <li className={`cx cx-${x.disposition}`}>
      <div className="cx-top">
        <Pill tone="amber">{label(x.category)}</Pill>
        <Pill value={x.disposition} />
        <span className="muted small ml-auto" title={x.model || ""}>{label(x.method)}</span>
      </div>
      <p className="cx-desc">{x.description}</p>
      <div className="cx-pair">
        <div><Cite id={x.a} /><Quote id={x.a} /></div>
        <div className="cx-vs" aria-hidden>vs</div>
        <div><Cite id={x.b} /><Quote id={x.b} /></div>
      </div>
      {x.disposition !== "open" && x.rationale && (
        <p className="cx-rationale"><strong>{x.reviewer}</strong> <span className="muted small">· {fmtDate(x.reviewedAt)}</span><br />{x.rationale}</p>
      )}
      {disp ? (
        <div className="mini-form">
          <input autoFocus value={why} onChange={(e) => setWhy(e.target.value)} placeholder={`Rationale for "${label(disp)}" (required)`} />
          <div className="btn-row"><button className="btn sm primary" disabled={busy || !why.trim()} onClick={() => save(disp, why)}>Record disposition</button><button className="btn sm" onClick={() => setDisp(null)}>Cancel</button></div>
        </div>
      ) : (
        <div className="btn-row">
          {DISPOSITIONS.filter((d) => d !== x.disposition).map((d) => <button key={d} className="btn xs" onClick={() => setDisp(d)}>{label(d)}</button>)}
          {x.disposition !== "open" && <button className="btn xs ghost" disabled={busy} onClick={() => save("open", "")}>Reopen</button>}
        </div>
      )}
      <ErrorNote error={error} />
    </li>
  );
}

export default function Contradictions() {
  const ctx = useCase();
  const [f, setF] = useState("open");
  const [msg, setMsg] = useState(null);
  const { busy, error, run } = useAction();
  const list = ctx.contradictions.filter((x) => f === "all" || (f === "open" ? x.disposition === "open" : x.disposition !== "open"));
  const scan = () => run(async () => {
    const r = await api.post(`/api/cases/${ctx.c.id}/contradictions/scan`);
    setMsg(`Scan complete (${r.mode === "claude" ? `Claude · ${r.model}` : "offline"}): ${r.found} candidate(s), ${r.added} new.${r.note ? ` ${r.note}` : ""}`);
    await ctx.reload();
  });
  return (
    <>
      <PageHead title="Contradictions" sub="Candidate discrepancies between sources, classified carefully: a different vantage point or an unsynchronised clock is not the same as a direct conflict. A reviewer records the disposition.">
        <button className="btn primary" disabled={busy} onClick={scan}><ScanSearch />{busy ? "Scanning…" : "Scan for discrepancies"}</button>
      </PageHead>
      <div className="toolbar">
        <Seg value={f} onChange={setF} options={[["open", "Open", ctx.contradictions.filter((x) => x.disposition === "open").length], ["reviewed", "Reviewed", ctx.contradictions.filter((x) => x.disposition !== "open").length], ["all", "All", ctx.contradictions.length]]} />
      </div>
      {msg && <div className="ok-note">{msg}</div>}
      <ErrorNote error={error} />
      <ul className="cx-list">{list.map((x) => <Card key={x.id} x={x} />)}</ul>
      {!list.length && <p className="muted">Nothing in this view.</p>}
    </>
  );
}
