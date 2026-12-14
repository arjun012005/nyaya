// Office library: templates and precedents shared by every case in the office.
// Templates must be approved by an attorney or supervisor before anyone can
// draft from them; editing an approved template sends it back for approval.
// Precedents are examples of past work used for structure and style only.
import React, { useEffect, useRef, useState } from "react";
import { Archive, ArrowDown, ArrowUp, BadgeCheck, FileInput, Lock, Plus, Trash2, Upload } from "lucide-react";
import { api, getIdentity } from "../api.js";
import { Empty, ErrorNote, Modal, Notice, PageHead, Pill, Seg, fmtDate, useAction, useCase } from "../ui.jsx";

const ATTORNEY = /attorney|dda|prosecutor|supervis|counsel|partner|associate/i;
const FILL = { record: "Drafted from the record", attorney: "Left for the attorney", fixed: "Fixed office wording (locked)" };
const MODE = { "": "All cases", prosecution: "Prosecution cases", professional: "Law firm / professional cases" };
const TPL_STATUS = { draft: ["Awaiting approval", "warn"], approved: ["Approved", "ok"], archived: ["Archived", "muted"] };

export default function OfficeLibrary() {
  const ctx = useCase();
  const [tab, setTab] = useState("templates");
  const [tpls, setTpls] = useState(null);
  const [pres, setPres] = useState(null);
  const [log, setLog] = useState([]);
  const [editing, setEditing] = useState(null);
  const [viewing, setViewing] = useState(null);
  const [versions, setVersions] = useState(null);
  const [showArchived, setShowArchived] = useState(false);
  const { busy, error, run } = useAction();
  const attorney = ATTORNEY.test(getIdentity().role);
  const load = async () => {
    const q = showArchived ? "?all=1" : "";
    const [t, p, a] = await Promise.all([api.get(`/api/office/templates${q}`), api.get(`/api/office/precedents${q}`), api.get("/api/office/audit")]);
    setTpls(t);
    setPres(p);
    setLog(a);
  };
  useEffect(() => { run(load); }, [showArchived]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = (t, action) => run(async () => { await api.post(`/api/office/templates/${t.id}/${action}`); await load(); });
  const fromPrecedent = (p) => run(async () => {
    const full = await api.get(`/api/office/precedents/${p.id}`);
    setEditing({ title: p.name.replace(/\.[a-z0-9]+$/i, ""), category: p.category, mode: p.mode ?? "", description: `Structure from ${p.name}`, fromPrecedent: p.id,
      sections: (full.headings.length ? full.headings : ["Body"]).map((h) => ({ heading: h, fill: "record", builder: "auto", guide: "", text: "" })) });
  });

  return (
    <>
      <PageHead eyebrow="Work product" title="Office library" sub="Templates and precedents shared by every case in the office. Drafts follow an approved template's sections and fixed wording, and a precedent's structure and style. Facts always come from the case record, never from a precedent.">
        {tab === "templates" && <button className="btn primary" onClick={() => setEditing({ title: "", category: "Other", mode: ctx.c.mode, description: "", sections: [{ heading: "Facts", fill: "record", builder: "facts", guide: "", text: "" }] })}><Plus />New template</button>}
        {tab === "templates" && <ImportButton onLoaded={(t) => setEditing({ ...t, category: "Other", mode: ctx.c.mode, description: "" })} />}
        {tab === "precedents" && <PrecedentUpload onDone={() => run(load)} />}
      </PageHead>
      <ErrorNote error={error} />
      <div className="toolbar"><Seg value={tab} onChange={setTab} options={[["templates", "Templates", tpls?.templates.length], ["precedents", "Precedents", pres?.length], ["activity", "Activity"]]} />
        {tab !== "activity" && <label className="row small muted ml-auto"><input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />Show archived</label>}
      </div>

      {tab === "templates" && tpls && (
        tpls.templates.length ? (
          <div className="ol-grid">
            {tpls.templates.map((t) => (
              <div key={t.id} className="ol-card">
                <div className="row wrap"><strong>{t.title}</strong><Pill tone={TPL_STATUS[t.status][1]}>{TPL_STATUS[t.status][0]}</Pill><span className="small muted ml-auto">v{t.version}</span></div>
                <div className="small muted">{t.category} · {MODE[t.mode ?? ""]}</div>
                {t.description && <p className="small">{t.description}</p>}
                <ol className="ol-secs">{t.sections.map((s, i) => <li key={i}>{s.fill === "fixed" && <Lock aria-label="Fixed wording" />}{s.heading} <span className="faint">· {s.fill === "record" ? tpls.builders[s.builder] ?? s.builder : FILL[s.fill]}</span></li>)}</ol>
                <div className="small muted">Edited by {t.updatedBy} · {fmtDate(t.updatedAt)}{t.approvedBy ? ` · approved by ${t.approvedBy}, ${fmtDate(t.approvedAt)}` : ""}</div>
                <div className="btn-row">
                  {t.status !== "archived" && <button className="btn xs" onClick={() => setEditing(t)}>Edit</button>}
                  {t.versions?.length > 0 && <button className="btn xs ghost" onClick={() => setVersions(t)}>Versions ({t.versions.length + 1})</button>}
                  {t.status === "archived" && <button className="btn xs" disabled={!attorney || busy} onClick={() => act(t, "unarchive")}>Unarchive</button>}
                  {t.status === "draft" && <button className="btn xs primary" disabled={!attorney || busy} title={attorney ? "" : "Only an attorney or supervisor can approve"} onClick={() => act(t, "approve")}><BadgeCheck />Approve</button>}
                  {t.status === "approved" && <button className="btn xs" disabled={!attorney || busy} onClick={() => act(t, "unapprove")}>Withdraw approval</button>}
                  {t.status !== "archived" && <button className="btn xs ghost" disabled={!attorney || busy} onClick={() => { if (window.confirm(`Archive "${t.title}"? Existing drafts are not affected. It can be unarchived later.`)) act(t, "archive"); }}><Archive />Archive</button>}
                </div>
              </div>
            ))}
          </div>
        ) : <Empty title="No office templates yet">Create one, or import the headings of an existing form (Word, PDF or text). An attorney or supervisor approves it before it can be used.</Empty>
      )}

      {tab === "precedents" && pres && (
        pres.length ? (
          <div className="table-card"><table className="table">
            <thead><tr><th>Precedent</th><th>Structure</th><th>Added</th><th /></tr></thead>
            <tbody>
              {pres.map((p) => (
                <tr key={p.id}>
                  <td><button className="link plain" onClick={() => run(async () => setViewing(await api.get(`/api/office/precedents/${p.id}`)))}><strong>{p.name}</strong></button><div className="small muted">{p.category} · {MODE[p.mode ?? ""]} · {p.words.toLocaleString()} words</div>{p.description && <div className="small">{p.description}</div>}</td>
                  <td className="small">{p.headings.slice(0, 6).join(" · ") || <span className="muted">No headings found</span>}{p.headings.length > 6 ? " …" : ""}</td>
                  <td className="small">{p.uploadedBy}<div className="muted">{fmtDate(p.uploadedAt)}</div></td>
                  <td><div className="btn-row">
                    <button className="btn xs" onClick={() => fromPrecedent(p)}><FileInput />Make template</button>
                    {p.status === "archived"
                      ? <button className="btn xs" onClick={() => run(async () => { await api.patch(`/api/office/precedents/${p.id}`, { status: "active" }); await load(); })}>Unarchive</button>
                      : <button className="icon-btn xs" aria-label="Archive precedent" title="Archive (can be unarchived)" onClick={() => { if (window.confirm(`Archive "${p.name}"? It can be unarchived later.`)) run(async () => { await api.patch(`/api/office/precedents/${p.id}`, { status: "archived" }); await load(); }); }}><Archive /></button>}
                  </div></td>
                </tr>
              ))}
            </tbody>
          </table></div>
        ) : <Empty title="No precedents yet">Upload past filings, memos or letters the office is happy with. New drafts can follow their structure and style.</Empty>
      )}

      {tab === "activity" && (
        log.length ? <ul className="ol-log">{log.map((a) => <li key={a.id} className="small"><strong>{a.actor}</strong> <span className="muted">({a.role})</span> · {a.action.replace(".", " ")} · {a.detail.title ?? a.detail.name}{a.detail.version ? ` v${a.detail.version}` : ""} <span className="muted">· {fmtDate(a.at)}</span></li>)}</ul> : <p className="muted">No activity yet.</p>
      )}

      {versions && <TemplateVersions t={versions} canRestore={!busy} onClose={() => setVersions(null)} onRestored={() => { setVersions(null); run(load); }} />}
      {editing && <TemplateEditor t={editing} builders={tpls?.builders ?? {}} categories={tpls?.categories ?? []} onClose={() => setEditing(null)} onSaved={async () => { setEditing(null); await run(load); }} />}
      {viewing && <Modal title={viewing.name} onClose={() => setViewing(null)} wide><pre className="ol-text serif">{viewing.text}</pre></Modal>}
    </>
  );
}

// Every saved version of a template, newest first. Restoring puts an earlier
// version back as a new version, which needs approving again.
function TemplateVersions({ t, canRestore, onClose, onRestored }) {
  const { busy, error, run } = useAction();
  const all = [{ version: t.version, title: t.title, sections: t.sections, updatedBy: t.updatedBy, updatedAt: t.updatedAt, status: t.status, approvedBy: t.approvedBy, current: true }, ...[...(t.versions ?? [])].reverse()];
  const restore = (v) => run(async () => {
    const note = window.prompt(`Restore version ${v.version} of "${t.title}"? It becomes version ${t.version + 1} and needs approving again. Reason (optional):`, "");
    if (note === null) return;
    await api.post(`/api/office/templates/${t.id}/restore`, { version: v.version, note });
    onRestored();
  });
  return (
    <Modal title={`Versions: ${t.title}`} onClose={onClose} wide>
      <ErrorNote error={error} />
      <ul className="ol-versions">
        {all.map((v) => (
          <li key={v.version} className="ol-card" style={{ marginBottom: 10 }}>
            <div className="row wrap">
              <strong>Version {v.version}</strong>
              {v.current ? <Pill tone="info">Current</Pill> : v.approvedBy ? <Pill tone="ok">Was approved by {v.approvedBy}</Pill> : <Pill tone="muted">Not approved</Pill>}
              <span className="small muted ml-auto">{v.updatedBy} · {fmtDate(v.updatedAt)}</span>
            </div>
            {v.title !== t.title && <div className="small">Title: {v.title}</div>}
            <ol className="ol-secs">{v.sections.map((s, i) => <li key={i}>{s.heading}{s.fill === "fixed" && s.text ? <span className="faint"> · fixed wording: “{s.text.slice(0, 120)}{s.text.length > 120 ? "…" : ""}”</span> : null}</li>)}</ol>
            {!v.current && <button className="btn xs" disabled={busy || !canRestore || t.status === "archived"} onClick={() => restore(v)}>Restore this version</button>}
          </li>
        ))}
      </ul>
    </Modal>
  );
}

function ImportButton({ onLoaded }) {
  const input = useRef(null);
  const { busy, error, run } = useAction();
  return (
    <>
      <button className="btn" disabled={busy} onClick={() => input.current.click()}><FileInput />{busy ? "Reading…" : "Import from file"}</button>
      <input ref={input} type="file" hidden accept=".pdf,.docx,.txt,.md" onChange={(e) => {
        const f = e.target.files[0];
        e.target.value = "";
        if (!f) return;
        const form = new FormData();
        form.append("file", f);
        run(async () => onLoaded(await api.upload("/api/office/import-sections", form)));
      }} />
      {error && <ErrorNote error={error} />}
    </>
  );
}

function PrecedentUpload({ onDone }) {
  const ctx = useCase();
  const [files, setFiles] = useState(null);
  const [category, setCategory] = useState("Other");
  const [mode, setMode] = useState(ctx.c.mode);
  const [description, setDescription] = useState("");
  const [result, setResult] = useState(null);
  const input = useRef(null);
  const { busy, error, run } = useAction();
  const send = () => run(async () => {
    const f = new FormData();
    for (const x of files) f.append("files", x);
    f.append("category", category);
    f.append("mode", mode);
    f.append("description", description);
    setResult(await api.upload("/api/office/precedents", f));
    onDone();
  });
  const close = () => { setFiles(null); setResult(null); };
  return (
    <>
      <button className="btn primary" onClick={() => input.current.click()}><Upload />Add precedents</button>
      <input ref={input} type="file" hidden multiple accept=".pdf,.docx,.txt,.md" onChange={(e) => { setFiles([...e.target.files]); e.target.value = ""; }} />
      {files && (
        <Modal title="Add precedents" onClose={close}>
          <p className="small">{files.map((f) => f.name).join(", ")}</p>
          <label className="field">Kind of document<select value={category} onChange={(e) => setCategory(e.target.value)}>{["Facts and chronology", "Charging and investigation", "Motions and briefs", "Letters and notices", "Client communication", "Depositions and discovery", "Other"].map((c) => <option key={c}>{c}</option>)}</select></label>
          <label className="field">Used in<select value={mode} onChange={(e) => setMode(e.target.value)}>{Object.entries(MODE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label className="field">Note (optional)<input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. Approved opposition, Dept. 12" /></label>
          <Notice tone="warn">Remove anything confidential to another matter before sharing it office-wide. Precedents guide structure and style; Nyaya never copies their facts into a draft.</Notice>
          {result && <ul className="small">{result.map((r, i) => <li key={i}>{r.name}: {r.status === "added" ? "added" : r.status === "duplicate" ? "already in the library" : r.error}</li>)}</ul>}
          <ErrorNote error={error} />
          <div className="modal-actions">
            <button className="btn" onClick={close}>{result ? "Close" : "Cancel"}</button>
            {!result && <button className="btn primary" disabled={busy} onClick={send}>{busy ? "Reading…" : "Add"}</button>}
          </div>
        </Modal>
      )}
    </>
  );
}

function TemplateEditor({ t, builders, categories, onClose, onSaved }) {
  const [v, setV] = useState({ ...t, mode: t.mode ?? "", sections: t.sections.map((s) => ({ ...s })) });
  const { busy, error, run } = useAction();
  const setSec = (i, patch) => setV((x) => ({ ...x, sections: x.sections.map((s, j) => (j === i ? { ...s, ...patch } : s)) }));
  const move = (i, d) => setV((x) => { const s = [...x.sections]; [s[i], s[i + d]] = [s[i + d], s[i]]; return { ...x, sections: s }; });
  const save = () => run(async () => {
    const body = { title: v.title, category: v.category, mode: v.mode || null, description: v.description, sections: v.sections, fromPrecedent: v.fromPrecedent };
    if (t.id) await api.put(`/api/office/templates/${t.id}`, body);
    else await api.post("/api/office/templates", body);
    await onSaved();
  });
  return (
    <Modal title={t.id ? `Edit “${t.title}”` : "New office template"} onClose={onClose} wide>
      {t.status === "approved" && <Notice tone="warn">Saving changes sends this template back for approval. Drafts already created from it are not affected.</Notice>}
      <div className="wp-fields">
        <label className="field">Title<input value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} /></label>
        <label className="field">Kind<select value={v.category} onChange={(e) => setV({ ...v, category: e.target.value })}>{categories.map((c) => <option key={c}>{c}</option>)}</select></label>
        <label className="field">Used in<select value={v.mode} onChange={(e) => setV({ ...v, mode: e.target.value })}>{Object.entries(MODE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
      </div>
      <label className="field">Description<input value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} /></label>
      <h4>Sections</h4>
      <ol className="ol-edit">
        {v.sections.map((s, i) => (
          <li key={i}>
            <div className="row wrap">
              <input className="grow" value={s.heading} onChange={(e) => setSec(i, { heading: e.target.value })} placeholder="Heading" aria-label="Section heading" />
              <select value={s.fill} onChange={(e) => setSec(i, { fill: e.target.value })} aria-label="How this section is filled">{Object.entries(FILL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
              {s.fill === "record" && <select value={s.builder ?? "auto"} onChange={(e) => setSec(i, { builder: e.target.value })} aria-label="What it is drafted from">{Object.entries(builders).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>}
              <button className="icon-btn xs" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up"><ArrowUp /></button>
              <button className="icon-btn xs" disabled={i === v.sections.length - 1} onClick={() => move(i, 1)} aria-label="Move down"><ArrowDown /></button>
              <button className="icon-btn xs" disabled={v.sections.length === 1} onClick={() => setV({ ...v, sections: v.sections.filter((_, j) => j !== i) })} aria-label="Remove section"><Trash2 /></button>
            </div>
            <input className="small" value={s.guide ?? ""} onChange={(e) => setSec(i, { guide: e.target.value })} placeholder="Guidance for the drafter (shown while editing; also sent to Claude)" />
            {s.fill !== "record" && <textarea rows={s.fill === "fixed" ? 4 : 2} value={s.text ?? ""} onChange={(e) => setSec(i, { text: e.target.value })} placeholder={s.fill === "fixed" ? "Exact office-approved wording. It is copied into every draft and cannot be edited there." : "What the attorney needs to complete"} />}
          </li>
        ))}
      </ol>
      <button className="btn sm" onClick={() => setV({ ...v, sections: [...v.sections, { heading: "", fill: "record", builder: "auto", guide: "", text: "" }] })}><Plus />Add section</button>
      <p className="small muted">Use {"{caption}"} in fixed wording for the case title and number.</p>
      <ErrorNote error={error} />
      <div className="modal-actions"><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={save}>{busy ? "Saving…" : t.id ? "Save (needs approval)" : "Save for approval"}</button></div>
    </Modal>
  );
}
