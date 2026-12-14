import React, { useState } from "react";
import { Plus, X } from "lucide-react";
import { api } from "../api.js";
import { HistoryButton } from "../History.jsx";
import { Cite, DraftLawCite, ErrorNote, Modal, PageHead, Pill, Quote, useAction, useCase } from "../ui.jsx";
import PossibleCharges from "./Charges.jsx";
import Suppression from "./Suppression.jsx";

function Column({ title, tone, children, count }) {
  return (
    <div className={`mcol mcol-${tone}`}>
      <div className="mcol-head"><span>{title}</span><span className="mcol-n">{count}</span></div>
      <div className="mcol-body">{children}</div>
    </div>
  );
}

function TextList({ items, onRemove, onAdd, placeholder, busy }) {
  const [v, setV] = useState("");
  return (
    <>
      {items.map((m, i) => (
        <div key={i} className="mitem"><span>{m}</span><button className="icon-btn sm" aria-label="Remove" onClick={() => onRemove(i)}><X /></button></div>
      ))}
      <div className="inline-add">
        <input value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && v.trim()) { onAdd(v.trim()); setV(""); } }} />
        <button className="btn xs" disabled={busy || !v.trim()} onClick={() => { onAdd(v.trim()); setV(""); }}>Add</button>
      </div>
    </>
  );
}

// The statute text behind an element, from Nyaya's law library: set when a
// charge's elements are added, or linked here by citation or words.
function LawLinks({ i, patch, busy }) {
  const ctx = useCase();
  const [q, setQ] = useState("");
  const [found, setFound] = useState(null);
  const ids = i.lawIds ?? [];
  const find = async () => { if (q.trim()) setFound(await api.get(`/api/cases/${ctx.c.id}/law-search?q=${encodeURIComponent(q.trim())}`)); };
  return (
    <div className="issue-law">
      <div className="row wrap">
        <span className="eyebrow">The law</span>
        {ids.map((id) => (
          <span key={id} className="law-chip"><DraftLawCite id={id} /><button className="icon-btn sm" aria-label="Unlink law" title="Unlink law" onClick={() => patch({ removeLaw: id })}><X /></button></span>
        ))}
        {!ids.length && <span className="muted small">No statute linked.</span>}
        <span className="inline-add law-find">
          <input value={q} placeholder="Link a statute, e.g. Penal Code 459" onChange={(e) => { setQ(e.target.value); setFound(null); }} onKeyDown={(e) => { if (e.key === "Enter") find(); }} />
          <button className="btn xs" disabled={!q.trim()} onClick={find}>Find</button>
        </span>
      </div>
      {found && (
        <ul className="law-found small">
          {found.length ? found.map((f) => (
            <li key={f.id}>
              <button className="btn xs" disabled={busy || ids.includes(f.id)} onClick={() => { patch({ addLaw: f.id }); setFound(null); setQ(""); }}>{ids.includes(f.id) ? "Linked" : "Link"}</button>{" "}
              <strong>{f.citation}</strong>{f.heading ? ` (${f.heading})` : ""}: <span className="muted">{f.text.length >= 300 ? `${f.text}…` : f.text}</span>
            </li>
          )) : <li className="muted">Nothing found in Nyaya's law library.</li>}
        </ul>
      )}
    </div>
  );
}

function IssueBlock({ i }) {
  const ctx = useCase();
  const { busy, error, run } = useAction();
  const patch = (body) => run(async () => { await api.patch(`/api/issues/${i.id}`, body); await ctx.reload(); });
  const sup = i.links.filter((l) => l.relation === "supporting");
  const con = i.links.filter((l) => l.relation === "contrary");
  const LinkItem = ({ l }) => (
    <div className="mitem link-item">
      <div><Cite id={l.passageId} /><Quote id={l.passageId} /></div>
      <button className="icon-btn sm" aria-label="Unlink" title="Unlink" onClick={() => patch({ removeLink: l })}><X /></button>
    </div>
  );
  return (
    <section className="issue">
      <div className="issue-head">
        <div>
          <Pill tone={i.kind === "element" ? "pros" : "prof"}>{i.kind === "element" ? "Element" : "Issue"}</Pill>
          <h2>{i.label}</h2>
          <p>{i.description}</p>
          {i.authority && <p className="muted small">Authority note: {i.authority}</p>}
        </div>
        <HistoryButton id={i.id} title={`History: ${i.label}`} />
      </div>
      <LawLinks i={i} patch={patch} busy={busy} />
      <div className="matrix">
        <Column title="Supporting / relevant" tone="ok" count={sup.length}>{sup.map((l) => <LinkItem key={l.passageId} l={l} />)}{!sup.length && <p className="muted small">None linked.</p>}</Column>
        <Column title="Contrary" tone="bad" count={con.length}>{con.map((l) => <LinkItem key={l.passageId} l={l} />)}{!con.length && <p className="muted small">None linked.</p>}</Column>
        <Column title="Missing" tone="warn" count={i.missing.length}>
          <TextList items={i.missing} busy={busy} placeholder="Material not in the record" onAdd={(v) => patch({ addMissing: v })} onRemove={(idx) => patch({ removeMissing: idx })} />
        </Column>
        <Column title="Questions to investigate" tone="info" count={i.questions.length}>
          <TextList items={i.questions} busy={busy} placeholder="Open question" onAdd={(v) => patch({ addQuestion: v })} onRemove={(idx) => patch({ removeQuestion: idx })} />
        </Column>
      </div>
      <ErrorNote error={error} />
    </section>
  );
}

export default function Issues() {
  const ctx = useCase();
  const pros = ctx.c.mode === "prosecution";
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ label: "", description: "", authority: "", kind: pros ? "element" : "issue" });
  const { busy, error, run } = useAction();
  return (
    <>
      <PageHead
        title={pros ? "Elements and issues matrix" : "Issues matrix"}
        sub={pros
          ? "Map source material to each element of the charge. The matrix organises material for review; it does not assess whether an element is proven."
          : "Map source material to each claim element or issue, including contrary material and gaps."}>
        <button className="btn primary" onClick={() => setOpen(true)}><Plus />Add {pros ? "element / issue" : "issue"}</button>
      </PageHead>
      {pros && ctx.office?.possibleCharges !== false && <PossibleCharges />}
      <Suppression />
      <p className="muted small">To link evidence, open a source passage and choose “Link to {pros ? "element" : "issue"}”. Statute and element text should be verified against an official source.</p>
      {ctx.issues.map((i) => <IssueBlock key={i.id} i={i} />)}
      {!ctx.issues.length && <p className="muted">Nothing mapped yet.</p>}
      {open && (
        <Modal title={`Add ${pros ? "element / issue" : "issue"}`} onClose={() => setOpen(false)}>
          {pros && (
            <label className="field">Type<select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="element">Statutory element</option><option value="issue">Contested issue</option></select></label>
          )}
          <label className="field">Label<input autoFocus value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} /></label>
          <label className="field">Description<textarea rows={3} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></label>
          <label className="field">Authority note<input value={f.authority} placeholder="Statute / authority, to be verified" onChange={(e) => setF({ ...f, authority: e.target.value })} /></label>
          <ErrorNote error={error} />
          <div className="modal-actions">
            <button className="btn" onClick={() => setOpen(false)}>Cancel</button>
            <button className="btn primary" disabled={busy || !f.label.trim()} onClick={() => run(async () => { await api.post(`/api/cases/${ctx.c.id}/issues`, f); await ctx.reload(); setOpen(false); })}>Add</button>
          </div>
        </Modal>
      )}
    </>
  );
}
