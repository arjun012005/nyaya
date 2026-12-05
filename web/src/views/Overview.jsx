import React from "react";
import { CalendarClock, CircleAlert, Download, FileQuestion, FileText, Flag, GitCompareArrows, Landmark, Scale, ShieldAlert } from "lucide-react";
import { api } from "../api.js";
import { Avatar, Cite, PageHead, fmtDate, label, useCase } from "../ui.jsx";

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
  const notProcessed = ctx.sources.filter((s) => !["processed", "duplicate"].includes(s.status));
  const pendingA = ctx.assertions.filter((a) => a.status === "unreviewed");
  const flagged = ctx.assertions.filter((a) => a.status === "flagged");
  const openCx = ctx.contradictions.filter((x) => x.disposition === "open");
  const disputed = ctx.events.filter((e) => e.state === "disputed");
  const pendingDq = ctx.disclosures.filter((d) => d.status === "pending_review" || d.status === "needs_supervisor");
  const missing = (c.expected || []).filter((x) => x.status === "missing");
  const days = (d) => Math.ceil((new Date(d) - new Date()) / 86400000);
  const nothing = !notProcessed.length && !missing.length && !disputed.length && !flagged.length && !pendingDq.length && !openCx.length;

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
        </div>
      </div>
    </>
  );
}
