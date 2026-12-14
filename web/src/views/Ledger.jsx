import React, { useState } from "react";
import { api } from "../api.js";
import { HistoryButton } from "../History.jsx";
import { Download } from "lucide-react";
import { Byline, Cite, ErrorNote, PageHead, Pill, RemoveControl, RemovedButton, Seg, StaleNote, fmtDate, label, useAction, useCase } from "../ui.jsx";

const FILTERS = ["all", "unreviewed", "flagged", "accepted", "edited", "rejected"];

function Row({ a }) {
  const ctx = useCase();
  const [mode, setMode] = useState(null);
  const [text, setText] = useState(a.text);
  const [note, setNote] = useState("");
  const [showHist, setShowHist] = useState(false);
  const { busy, error, run } = useAction();

  const act = (action, extra = {}) => run(async () => {
    await api.patch(`/api/assertions/${a.id}`, { action, note, ...extra });
    setMode(null);
    setNote("");
    await ctx.reload();
  });

  return (
    <li className={`ledger-row st-${a.status}`}>
      <div className="ledger-main">
        <div className="ledger-top">
          <Pill value={a.status} />
          <Pill tone={a.kind === "inference" ? "amber" : "info"}>{label(a.kind)}</Pill>
          <span className="muted small">{a.attributedTo}</span>
          {["ai", "heuristic"].includes(a.method) && <span className="muted small ml-auto">confidence {Math.round(a.confidence * 100)}%</span>}
        </div>
        <p className="ledger-text">{a.text}</p>
        <Byline item={a} collection="assertions" />
        <StaleNote item={a} collection="assertions" />
        <div className="cites">
          {a.support.map((id) => <Cite key={id} id={id} />)}
        </div>
        {a.conflicts.length > 0 && (
          <div className="cites conflict"><span className="small t-bad">Conflicts with</span>{a.conflicts.map((id) => <Cite key={id} id={id} />)}</div>
        )}
        {a.history.length > 0 && (
          <button className="link small" onClick={() => setShowHist(!showHist)}>{showHist ? "Hide" : "Show"} review history ({a.history.length})</button>
        )}
        {showHist && (
          <ul className="history">
            {a.history.map((h, i) => (
              <li key={i}><Pill value={h.action} /> {h.by} <span className="muted">({h.role}) · {fmtDate(h.at)}</span>{h.note && <div>“{h.note}”</div>}{h.before && <div className="muted small">Before: {h.before}</div>}</li>
            ))}
          </ul>
        )}
        {mode === "edit" && (
          <div className="mini-form">
            <textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} />
            <input value={note} placeholder="Reason for edit (optional)" onChange={(e) => setNote(e.target.value)} />
            <div className="btn-row"><button className="btn primary sm" disabled={busy} onClick={() => act("edit", { text })}>Save edit</button><button className="btn sm" onClick={() => setMode(null)}>Cancel</button></div>
          </div>
        )}
        {(mode === "reject" || mode === "flag") && (
          <div className="mini-form">
            <input autoFocus value={note} placeholder={mode === "reject" ? "Why is this rejected? (required)" : "What needs checking? (required)"} onChange={(e) => setNote(e.target.value)} />
            <div className="btn-row"><button className="btn primary sm" disabled={busy || !note.trim()} onClick={() => act(mode)}>{mode === "reject" ? "Reject" : "Flag"}</button><button className="btn sm" onClick={() => setMode(null)}>Cancel</button></div>
          </div>
        )}
        <ErrorNote error={error} />
      </div>
      {!mode && (
        <div className="ledger-actions">
          {a.status !== "accepted" && <button className="btn sm ok-btn" disabled={busy} onClick={() => act("accept")}>Accept</button>}
          <button className="btn sm" onClick={() => setMode("edit")}>Edit</button>
          {a.status !== "flagged" && <button className="btn sm" onClick={() => setMode("flag")}>Flag</button>}
          {a.status !== "rejected" && <button className="btn sm danger" onClick={() => setMode("reject")}>Reject</button>}
          {a.status !== "unreviewed" && <button className="btn sm ghost" disabled={busy} onClick={() => act("reopen")}>Reopen</button>}
          <HistoryButton id={a.id} className="btn sm ghost" title="Assertion history" />
          <RemoveControl collection="assertions" item={a} small={false} />
        </div>
      )}
    </li>
  );
}

export default function Ledger() {
  const ctx = useCase();
  const [f, setF] = useState("all");
  const counts = ctx.assertions.reduce((m, a) => ({ ...m, [a.status]: (m[a.status] || 0) + 1 }), {});
  const order = { flagged: 0, unreviewed: 1, edited: 2, accepted: 3, rejected: 4 };
  const list = ctx.assertions.filter((a) => f === "all" || a.status === f).sort((a, b) => order[a.status] - order[b.status]);
  return (
    <>
      <PageHead title="Assertion ledger" sub="Every factual proposition in the case, with its source, its conflicts and who reviewed it. Only accepted or edited assertions go into exported work product.">
        <button className="btn" onClick={() => api.download(`/api/cases/${ctx.c.id}/export/ledger.csv`, `${ctx.c.caseNumber || ctx.c.id}-ledger.csv`)}><Download />Export CSV</button>
      </PageHead>
      <div className="toolbar">
        <Seg value={f} onChange={setF} options={FILTERS.map((x) => [x, x === "all" ? "All" : label(x), x === "all" ? ctx.assertions.length : counts[x] || 0])} />
        <span className="ml-auto"><RemovedButton collection="assertions" /></span>
      </div>
      <p className="muted small">To add an assertion, open any source passage (Evidence → a source) and choose “New assertion”, or run “Extract facts” on a source.</p>
      <ul className="ledger">{list.map((a) => <Row key={a.id} a={a} />)}</ul>
      {!list.length && <p className="muted">No assertions in this view.</p>}
    </>
  );
}
