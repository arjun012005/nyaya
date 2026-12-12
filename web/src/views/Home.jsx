import React, { useState } from "react";
import { ChevronRight, Fingerprint, Plus, RefreshCw, Scale, Waypoints } from "lucide-react";
import { api, getIdentity } from "../api.js";
import { ErrorNote, Modal, Notice, Seg, go, useAction } from "../ui.jsx";

export function NewCase({ onClose, reload }) {
  const [f, setF] = useState({ mode: "prosecution", title: "", caseNumber: "", jurisdiction: "", matterType: "" });
  const { busy, error, run } = useAction();
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  return (
    <Modal title="Open a new case" onClose={onClose}>
      <div className="mode-pick" role="radiogroup" aria-label="Product">
        {[["prosecution", "Prosecution", "Criminal case for a prosecution office"], ["professional", "Professional", "Matter for a law firm or attorney"]].map(([v, t, d]) => (
          <button key={v} role="radio" aria-checked={f.mode === v} className={f.mode === v ? "on" : ""} onClick={() => setF({ ...f, mode: v })}>
            <strong>{t}</strong><span>{d}</span>
          </button>
        ))}
      </div>
      <label className="field">Title<input autoFocus value={f.title} onChange={set("title")} placeholder={f.mode === "prosecution" ? "People v. …" : "Client v. …"} /></label>
      <div className="form-row">
        <label className="field">Case / matter number<input value={f.caseNumber} onChange={set("caseNumber")} /></label>
        <label className="field">Jurisdiction<input value={f.jurisdiction} onChange={set("jurisdiction")} /></label>
      </div>
      <label className="field">{f.mode === "prosecution" ? "Charge(s)" : "Matter type"}<input value={f.matterType} onChange={set("matterType")} /></label>
      <ErrorNote error={error} />
      <div className="modal-actions">
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy || !f.title.trim()} onClick={() => run(async () => {
          const c = await api.post("/api/cases", f);
          await reload();
          onClose();
          go(c.id, "evidence");
        })}>Create case</button>
      </div>
    </Modal>
  );
}

function CaseRow({ c }) {
  const n = c.counts;
  return (
    <a className="case-row" href={`#/case/${c.id}/overview`}>
      <div>
        <div className="mode-tag">{c.mode === "prosecution" ? "Prosecution" : "Professional"}</div>
        <h3>{c.title}</h3>
        <div className="meta">
          <span className="mono">{c.caseNumber}</span>
          {c.matterType && <><span className="dotsep" /><span>{c.matterType}</span></>}
          <span className="dotsep" /><span>{c.status}</span>
        </div>
      </div>
      <div className="nums">
        <div className="num"><b>{n.sources}</b><span>sources</span></div>
        <div className={`num ${n.unreviewed ? "hot" : ""}`}><b>{n.unreviewed}</b><span>to review</span></div>
        <div className={`num ${n.openContradictions ? "hot" : ""}`}><b>{n.openContradictions}</b><span>open conflicts</span></div>
        {c.mode === "prosecution" && <div className={`num ${n.pendingDisclosures ? "hot" : ""}`}><b>{n.pendingDisclosures}</b><span>disclosure</span></div>}
      </div>
      <ChevronRight aria-hidden />
    </a>
  );
}

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

export default function Home({ cases, reload, status, onNew }) {
  const [mode, setMode] = useState("all");
  const { busy, error, run } = useAction();
  const me = getIdentity();
  const shown = cases.filter((c) => mode === "all" || c.mode === mode);
  return (
    <div className="home">
      <section className="home-hero">
        <h1>{greeting()}, {me.name}.<br /><em>Every fact, traceable to its source.</em></h1>
        <p>
          Nyaya turns reports, statements, transcripts and records into a source-linked case: a manifest with no silent failures,
          a ledger of reviewed propositions, a chronology that keeps conflicting accounts visible, and an audit trail of every decision.
        </p>
        <div className="home-actions">
          <button className="btn primary" onClick={onNew}><Plus />New case</button>
          {me.admin && <button className="btn ghost" disabled={busy} onClick={() => { if (confirm("Restore the two demo cases? This erases all cases, uploads and review history. A backup of the current data is saved on the server first.")) run(async () => { await api.post("/api/admin/reseed", { confirm: "RESET" }); await reload(); }); }}><RefreshCw />Reset demo data</button>}
        </div>
      </section>
      <ErrorNote error={error} />

      <section className="home-section">
        <div className="home-section-head">
          <h2>Cases</h2>
          <div className="ml-auto">
            <Seg value={mode} onChange={setMode} options={[["all", "All", cases.length], ["prosecution", "Prosecution", cases.filter((c) => c.mode === "prosecution").length], ["professional", "Professional", cases.filter((c) => c.mode === "professional").length]]} />
          </div>
        </div>
        {status?.ai?.mode !== "claude" && (
          <Notice>
            <strong>Offline mode.</strong> No Anthropic API key was found, so Ask Nyaya returns matching source passages verbatim and extraction uses simple heuristics.
            Set <code>ANTHROPIC_API_KEY</code> and restart the server to enable Claude.
          </Notice>
        )}
        <div className="case-list">
          {shown.map((c) => <CaseRow key={c.id} c={c} />)}
          {!shown.length && <div className="empty" style={{ border: 0 }}><strong>No cases yet</strong>Open a new case to start adding evidence.</div>}
        </div>
      </section>

      <div className="principles">
        <div><Fingerprint /><h4>Source-traceable</h4><p>Every proposition links to the exact passage it came from. Uncited claims are labelled, never hidden.</p></div>
        <div><Waypoints /><h4>Contradictions stay visible</h4><p>Conflicting accounts are kept side by side on the board and timeline until a person resolves them.</p></div>
        <div><Scale /><h4>Humans decide</h4><p>Nyaya never assesses guilt or liability, recommends charges, or makes disclosure determinations.</p></div>
      </div>

      <p className="footnote">
        Demo cases are entirely fictional. This is a pilot prototype: sign-in is local demo accounts (no SSO yet), and there is no tenant isolation or encryption at rest. Do not load real client or criminal justice information.
      </p>
    </div>
  );
}
