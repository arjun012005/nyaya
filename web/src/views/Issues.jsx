import React, { useState } from "react";
import { Plus, X } from "lucide-react";
import { api } from "../api.js";
import { HistoryButton } from "../History.jsx";
import { Cite, ErrorNote, Modal, PageHead, Pill, Quote, useAction, useCase } from "../ui.jsx";
import PossibleCharges from "./Charges.jsx";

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
