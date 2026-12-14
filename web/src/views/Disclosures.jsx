import React, { useState } from "react";
import { api, getIdentity } from "../api.js";
import { HistoryButton } from "../History.jsx";
import { ShieldCheck } from "lucide-react";
import { Byline, Cite, ErrorNote, Notice, PageHead, Pill, Quote, Seg, StaleNote, fmtDate, label, useAction, useCase } from "../ui.jsx";

const DECIDER = /attorney|dda|prosecutor|supervis|counsel|partner|associate/i;

function Item({ d }) {
  const ctx = useCase();
  const [status, setStatus] = useState(null);
  const [rationale, setRationale] = useState("");
  const [prod, setProd] = useState("");
  const { busy, error, run } = useAction();
  const me = getIdentity();
  const canDecide = me.canDecideDisclosure ?? DECIDER.test(me.role);

  const save = (s, r = rationale, p = prod) => run(async () => {
    await api.patch(`/api/disclosures/${d.id}`, { status: s, rationale: r, productionId: p || null });
    setStatus(null);
    await ctx.reload();
  });

  return (
    <li className={`cx cx-${d.status}`}>
      <div className="cx-top">
        <Pill value={d.concern} />
        <Pill value={d.status} />
        <Byline className="ml-auto" item={d} collection="disclosures" />
      </div>
      {d.note && <p>{d.note}</p>}
      <StaleNote item={d} collection="disclosures" />
      <Cite id={d.passageId} />
      <Quote id={d.passageId} />
      {d.decidedBy && (
        <p className="cx-rationale"><strong>{label(d.status)}</strong> — {d.decidedBy} <span className="muted small">· {fmtDate(d.decidedAt)}{d.productionId ? ` · ${d.productionId}` : ""}</span><br />{d.rationale}</p>
      )}
      {status ? (
        <div className="mini-form">
          <textarea rows={2} autoFocus value={rationale} onChange={(e) => setRationale(e.target.value)} placeholder="Decision rationale (required)" />
          {status === "disclose" && <input value={prod} onChange={(e) => setProd(e.target.value)} placeholder="Production ID (e.g. PROD-002)" />}
          <div className="btn-row">
            <button className="btn sm primary" disabled={busy || (status !== "needs_supervisor" && !rationale.trim())} onClick={() => save(status)}>Record: {label(status)}</button>
            <button className="btn sm" onClick={() => setStatus(null)}>Cancel</button>
          </div>
        </div>
      ) : (
        <div className="btn-row">
          {canDecide ? (
            <>
              {d.status !== "disclose" && <button className="btn xs" onClick={() => setStatus("disclose")}>Disclose</button>}
              {d.status !== "do_not_disclose" && <button className="btn xs" onClick={() => setStatus("do_not_disclose")}>Do not disclose</button>}
            </>
          ) : (
            <span className="muted small">Decisions are recorded by an attorney. You are signed in as {me.role}.</span>
          )}
          {d.status !== "needs_supervisor" && <button className="btn xs" onClick={() => setStatus("needs_supervisor")}>Escalate to supervisor</button>}
          {d.status !== "pending_review" && <button className="btn xs ghost" disabled={busy} onClick={() => save("pending_review", "", "")}>Reopen</button>}
          <HistoryButton id={d.id} title="Disclosure decision history" />
        </div>
      )}
      <ErrorNote error={error} />
    </li>
  );
}

export default function Disclosures() {
  const ctx = useCase();
  const [f, setF] = useState("pending");
  const pending = (d) => d.status === "pending_review" || d.status === "needs_supervisor";
  const list = ctx.disclosures.filter((d) => f === "all" || (f === "pending" ? pending(d) : !pending(d)));
  return (
    <>
      <PageHead title="Disclosure review queue" sub="Material that may need Brady/Giglio review, queued for the responsible attorney. Nyaya never makes a disclosure determination. Every decision records who, when, why and the production it went into." />
      <Notice icon={ShieldCheck}>
        Anyone on the team can queue material (open a passage, then “Flag for disclosure review”). Only attorney roles can record a decision, and every decision needs a written rationale.
      </Notice>
      <div className="toolbar">
        <Seg value={f} onChange={setF} options={[["pending", "Pending", ctx.disclosures.filter(pending).length], ["decided", "Decided", ctx.disclosures.filter((d) => !pending(d)).length], ["all", "All", ctx.disclosures.length]]} />
      </div>
      <ul className="cx-list">{list.map((d) => <Item key={d.id} d={d} />)}</ul>
      {!list.length && <p className="muted">Nothing in this view.</p>}
    </>
  );
}
