// Incoming documents: a document from outside the case team (a defense
// motion, an opposing brief, a demand letter) checked claim by claim against
// the case record. A worklist for a person, never a finding.
import React, { useEffect, useRef, useState } from "react";
import { ArrowLeft, Archive, FilePen, RotateCcw, Upload } from "lucide-react";
import { api } from "../api.js";
import { AiBadge, Cite, Empty, ErrorNote, Modal, Notice, PageHead, Pill, Seg, fmtDate, useAction, useCase } from "../ui.jsx";

// How much a cited authority counts in this case's courts (server/authority.js).
const WEIGHT_TONE = { binding: "ok", persuasive: "info", not_citable: "bad", depends: "amber", guidance: "muted", unclear: "muted" };

function Authorities({ list }) {
  if (!list?.length) return null;
  return (
    <div className="authority-list small">
      <ul>
        {list.map((a, i) => (
          <li key={i}><Pill tone={WEIGHT_TONE[a.weight]} nodot>{a.label}</Pill> <strong>{a.raw}</strong> <span className="muted">{a.court}. {a.reason}</span></li>
        ))}
      </ul>
      {list.some((a) => a.goodLaw) && <div className="faint tiny">{list.find((a) => a.goodLaw).goodLaw}</div>}
    </div>
  );
}

const ST = {
  supported: ["Supported", "ok"],
  partly_supported: ["Partly supported", "amber"],
  contradicted: ["Contradicted", "bad"],
  not_in_record: ["Not in record", "warn"],
  not_checked: ["Not checked", "muted"],
};
const KIND = { fact: "Fact", law: "Law", argument: "Argument" };
const idFromHash = () => window.location.hash.replace(/^#\/?/, "").split("/")[3] ?? null;
const open = (caseId, id) => { window.location.hash = `#/case/${caseId}/incoming${id ? `/${id}` : ""}`; };
const eff = (c) => ({ status: c.review?.status ?? c.status, passageIds: c.review?.passageIds ?? c.passageIds });

export default function Incoming() {
  const [id, setId] = useState(idFromHash);
  useEffect(() => {
    const on = () => setId(idFromHash());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return id ? <Detail key={id} id={id} /> : <List />;
}

function List() {
  const ctx = useCase();
  const [list, setList] = useState(null);
  const [adding, setAdding] = useState(false);
  const [all, setAll] = useState(false);
  const { error, run } = useAction();
  useEffect(() => { run(async () => setList(await api.get(`/api/cases/${ctx.c.id}/incoming${all ? "?all=1" : ""}`))); }, [ctx.c.id, all]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <PageHead eyebrow="Work product" title="Incoming documents" sub={`Check a document from outside the ${ctx.c.mode === "prosecution" ? "office" : "firm"}, such as a ${ctx.c.mode === "prosecution" ? "defense motion" : "opposing brief or demand letter"}, against the case record. Each factual claim is marked supported, contradicted or not in the record, with the passages. Legal authority is listed for you to verify. Nyaya does not decide who is right.`}>
        <button className="btn primary" onClick={() => setAdding(true)}><Upload />Check a document</button>
      </PageHead>
      <ErrorNote error={error} />
      <label className="row small muted" style={{ marginBottom: 10 }}><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />Show archived documents</label>
      {list && !list.length && <Empty title="No incoming documents yet">Upload or paste a document to check it against the record. <button className="link" onClick={() => setAdding(true)}>Check a document</button></Empty>}
      {list?.length > 0 && (
        <div className="table-card"><table className="table">
          <thead><tr><th>Document</th><th>Claims</th><th>Reviewed</th><th>Checked</th></tr></thead>
          <tbody>
            {list.map((x) => (
              <tr key={x.id} className="wp-row" onClick={() => open(ctx.c.id, x.id)}>
                <td><button className="link plain" onClick={() => open(ctx.c.id, x.id)}><strong>{x.name}</strong></button>{x.status === "archived" && <> <Pill tone="muted">Archived</Pill></>}<div className="muted small">{x.kind}{x.from ? ` · from ${x.from}` : ""} · {x.words.toLocaleString()} words · added by {x.uploadedBy}</div></td>
                <td><span className="wp-sum">{Object.entries(ST).filter(([k]) => x.counts[k]).map(([k, [l, t]]) => <Pill key={k} tone={t}>{x.counts[k]} {l.toLowerCase()}</Pill>)}</span></td>
                <td className="small">{x.reviewed} of {x.total}</td>
                <td className="small">{fmtDate(x.checkedAt)}<div>{x.mode === "claude" ? <AiBadge mode="claude" model={x.model} /> : <span className="muted">Keyword check</span>}</div></td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
      {adding && <AddIncoming onClose={() => setAdding(false)} />}
    </>
  );
}

function AddIncoming({ onClose }) {
  const ctx = useCase();
  const [how, setHow] = useState("file");
  const [file, setFile] = useState(null);
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const [kind, setKind] = useState("motion");
  const [from, setFrom] = useState("");
  const { busy, error, run } = useAction();
  const input = useRef(null);
  const claude = !!ctx.status?.aiFor?.incoming;
  const go = () => run(async () => {
    let x;
    if (how === "file") {
      const f = new FormData();
      f.append("file", file);
      f.append("kind", kind);
      f.append("from", from);
      x = await api.upload(`/api/cases/${ctx.c.id}/incoming`, f);
    } else x = await api.post(`/api/cases/${ctx.c.id}/incoming`, { name: name || "Pasted document", text, kind, from });
    open(ctx.c.id, x.id);
  });
  return (
    <Modal title="Check a document against the record" onClose={onClose} wide>
      <Seg value={how} onChange={setHow} options={[["file", "Upload a file"], ["paste", "Paste text"]]} />
      <div className="stack" style={{ marginTop: 12, gap: 12 }}>
        {how === "file" ? (
          <div className="row">
            <button className="btn" onClick={() => input.current.click()}><Upload />{file ? "Choose another file" : "Choose file"}</button>
            <span className="small">{file ? file.name : <span className="muted">PDF, Word (.docx) or text</span>}</span>
            <input ref={input} type="file" hidden accept=".pdf,.docx,.txt,.md,.eml" onChange={(e) => setFile(e.target.files[0] ?? null)} />
          </div>
        ) : (
          <>
            <label className="field">Name<input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Defense motion to suppress" /></label>
            <label className="field">Text<textarea rows={8} value={text} onChange={(e) => setText(e.target.value)} /></label>
          </>
        )}
        <div className="wp-fields two">
          <label className="field">Kind<select value={kind} onChange={(e) => setKind(e.target.value)}>{["motion", "brief", "letter", "report", "other"].map((k) => <option key={k}>{k}</option>)}</select></label>
          <label className="field">From (optional)<input value={from} onChange={(e) => setFrom(e.target.value)} placeholder={ctx.c.mode === "prosecution" ? "e.g. Defense counsel" : "e.g. Opposing counsel"} /></label>
        </div>
        <Notice>{claude ? "Claude lists the document's claims and checks each factual claim against the record. Citations it gives that are not in this case are removed." : "Offline mode: each sentence is matched to the record by keywords. Treat matches as leads to read, not findings."} The document is kept with this case but is not added to the evidence.</Notice>
      </div>
      <ErrorNote error={error} />
      <div className="modal-actions">
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy || (how === "file" ? !file : !text.trim())} onClick={go}>{busy ? "Checking…" : "Check against record"}</button>
      </div>
    </Modal>
  );
}

function Detail({ id }) {
  const ctx = useCase();
  const [x, setX] = useState(null);
  const [filter, setFilter] = useState("issues");
  const [editing, setEditing] = useState(null);
  const { busy, error, run } = useAction();
  useEffect(() => { run(async () => setX(await api.get(`/api/incoming/${id}`))); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!x) return error ? <ErrorNote error={error} /> : <div className="loading">Loading…</div>;
  const claims = x.claims.map((c) => ({ ...c, ...eff(c) }));
  const FILTERS = {
    issues: (c) => ["contradicted", "not_in_record", "partly_supported"].includes(c.status),
    supported: (c) => c.status === "supported",
    law: (c) => c.kind !== "fact",
    unreviewed: (c) => !c.review && c.kind === "fact",
    all: () => true,
  };
  const n = (k) => claims.filter(FILTERS[k]).length;
  const shown = claims.filter(FILTERS[filter]);
  const respond = () => run(async () => { const d = await api.post(`/api/incoming/${id}/response`); window.location.hash = `#/case/${ctx.c.id}/drafts/${d.id}`; });
  return (
    <>
      <button className="side-back wp-back" onClick={() => open(ctx.c.id)}><ArrowLeft aria-hidden />All incoming documents</button>
      <PageHead eyebrow={`Incoming ${x.kind}${x.from ? ` · from ${x.from}` : ""}`} title={x.name} sub={`Added by ${x.uploadedBy} · ${fmtDate(x.at)}. Checked ${fmtDate(x.checkedAt)}.`}>
        <button className="btn" disabled={busy} onClick={() => run(async () => setX(await api.post(`/api/incoming/${id}/recheck`)))}><RotateCcw />Re-check</button>
        <button className="btn primary" disabled={busy} onClick={respond}><FilePen />Draft response outline</button>
        {x.status === "archived"
          ? <button className="btn" disabled={busy} onClick={() => run(async () => { await api.patch(`/api/incoming/${id}`, { status: "active" }); setX(await api.get(`/api/incoming/${id}`)); })}><RotateCcw />Unarchive</button>
          : <button className="btn ghost" disabled={busy} onClick={() => { if (window.confirm("Archive this incoming document? It can be brought back from the list.")) run(async () => { await api.patch(`/api/incoming/${id}`, { status: "archived" }); open(ctx.c.id); }); }}><Archive />Archive</button>}
      </PageHead>
      <ErrorNote error={error} />
      <Notice tone={x.mode === "claude" ? "info" : "warn"}>
        {x.mode === "claude" ? <>Claims identified and checked by <AiBadge mode="claude" model={x.model} />.</> : "Keyword check (offline mode): matches show which passages share terms with each sentence. Read the passage before relying on it."}
        {" "}Your review overrides the automatic result and is kept if you re-check.
      </Notice>
      {x.status === "archived" && <Notice tone="warn">This document is archived: it is hidden from the list. Its claims and reviews are kept.</Notice>}
      {x.droppedReviews?.length > 0 && (
        <details className="small" style={{ margin: "8px 0" }}>
          <summary>{x.droppedReviews.length} review(s) from earlier checks are no longer matched to a claim</summary>
          <ul>{x.droppedReviews.map((d, i) => <li key={i}>“{d.text}”: {ST[d.review.status]?.[0] ?? d.review.status} by {d.review.by}, {fmtDate(d.review.at)}{d.review.note ? `. Note: ${d.review.note}` : ""} <span className="muted">(re-check {fmtDate(d.droppedAt)})</span></li>)}</ul>
        </details>
      )}
      <div className="toolbar">
        <Seg value={filter} onChange={setFilter} options={[["issues", "Needs attention", n("issues")], ["supported", "Supported", n("supported")], ["law", "Law and argument", n("law")], ["unreviewed", "Not reviewed", n("unreviewed")], ["all", "All", n("all")]]} />
      </div>
      {!shown.length && <p className="muted">Nothing in this view.</p>}
      <ul className="in-claims">
        {shown.map((c) => (
          <li key={c.id} className={`in-claim st-${c.status}`}>
            <div className="row wrap">
              <Pill tone={ST[c.status][1]}>{ST[c.status][0]}</Pill>
              <span className="small muted">{KIND[c.kind]}</span>
              {c.review && <span className="small">Reviewed by <strong>{c.review.by}</strong> · {fmtDate(c.review.at)}{c.review.status !== c.review.was ? ` (was ${ST[c.review.was]?.[0].toLowerCase()})` : ""}</span>}
              <button className="btn xs ml-auto" onClick={() => setEditing(c)}>{c.review ? "Change review" : "Review"}</button>
            </div>
            <blockquote className="serif in-text">“{c.text}”</blockquote>
            <div className="small muted">{c.explanation}</div>
            <Authorities list={c.lawCheck?.authorities} />
            {c.review?.note && <div className="small">Note: {c.review.note}</div>}
            {c.reviewHistory?.length > 0 && (
              <details className="small muted">
                <summary>Earlier reviews ({c.reviewHistory.length})</summary>
                <ul>{[...c.reviewHistory].reverse().map((r, i) => <li key={i}>{ST[r.status]?.[0] ?? r.status} by {r.by} ({r.role}), {fmtDate(r.at)}{r.note ? `. Note: ${r.note}` : ""}</li>)}</ul>
              </details>
            )}
            {c.passageIds.length > 0 && <div className="cites">{c.passageIds.map((p) => <Cite key={p} id={p} compact />)}</div>}
          </li>
        ))}
      </ul>
      {editing && <ReviewClaim x={x} c={editing} onClose={() => setEditing(null)} onSaved={(nx) => { setX(nx); setEditing(null); }} />}
    </>
  );
}

function ReviewClaim({ x, c, onClose, onSaved }) {
  const [status, setStatus] = useState(c.status);
  const [note, setNote] = useState(c.review?.note ?? "");
  const [ids, setIds] = useState(c.passageIds.join(" "));
  const { busy, error, run } = useAction();
  const save = (body) => run(async () => onSaved(await api.patch(`/api/incoming/${x.id}/claims/${c.id}`, body)));
  return (
    <Modal title="Review claim" onClose={onClose}>
      <blockquote className="serif in-text">“{c.text}”</blockquote>
      <label className="field">What the record shows<select value={status} onChange={(e) => setStatus(e.target.value)}>{Object.entries(ST).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select></label>
      <label className="field">Passages (IDs, separated by spaces)<input className="mono" value={ids} onChange={(e) => setIds(e.target.value)} placeholder="SRC-….p004" /></label>
      <label className="field">Note<textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Park's statement describes a grey hoodie, not an orange jacket." /></label>
      <ErrorNote error={error} />
      <div className="modal-actions">
        {c.review && <button className="btn ghost" disabled={busy} onClick={() => save({ clear: true })}>Clear review</button>}
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy} onClick={() => save({ status, note, passageIds: ids.split(/[\s,]+/).filter(Boolean) })}>Save review</button>
      </div>
    </Modal>
  );
}
