import React, { useEffect, useState } from "react";
import { ChevronRight, Fingerprint, Plus, RefreshCw, Scale, Waypoints } from "lucide-react";
import { api, getIdentity, setCurrentUser } from "../api.js";
import { ErrorNote, Modal, Notice, Seg, go, useAction } from "../ui.jsx";

export function NewCase({ onClose, reload }) {
  const [f, setF] = useState({ mode: "prosecution", title: "", caseNumber: "", jurisdiction: "", matterType: "", lawState: "" });
  const [office, setOffice] = useState(null);
  useEffect(() => { api.get("/api/office").then((o) => { setOffice(o); setF((x) => ({ ...x, lawState: x.lawState || o.office.homeState })); }).catch(() => {}); }, []);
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
        <label className="field">Court / jurisdiction<input value={f.jurisdiction} onChange={set("jurisdiction")} placeholder="e.g. Superior Court, Riverbend County" /></label>
      </div>
      <label className="field">Law that applies
        <select value={f.lawState} onChange={set("lawState")} disabled={!office}>
          {(office?.jurisdictions ?? []).map((j) => <option key={j.code} value={j.code}>{j.name}{j.code === office.office.homeState ? " (office default)" : j.law === "live" ? " (live lookup)" : ""}</option>)}
        </select>
      </label>
      <label className="field">{f.mode === "prosecution" ? "Charge(s)" : "Matter type"}<input value={f.matterType} onChange={set("matterType")} /></label>
      <ErrorNote error={error} />
      <div className="modal-actions">
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy || !f.title.trim()} onClick={() => run(async () => {
          const c = await api.post("/api/cases", f.lawState ? f : { ...f, lawState: undefined });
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

// Office settings (administrators) and each person's own bar licences.
function OfficeAndLicences({ me }) {
  const [o, setO] = useState(null);
  const [lic, setLic] = useState((me.licenses ?? []).join(", "));
  const [saved, setSaved] = useState("");
  const { busy, error, run } = useAction();
  useEffect(() => { api.get("/api/office").then(setO).catch(() => {}); }, []);
  if (!o) return null;
  const patchOffice = (body) => run(async () => { const office = await api.patch("/api/admin/office", body); setO({ ...o, office }); setSaved("Office settings saved."); });
  const states = o.jurisdictions;
  return (
    <section className="home-section office-settings">
      <div className="home-section-head"><h2>Law and licences</h2></div>
      <div className="grid-2">
        <div className="panel">
          <div className="panel-head"><h2>Office</h2>{!me.admin && <span className="ml-auto small muted">Set by an administrator</span>}</div>
          <ul className="kv">
            <li><span>Office</span><span>{o.office.officeName || "Not named"}</span></li>
            <li><span>Home state</span><span>{me.admin ? (
              <select value={o.office.homeState} disabled={busy} onChange={(e) => patchOffice({ homeState: e.target.value })} aria-label="Office home state">{states.map((j) => <option key={j.code} value={j.code}>{j.name}</option>)}</select>
            ) : states.find((j) => j.code === o.office.homeState)?.name}</span></li>
            <li><span>Possible charges</span><span>{me.admin ? (
              <label className="check-label"><input type="checkbox" checked={o.office.possibleCharges} disabled={busy} onChange={(e) => patchOffice({ possibleCharges: e.target.checked })} /> Attorneys can ask</label>
            ) : o.office.possibleCharges ? "Attorneys can ask" : "Off"}</span></li>
          </ul>
          <p className="faint tiny">New cases use the home state's law. Federal law is always available. Nyaya stores {states.filter((j) => j.law !== "live").map((j) => (j.code === "US" ? "federal" : j.name)).join(" and ")} law; other states are looked up live from their official sites.</p>
        </div>
        <div className="panel">
          <div className="panel-head"><h2>Your bar licences</h2></div>
          <p className="small muted">States where you are licensed to practise, as two-letter codes. Nyaya warns when nobody on a case team is licensed in the case's state.</p>
          <div className="inline-add">
            <input value={lic} placeholder="e.g. CA, NY" onChange={(e) => { setLic(e.target.value); setSaved(""); }} aria-label="Your bar licences" />
            <button className="btn xs" disabled={busy} onClick={() => run(async () => { const u = await api.patch("/api/me", { licenses: lic.split(/[\s,;]+/).filter(Boolean).map((x) => x.toUpperCase()) }); setCurrentUser(u); setLic(u.licenses.join(", ")); setSaved(u.licenses.length ? `Saved: ${u.licenses.join(", ")}.` : "Saved: no licences."); })}>Save</button>
          </div>
        </div>
      </div>
      <ErrorNote error={error} />
      {saved && <p className="small muted">{saved}</p>}
    </section>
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
          {me.admin && me.office?.demo && <button className="btn ghost" disabled={busy} onClick={() => { if (confirm("Restore the demo cases and accounts? This erases all cases, uploads, review history and accounts in every office, and signs everyone out.")) run(async () => { await api.post("/api/admin/reseed", { confirm: "RESET" }); window.location.reload(); }); }}><RefreshCw />Reset demo data</button>}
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

      <OfficeAndLicences me={me} />

      <div className="principles">
        <div><Fingerprint /><h4>Source-traceable</h4><p>Every proposition links to the exact passage it came from. Uncited claims are labelled, never hidden.</p></div>
        <div><Waypoints /><h4>Contradictions stay visible</h4><p>Conflicting accounts are kept side by side on the board and timeline until a person resolves them.</p></div>
        <div><Scale /><h4>Humans decide</h4><p>Nyaya never assesses guilt or liability or makes disclosure determinations. Possible charges appear only when an attorney asks, and the charging decision stays theirs.</p></div>
      </div>

      <p className="footnote">
        Demo cases are entirely fictional. This is a pilot prototype: sign-in is local demo accounts (no SSO yet), and there is no tenant isolation or encryption at rest. Do not load real client or criminal justice information.
      </p>
    </div>
  );
}
