import React, { useState } from "react";
import { ArrowUp, CircleAlert } from "lucide-react";
import { api } from "../api.js";
import { AiBadge, Cite, ErrorNote, Notice, fmtDate, passageLabel, shortName, useCase } from "../ui.jsx";
import { useAction } from "../ui.jsx";

const SUGGEST = {
  prosecution: ["What did Linda Park say about seeing the suspect's face?", "When did Officer Reyes arrive on scene?", "What property was reported missing, and what was recovered?", "Is there any evidence placing Hale inside the residence?"],
  professional: ["When did Whitcomb learn of the HR complaint?", "What documentation of performance problems exists?", "What happened between the complaint and the termination?", "Was the HR investigation completed?"],
};

function Answer({ a }) {
  const ctx = useCase();
  const order = [];
  for (const s of a.sentences) for (const id of s.passageIds) if (!order.includes(id)) order.push(id);
  const num = (id) => order.indexOf(id) + 1;
  const excerptMode = a.sentences.every((s) => s.kind === "excerpt");

  return (
    <article>
      <div className="turn-q"><div>{a.question}</div></div>
      <div className="turn-a">
        <div className="turn-a-head">
          <span className="glyph">N</span>
          <span>{excerptMode ? "Most relevant passages in the record" : "Answer from the record"}</span>
          <span>·</span>
          <span>{a.askedBy}, {fmtDate(a.at)}</span>
          <span className="ml-auto"><AiBadge mode={a.mode} model={a.model} /></span>
        </div>
        {a.abstained && <Notice tone="warn" icon={CircleAlert}>Nyaya could not answer this from the record.</Notice>}
        {excerptMode ? (
          <div className="excerpts">
            {a.sentences.map((s, i) => (
              <div key={i} className="excerpt">
                {s.passageIds.map((id) => <Cite key={id} id={id} />)}
                <p>{s.text}</p>
              </div>
            ))}
          </div>
        ) : (
          <>
            <p className="answer-body">
              {a.sentences.map((s, i) => (
                <React.Fragment key={i}>
                  <span className={`sent ${s.kind}`} title={s.kind === "unsupported" ? "No valid source citation. Do not rely on this sentence." : undefined}>{s.text}</span>
                  {s.kind === "inference" && <span className="kind inference">inference</span>}
                  {s.kind === "unsupported" && <span className="kind unsupported">unsupported</span>}
                  {s.passageIds.map((id) => (
                    <button key={id} className="cite-n" onClick={() => ctx.openPassage(id)} title={ctx.byPassage[id]?.text}>{num(id)}</button>
                  ))}
                  {s.droppedIds?.length > 0 && <span className="kind unsupported" title="Citations that did not match any passage were removed">{s.droppedIds.length} bad cite removed</span>}
                  {" "}
                </React.Fragment>
              ))}
            </p>
            {order.length > 0 && (
              <div className="sources-list">
                {order.map((id) => {
                  const p = ctx.byPassage[id];
                  const s = p && ctx.bySource[p.sourceId];
                  return (
                    <button key={id} className="source-ref" onClick={() => ctx.openPassage(id)} title={p?.text}>
                      <span className="n">{num(id)}</span>
                      <div><strong>{shortName(s) || id}</strong><span>{p ? passageLabel(p, s).split(" · ").slice(1).join(" · ") : "unresolved"}</span></div>
                    </button>
                  );
                })}
              </div>
            )}
          </>
        )}
        {a.gaps?.length > 0 && (
          <div className="gaps">
            <div className="eyebrow">Gaps and limits</div>
            <ul>{a.gaps.map((g, i) => <li key={i}>{g}</li>)}</ul>
          </div>
        )}
      </div>
    </article>
  );
}

export default function Ask() {
  const ctx = useCase();
  const [q, setQ] = useState("");
  const [history, setHistory] = useState(() => ctx.qa.slice().reverse());
  const { busy, error, run } = useAction();
  const ai = ctx.status?.ai;

  const ask = (question) => run(async () => {
    const rec = await api.post(`/api/cases/${ctx.c.id}/ask`, { question });
    setHistory((h) => [rec, ...h]);
    setQ("");
  });

  return (
    <div className="ask-wrap">
      <div className="ask-hero">
        <h1>Ask about {ctx.c.title}</h1>
        <p>Answers come only from this case's {ctx.sources.filter((s) => s.status === "processed").length} indexed sources. Every citation is checked against the record before you see it.</p>
      </div>
      <div className="composer">
        <textarea rows={2} value={q} placeholder="Ask a question about the record…" onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && q.trim()) { e.preventDefault(); ask(q.trim()); } }} />
        <div className="composer-foot">
          <span className="muted small">{ai?.mode === "claude" ? `Claude · ${ai.model}` : "Offline: returns matching passages verbatim"}</span>
          <span className="ml-auto faint tiny">Enter to send · Shift+Enter for a new line</span>
          <button className="btn primary send" disabled={busy || !q.trim()} onClick={() => ask(q.trim())} aria-label="Ask"><ArrowUp /></button>
        </div>
      </div>
      <div className="suggest">
        {(SUGGEST[ctx.c.mode] || []).map((s) => <button key={s} disabled={busy} onClick={() => ask(s)}>{s}</button>)}
      </div>
      <div className="legend-row">
        <span><i style={{ background: "var(--surface-3)" }} />Fact, cited</span>
        <span><i style={{ background: "var(--amber-bg)" }} />Inference</span>
        <span><i style={{ background: "var(--bad-bg)" }} />Unsupported, do not rely on</span>
      </div>
      <ErrorNote error={error} />
      {busy && <p className="muted" style={{ marginTop: 32, textAlign: "center" }}>Reading the record…</p>}
      <div className="thread">{history.map((a) => <Answer key={a.id} a={a} />)}</div>
    </div>
  );
}
