import React, { useState } from "react";
import { api } from "../api.js";
import { HistoryButton } from "../History.jsx";
import { ChevronRight, ScanSearch } from "lucide-react";
import { Byline, Cite, ErrorNote, PageHead, Pill, Quote, RemoveControl, RemovedButton, Seg, StaleNote, Working, costNote, fmtDate, label, useAction, useCase, useTracked } from "../ui.jsx";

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
        {x.minor && <Pill>Minor</Pill>}
        <Pill value={x.disposition} />
        <Byline className="ml-auto" item={x} collection="contradictions" />
      </div>
      <p className="cx-desc">{x.description}</p>
      <StaleNote item={x} collection="contradictions" />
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
          <HistoryButton id={x.id} title="Contradiction history" />
          <span className="ml-auto"><RemoveControl collection="contradictions" item={x} /></span>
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
  const tracked = useTracked("scan");
  const [showMinor, setShowMinor] = useState(false);
  const inView = ctx.contradictions.filter((x) => f === "all" || (f === "open" ? x.disposition === "open" : x.disposition !== "open"));
  // Minor differences that nobody has reviewed yet sit in their own collapsed
  // list; once reviewed they appear with the rest.
  const isMinorOpen = (x) => x.minor && x.disposition === "open";
  const list = inView.filter((x) => !isMinorOpen(x));
  const minorList = inView.filter(isMinorOpen);
  const scan = (full = false) => run(async () => {
    const r = await tracked.post(`/api/cases/${ctx.c.id}/contradictions/scan`, { full });
    if (r.upToDate) setMsg(r.note);
    else setMsg(`Scan complete (${r.mode === "claude" ? `Claude · ${r.model}` : "offline"}, ${r.scope === "incremental" ? `checked ${r.sourcesChecked} new or changed source${r.sourcesChecked === 1 ? "" : "s"} against the rest` : `compared all ${r.sourcesChecked} sources`}): ${r.found} candidate(s), ${r.added} new.${r.alreadyReviewed ? ` ${r.alreadyReviewed} already reviewed or removed earlier (the same statements), not added again.` : ""}${r.minor ? ` ${r.minor} of them ${r.minor === 1 ? "is a minor difference" : "are minor differences"} (a minute between clocks, extra detail in one account), listed separately below.` : ""}${r.note ? ` ${r.note}` : ""}${costNote(r.cost)}`);
    await ctx.reload();
  });
  return (
    <>
      <PageHead title="Contradictions" sub="Candidate discrepancies between sources, classified carefully: a different vantage point or an unsynchronised clock is not the same as a direct conflict. A reviewer records the disposition.">
        <button className="btn primary" disabled={busy} onClick={() => scan(false)} title="Checks only sources added or changed since the last scan"><ScanSearch />{busy ? "Scanning…" : "Scan for discrepancies"}</button>
        {ctx.c.cxScan && <button className="btn ghost" disabled={busy} onClick={() => scan(true)} title="Compare every source again, not just new ones">Full rescan</button>}
      </PageHead>
      <div className="toolbar">
        <Seg value={f} onChange={setF} options={[["open", "Open", ctx.contradictions.filter((x) => x.disposition === "open" && !x.minor).length], ["reviewed", "Reviewed", ctx.contradictions.filter((x) => x.disposition !== "open").length], ["all", "All", ctx.contradictions.length]]} />
        <span className="ml-auto"><RemovedButton collection="contradictions" /></span>
      </div>
      <Working tracked={tracked} idleLabel="Comparing sources" />
      {msg && <div className="ok-note">{msg}</div>}
      <ErrorNote error={error} />
      <ul className="cx-list">{list.map((x) => <Card key={x.id} x={x} />)}</ul>
      {!list.length && <p className="muted">Nothing in this view.</p>}
      {minorList.length > 0 && (
        <div className="cx-minor">
          <button className="cites-toggle" aria-expanded={showMinor} onClick={() => setShowMinor((v) => !v)} title="A minute between clocks, extra detail in one account, wording. Nyaya thinks these probably do not matter; check whether they do.">
            <ChevronRight className={showMinor ? "open" : ""} />Minor differences <span className="faint">({minorList.length})</span>
          </button>
          {showMinor && <p className="small muted">A minute between clocks, extra detail in one account, wording. Nyaya thinks these probably do not matter; review any that do.</p>}
          {showMinor && <ul className="cx-list">{minorList.map((x) => <Card key={x.id} x={x} />)}</ul>}
        </div>
      )}
    </>
  );
}
