// Possible charges: an attorney asks, Nyaya checks the record against the
// state's must-prove checklists, and the attorney decides. Nothing joins the
// case until the attorney adds a charge's elements to the matrix.
import React, { useEffect, useState } from "react";
import { ChevronRight, CircleAlert, Gavel, Plus } from "lucide-react";
import { api, getIdentity } from "../api.js";
import { AiBadge, Cite, ErrorNote, Notice, Working, fmtDate, fmtUsd, useAction, useCase, useTracked } from "../ui.jsx";

const STATUS = {
  supported: ["Supported", "t-ok"],
  disputed: ["Disputed", "t-warn"],
  contradicted: ["Contradicted", "t-bad"],
  missing: ["Missing", "t-bad"],
  unassessed: ["Not assessed", "faint"],
};

function Status({ s }) {
  const [label, cls] = STATUS[s] ?? [s, ""];
  return <span className={`el-status ${cls}`}>{label}</span>;
}

function Cites({ ids }) {
  if (!ids?.length) return null;
  return <span className="cites">{ids.map((id) => <Cite key={id} id={id} compact />)}</span>;
}

function ItemList({ title, items }) {
  if (!items?.length) return null;
  return (
    <div className="charge-sub">
      <div className="eyebrow">{title}</div>
      <ul>{items.map((x, i) => <li key={i}>{x.text} <Cites ids={x.passageIds} /></li>)}</ul>
    </div>
  );
}

function Charge({ a, ch, n, onAdopted }) {
  const ctx = useCase();
  const [open, setOpen] = useState(n === 1);
  const { busy, error, run } = useAction();
  const adopted = a.adopted?.find((x) => x.offenseId === ch.offenseId);
  return (
    <div className="charge">
      <button className="charge-head" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <ChevronRight className={open ? "open" : ""} />
        <span className="charge-n">{n}</span>
        <span className="charge-name"><strong>{ch.name}</strong> <span className="muted">{ch.cite}{ch.jury ? ` · ${ch.jury}` : ""}</span></span>
        <span className="ml-auto small">{ch.support.supported} of {ch.support.total} elements supported</span>
      </button>
      {open && (
        <div className="charge-body">
          {ch.rankingReason && <p className="small">{ch.rankingReason}</p>}
          <table className="el-table">
            <thead><tr><th>Must prove</th><th>Record</th><th>Passages</th></tr></thead>
            <tbody>
              {ch.elements.map((el, i) => (
                <tr key={el.id}>
                  <td><span className="faint">{i + 1}.</span> {el.text}</td>
                  <td><Status s={el.status} />{el.note && <div className="faint tiny">{el.note}</div>}</td>
                  <td><Cites ids={el.passageIds} /></td>
                </tr>
              ))}
            </tbody>
          </table>
          {ch.enhancements?.length > 0 && (
            <div className="charge-sub">
              <div className="eyebrow">Possible enhancements</div>
              <ul>{ch.enhancements.map((e) => <li key={e.id}><strong>{e.name}</strong> <span className="muted">{e.cite}</span> <Status s={e.status} /> {e.note} <Cites ids={e.passageIds} /></li>)}</ul>
            </div>
          )}
          <ItemList title="Strengths" items={ch.strengths} />
          <ItemList title="Weaknesses" items={ch.weaknesses} />
          <ItemList title={a.mode === "offline" ? "Defenses to consider (from the checklist)" : "Defenses the record raises"} items={ch.defenses} />
          {ch.lesserIncluded?.length > 0 && <p className="small muted">Lesser included: {ch.lesserIncluded.map((l) => `${l.name} (${l.cite})`).join(", ")}</p>}
          <ErrorNote error={error} />
          <div className="charge-actions">
            {adopted
              ? <span className="small muted">Added to the matrix by {adopted.by}, {fmtDate(adopted.at)}.</span>
              : <button className="btn" disabled={busy} onClick={() => run(async () => { await api.post(`/api/charge-analyses/${a.id}/adopt`, { offenseId: ch.offenseId }); await ctx.reload(); onAdopted(); })}><Plus />Add its elements to the matrix</button>}
          </div>
        </div>
      )}
    </div>
  );
}

export default function PossibleCharges() {
  const ctx = useCase();
  const me = getIdentity();
  const tracked = useTracked("charges");
  const { busy, error, run } = useAction();
  const [list, setList] = useState(null);
  const load = () => api.get(`/api/cases/${ctx.c.id}/possible-charges`).then(setList).catch(() => setList([]));
  useEffect(() => { load(); }, [ctx.c.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const a = list?.[0];
  const ask = () => run(async () => { await tracked.post(`/api/cases/${ctx.c.id}/possible-charges`); await load(); });

  return (
    <section className="panel charges-panel">
      <div className="panel-head">
        <h2 className="charges-title"><Gavel aria-hidden />Possible charges</h2>
        {me.lawyer
          ? <button className="btn primary ml-auto" disabled={busy} onClick={ask}>{a ? "Check again" : "Ask for possible charges"}</button>
          : <span className="ml-auto small muted">Attorneys only</span>}
      </div>
      <p className="small muted">Possible charges for attorney review. The charging decision is yours. Nyaya checks the record against each offense's must-prove list and shows what supports or cuts against every element. Every request is recorded in the audit log.</p>
      {busy && <Working tracked={tracked} idleLabel="Checking the record against each offense" />}
      <ErrorNote error={error} />
      {a && (
        <>
          <div className="charges-meta small muted">
            <span>Requested by {a.requestedBy}, {fmtDate(a.at)}</span>
            <AiBadge mode={a.mode} model={a.model} />
            {a.cost != null && <span>{fmtUsd(a.cost)}</span>}
            {a.lawCurrent && <span>Law: {a.lawCurrent}</span>}
          </div>
          {a.reviewed && <Notice tone="warn" icon={CircleAlert}>Checklists: {a.reviewed}. Confirm every element against the official code and jury instructions.</Notice>}
          {a.charges.length === 0 && <p className="muted">No offense in the checklists fits the facts in the record.</p>}
          {a.charges.map((ch, i) => <Charge key={ch.offenseId} a={a} ch={ch} n={i + 1} onAdopted={load} />)}
          {a.gaps?.length > 0 && (
            <div className="gaps">
              <div className="eyebrow">What the record would still need</div>
              <ul>{a.gaps.map((g, i) => <li key={i}>{g}</li>)}</ul>
            </div>
          )}
          {a.citationsRemoved?.length > 0 && <p className="faint tiny">{a.citationsRemoved.length} unverified citation{a.citationsRemoved.length === 1 ? " was" : "s were"} removed.</p>}
        </>
      )}
    </section>
  );
}
