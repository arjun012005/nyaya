import React, { useEffect, useState } from "react";
import { CalendarClock, CircleAlert, Download, FileQuestion, FileText, Flag, GitCompareArrows, History, Landmark, Scale, ShieldAlert } from "lucide-react";
import { api } from "../api.js";
import { Avatar, Cite, PageHead, fmtDate, fmtUsd, label, useCase } from "../ui.jsx";

function Stat({ n, label: l, tone, href }) {
  return (
    <a className={`stat ${tone && n ? `stat-${tone}` : ""}`} href={href}>
      <span className="stat-n">{n}</span>
      <span className="stat-l">{l}</span>
    </a>
  );
}

function Attn({ icon: I, tone, title, sub, children }) {
  return (
    <li>
      <span className={`attn-ic ${tone}`}><I aria-hidden /></span>
      <div>
        <div className="attn-title">{title}</div>
        {sub && <div className="attn-sub">{sub}</div>}
        {children}
      </div>
    </li>
  );
}

export default function Overview() {
  const ctx = useCase();
  const { c } = ctx;
  const base = `#/case/${c.id}`;
  const notProcessed = ctx.sources.filter((s) => !["processed", "duplicate", "retracted"].includes(s.status));
  const staleItems = [
    ...ctx.assertions.filter((a) => a.staleReasons).map((a) => ({ id: a.id, title: a.text, tab: "assertions", why: a.staleReasons })),
    ...ctx.events.filter((e) => e.staleReasons).map((e) => ({ id: e.id, title: e.title, tab: "timeline", why: e.staleReasons })),
    ...ctx.contradictions.filter((x) => x.staleReasons).map((x) => ({ id: x.id, title: x.description, tab: "contradictions", why: x.staleReasons })),
    ...ctx.disclosures.filter((d) => d.staleReasons).map((d) => ({ id: d.id, title: `Disclosure item: ${label(d.concern)}`, tab: "disclosures", why: d.staleReasons })),
  ];
  const [usage, setUsage] = useState(null);
  useEffect(() => { api.get(`/api/cases/${c.id}/ledger`).then(setUsage).catch(() => setUsage(null)); }, [c.id]);
  const pendingA = ctx.assertions.filter((a) => a.status === "unreviewed");
  const flagged = ctx.assertions.filter((a) => a.status === "flagged");
  const openCx = ctx.contradictions.filter((x) => x.disposition === "open");
  const disputed = ctx.events.filter((e) => e.state === "disputed");
  const pendingDq = ctx.disclosures.filter((d) => d.status === "pending_review" || d.status === "needs_supervisor");
  const missing = (c.expected || []).filter((x) => x.status === "missing");
  const days = (d) => Math.ceil((new Date(d) - new Date()) / 86400000);
  const nothing = !staleItems.length && !notProcessed.length && !missing.length && !disputed.length && !flagged.length && !pendingDq.length && !openCx.length;

  return (
    <>
      <PageHead eyebrow={c.mode === "prosecution" ? "Nyaya Prosecution" : "Nyaya Professional"} title={c.title}>
        <button className="btn" onClick={() => api.openHtml(`/api/cases/${c.id}/export/report`)}><FileText />Case report</button>
        <button className="btn" onClick={() => api.download(`/api/cases/${c.id}/export/ledger.csv`, `${c.caseNumber || c.id}-ledger.csv`)}><Download />Ledger</button>
        <button className="btn" onClick={() => api.download(`/api/cases/${c.id}/export/manifest.csv`, `${c.caseNumber || c.id}-manifest.csv`)}><Download />Manifest</button>
      </PageHead>
      <div className="ov-meta" style={{ marginTop: -16, marginBottom: 28 }}>
        <span className="mono">{c.caseNumber}</span>
        {c.jurisdiction && <span><Landmark aria-hidden />{c.jurisdiction}</span>}
        {c.matterType && <span><Scale aria-hidden />{c.matterType}</span>}
        <span>{c.status}</span>
      </div>

      <div className="stats">
        <Stat n={ctx.sources.length} label="Sources received" href={`${base}/evidence`} />
        <Stat n={notProcessed.length} label="Not processed" tone="bad" href={`${base}/evidence`} />
        <Stat n={missing.length} label="Expected, not received" tone="warn" href={`${base}/evidence`} />
        <Stat n={pendingA.length + flagged.length} label="Assertions to review" tone="warn" href={`${base}/assertions`} />
        <Stat n={openCx.length} label="Open contradictions" tone="warn" href={`${base}/contradictions`} />
        {c.mode === "prosecution" && <Stat n={pendingDq.length} label="Disclosure items" tone="warn" href={`${base}/disclosures`} />}
      </div>

      <div className="grid-2">
        <section className="panel">
          <div className="panel-head"><h2>Needs attention</h2></div>
          <ul className="attn">
            {notProcessed.map((s) => (
              <Attn key={s.id} icon={CircleAlert} tone="bad" title={<button className="link plain" onClick={() => ctx.openSource(s.id)}>{s.name}</button>} sub={`${label(s.status)} · ${s.error ?? ""}`} />
            ))}
            {staleItems.slice(0, 6).map((x) => <Attn key={x.id} icon={History} tone="warn" title={<a href={`${base}/${x.tab}`}>Out of date: {x.title.length > 90 ? x.title.slice(0, 88) + "…" : x.title}</a>} sub={x.why.map((r) => r.text).join(" ")} />)}
            {staleItems.length > 6 && <li className="muted small">{staleItems.length - 6} more out-of-date items.</li>}
            {missing.map((x) => <Attn key={x.label} icon={FileQuestion} tone="warn" title={`Not yet received: ${x.label}`} sub={x.note} />)}
            {disputed.map((e) => <Attn key={e.id} icon={CalendarClock} tone="bad" title={<a href={`${base}/timeline`}>Disputed: {e.title}</a>} sub={e.note} />)}
            {openCx.slice(0, 4).map((x) => <Attn key={x.id} icon={GitCompareArrows} tone="warn" title={<a href={`${base}/contradictions`}>{label(x.category)}</a>} sub={x.description} />)}
            {flagged.map((a) => <Attn key={a.id} icon={Flag} tone="warn" title={a.text} sub={a.history.at(-1)?.note} />)}
            {pendingDq.map((d) => (
              <Attn key={d.id} icon={ShieldAlert} tone="info" title={`${label(d.concern)} — ${label(d.status).toLowerCase()}`} sub={d.note}>
                <div style={{ marginTop: 6 }}><Cite id={d.passageId} compact /></div>
              </Attn>
            ))}
            {nothing && <li className="muted">Nothing outstanding.</li>}
          </ul>
        </section>
        <div className="stack">
          <section className="panel">
            <div className="panel-head"><h2>Deadlines</h2></div>
            <ul className="kv">
              {(c.deadlines || []).slice().sort((a, b) => a.date.localeCompare(b.date)).map((d) => (
                <li key={d.label}><span>{d.label}</span><span className={days(d.date) < 14 && days(d.date) >= 0 ? "t-warn nowrap" : "muted nowrap"}>{new Date(d.date + "T12:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" })}{days(d.date) >= 0 ? ` · ${days(d.date)}d` : " · passed"}</span></li>
              ))}
              {!c.deadlines?.length && <li className="muted">No deadlines recorded.</li>}
            </ul>
          </section>
          <section className="panel">
            <div className="panel-head"><h2>Team</h2></div>
            {(c.team || []).map((t) => <div key={t.name} className="person"><Avatar name={t.name} /><div><strong>{t.name}</strong><span>{t.role}</span></div></div>)}
            {!c.team?.length && <p className="muted">No team recorded.</p>}
          </section>
          <section className="panel">
            <div className="panel-head"><h2>Case model</h2></div>
            <ul className="kv">
              <li><span>Addressable passages</span><span>{ctx.passages.length}</span></li>
              <li><span>Reviewed assertions</span><span>{ctx.assertions.filter((a) => ["accepted", "edited"].includes(a.status)).length}</span></li>
              <li><span>Timeline events</span><span>{ctx.events.length}{disputed.length ? ` · ${disputed.length} disputed` : ""}</span></li>
              <li><span>{c.mode === "prosecution" ? "Elements / issues" : "Issues"}</span><span>{ctx.issues.length}</span></li>
              <li><span className="muted">Opened</span><span className="muted">{fmtDate(c.createdAt)}</span></li>
            </ul>
          </section>
          <section className="panel usage-card">
            <div className="panel-head"><h2>AI usage</h2></div>
            {!usage ? <p className="muted small">Loading…</p> : usage.total.calls === 0 ? (
              <p className="muted small">No AI calls recorded for this case yet{ctx.status?.ai?.mode === "offline" ? " (offline mode uses no AI)" : ""}.</p>
            ) : (
              <>
                <div className="usage-grid">
                  <div><strong>{usage.total.calls}</strong><span>AI calls</span></div>
                  <div><strong>{((usage.total.input + usage.total.cacheRead + usage.total.cacheWrite) / 1000).toFixed(1)}k</strong><span>Input tokens</span></div>
                  <div><strong>{(usage.total.output / 1000).toFixed(1)}k</strong><span>Output tokens</span></div>
                  {usage.priced && <div><strong>{fmtUsd(usage.total.cost)}</strong><span>Estimated cost</span></div>}
                  {usage.priced && <div><strong>{fmtUsd(usage.total.cost / Math.max(1, usage.total.calls - usage.total.unpriced))}</strong><span>Per call, average</span></div>}
                </div>
                <ul className="kv" style={{ marginTop: 12 }}>
                  {Object.entries(usage.byFeature).sort((a, b) => b[1].cost - a[1].cost).map(([f, v]) => <li key={f}><span>{label(f)}</span><span>{v.calls} call{v.calls === 1 ? "" : "s"}{usage.priced ? ` · ${fmtUsd(v.cost)}` : ""}</span></li>)}
                </ul>
                <p className="faint tiny" style={{ marginTop: 8 }}>
                  Token counts are exact. {usage.priced
                    ? `Dollars are estimates at ${usage.priceSource === "configured" ? "the configured" : "Anthropic list"} prices (${Object.entries(usage.prices).filter(([, p]) => p).map(([m, p]) => `${m}: $${p.input} in / $${p.output} out per million tokens`).join("; ")}); the actual bill can differ.`
                    : "No price is known for the model used, so no dollar estimate is shown."}
                  {usage.total.unpriced > 0 && usage.priced ? ` ${usage.total.unpriced} call(s) used a model with no known price and are not included.` : ""}
                </p>
              </>
            )}
          </section>
        </div>
      </div>
    </>
  );
}
