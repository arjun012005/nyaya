import React, { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown, ArrowLeft, ArrowUp, Check, Eye, FileDown, FilePlus2, GitCompareArrows, History, Lock, Pilcrow, Plus,
  RotateCcw, Save, Search, Send, ShieldCheck, Sparkles, Tag, Trash2, WandSparkles, X,
} from "lucide-react";
import { api, getIdentity } from "../api.js";
import { diffSections, diffWords, mergeSections } from "../diff.js";
import { AiBadge, Cite, DraftLawCite, Empty, ErrorNote, Modal, Notice, PageHead, Pill, Seg, fmtDate, useAction, useCase } from "../ui.jsx";

const STATUS = { draft: ["Draft", "info"], in_review: ["In review", "warn"], final: ["Final", "ok"], archived: ["Archived", "muted"] };
const KIND = { created: "Created", generated: "First draft", saved: "Saved", ai_accepted: "AI suggestion accepted", restored: "Restored" };
const ATTORNEY = /attorney|dda|prosecutor|supervis|counsel|partner|associate/i;
const TOKEN_RE = /(\[\[[A-Za-z0-9][A-Za-z0-9._-]*\]\]|\[(?:AUTHORITY NEEDED|ATTORNEY TO COMPLETE|GAP|OPEN QUESTION)(?::[^\]]*)?\])/g;
const PRESETS = ["Make it more concise", "Use a more formal tone", "Rewrite in plain English", "Fix grammar and punctuation only", "Make the tone strictly neutral", "Break into short paragraphs"];

const docIdFromHash = () => window.location.hash.replace(/^#\/?/, "").split("/")[3] ?? null;
const openDoc = (caseId, id) => { window.location.hash = `#/case/${caseId}/drafts${id ? `/${id}` : ""}`; };
const StatusPill = ({ s }) => <Pill tone={STATUS[s]?.[1]}>{STATUS[s]?.[0] ?? s}</Pill>;
const backupKey = (id) => `nyaya.draft.${id}`;

export default function Drafts() {
  const [docId, setDocId] = useState(docIdFromHash);
  useEffect(() => {
    const on = () => setDocId(docIdFromHash());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return docId ? <Editor key={docId} id={docId} /> : <Library />;
}

// ---------------------------------------------------------------------------
// Library

function Library() {
  const ctx = useCase();
  const [docs, setDocs] = useState(null);
  const [filter, setFilter] = useState("active");
  const [creating, setCreating] = useState(false);
  const { error, run } = useAction();
  useEffect(() => { run(async () => setDocs(await api.get(`/api/cases/${ctx.c.id}/documents`))); }, [ctx.c.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const groups = { active: (d) => ["draft", "in_review"].includes(d.status), final: (d) => d.status === "final", archived: (d) => d.status === "archived" };
  const list = (docs ?? []).filter(groups[filter]);
  const n = (k) => (docs ?? []).filter(groups[k]).length;
  return (
    <>
      <PageHead eyebrow="Work product" title="Drafts" sub="Memos, statements and letters written from the reviewed case record. Every factual sentence keeps its citation, every saved change is kept as a revision with who made it and when, and drafts export to Word.">
        <button className="btn primary" onClick={() => setCreating(true)}><FilePlus2 />New draft</button>
      </PageHead>
      <ErrorNote error={error} />
      <div className="toolbar"><Seg value={filter} onChange={setFilter} options={[["active", "Active", n("active")], ["final", "Final", n("final")], ["archived", "Archived", n("archived")]]} /></div>
      {docs && !list.length && (
        <Empty title={filter === "active" ? "No drafts yet" : `No ${filter} documents`}>
          {filter === "active" && <>Start one from the reviewed record. <button className="link" onClick={() => setCreating(true)}>New draft</button></>}
        </Empty>
      )}
      {list.length > 0 && (
        <div className="table-card"><table className="table">
          <thead><tr><th>Document</th><th>Status</th><th>Revision</th><th>Last change</th><th>Cite check</th></tr></thead>
          <tbody>
            {list.map((d) => (
              <tr key={d.id} className="wp-row" onClick={() => openDoc(ctx.c.id, d.id)}>
                <td><button className="link plain" onClick={() => openDoc(ctx.c.id, d.id)}><strong>{d.title}</strong></button><div className="muted small">{d.sectionCount} sections · {d.words.toLocaleString()} words{d.pendingSuggestions ? ` · ${d.pendingSuggestions} AI suggestion(s) waiting` : ""}</div></td>
                <td><StatusPill s={d.status} /></td>
                <td className="mono small">v{d.revision}</td>
                <td className="small">{d.updatedBy}<div className="muted">{fmtDate(d.updatedAt)}</div></td>
                <td className="small">{d.lastCheck ? <CheckSummary s={d.lastCheck} stale={d.lastCheck.revision !== d.revision} /> : <span className="muted">Not run</span>}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
      {creating && <NewDraft onClose={() => setCreating(false)} />}
    </>
  );
}

function CheckSummary({ s, stale }) {
  if (!s.bad && !s.warn && !s.placeholders) return <span className="t-ok">All sentences check out{stale ? " (older revision)" : ""}</span>;
  return (
    <span className="wp-sum">
      {s.bad > 0 && <Pill tone="bad">{s.bad} problem{s.bad > 1 ? "s" : ""}</Pill>}
      {s.warn > 0 && <Pill tone="warn">{s.warn} warning{s.warn > 1 ? "s" : ""}</Pill>}
      {s.placeholders > 0 && <Pill tone="amber">{s.placeholders} to complete</Pill>}
      {stale && <span className="muted"> older revision</span>}
    </span>
  );
}

function NewDraft({ onClose }) {
  const ctx = useCase();
  const [opts, setOpts] = useState(null);
  const [how, setHow] = useState("describe");
  const [type, setType] = useState(null);
  const [format, setFormat] = useState("memo");
  const [title, setTitle] = useState("");
  const [from, setFrom] = useState("record");
  const [instructions, setInstructions] = useState("");
  const [tone, setTone] = useState("neutral");
  const [length, setLength] = useState("");
  const [jurisdiction, setJurisdiction] = useState(ctx.c.jurisdiction ?? "");
  const [precedentIds, setPrecedentIds] = useState([]);
  const [tableIds, setTableIds] = useState([]);
  const [category, setCategory] = useState("All");
  const [refined, setRefined] = useState(null);
  const { busy, error, run } = useAction();
  const refine = useAction();
  const claude = !!ctx.status?.aiFor?.drafting;
  useEffect(() => { run(async () => { const o = await api.get(`/api/cases/${ctx.c.id}/document-templates`); setOpts(o); setType(o.office.find((t) => t.status === "approved")?.id ?? o.builtIn[0]?.id); }); }, [ctx.c.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!opts) return <Modal title="New draft" onClose={onClose} wide>{error ? <ErrorNote error={error} /> : <p className="muted">Loading…</p>}</Modal>;

  const all = [...opts.office.map((t) => ({ ...t, office: true })), ...opts.builtIn];
  const cats = ["All", ...new Set(all.map((t) => t.category))];
  const shown = all.filter((t) => category === "All" || t.category === category);
  const tpl = all.find((t) => t.id === type);
  const reviewed = ctx.assertions.filter((a) => ["accepted", "edited"].includes(a.status)).length;
  const waiting = ctx.assertions.filter((a) => ["unreviewed", "flagged"].includes(a.status)).length;
  const toggle = (list, set, id, max = 99) => set(list.includes(id) ? list.filter((x) => x !== id) : [...list, id].slice(-max));
  const custom = how === "describe";
  const canCreate = custom ? (instructions.trim() || title.trim()) && (format !== "precedent" || precedentIds.length) : tpl && !(tpl.office && tpl.status !== "approved");
  const create = () => run(async () => {
    const d = await api.post(`/api/cases/${ctx.c.id}/documents`, {
      type: custom ? "custom" : type, format: custom ? format : undefined, title: title.trim() || (custom ? "" : tpl.title),
      generate: custom || from === "record", instructions, tone, length, jurisdiction, precedentIds, tableIds,
    });
    openDoc(ctx.c.id, d.id);
  });
  const improve = () => refine.run(async () => setRefined(await api.post(`/api/cases/${ctx.c.id}/refine-instructions`, { instructions, tone, format, docType: title })));

  return (
    <Modal title="New draft" onClose={onClose} wide>
      <Seg value={how} onChange={setHow} options={[["describe", "Describe what you need"], ["template", "Start from a template"]]} />
      {custom ? (
        <div className="stack" style={{ marginTop: 14, gap: 12 }}>
          <label className="field">What do you need?<textarea rows={4} value={instructions} onChange={(e) => { setInstructions(e.target.value); setRefined(null); }} placeholder={ctx.c.mode === "prosecution" ? "e.g. An opposition to the defense motion to suppress the backpack search. Focus on what Officer Reyes saw before the stop. For the court, about two pages." : "e.g. A letter to opposing counsel setting out the timeline of the complaint and the termination. Firm but professional."} /></label>
          <div className="row wrap">
            <button className="btn sm" disabled={!instructions.trim() || refine.busy} onClick={improve}><WandSparkles />{refine.busy ? "Improving…" : "Improve instructions"}</button>
            <span className="small muted">{claude ? "Claude makes your instructions specific and asks what's missing." : "Structures your instructions and lists what's missing (offline)."}</span>
          </div>
          <ErrorNote error={refine.error} />
          {refined && (
            <div className="wp-refined">
              <textarea rows={5} value={refined.refined} onChange={(e) => setRefined({ ...refined, refined: e.target.value })} aria-label="Improved instructions" />
              {refined.questions.length > 0 && <><div className="small"><strong>Answer these in the instructions for a better draft:</strong></div><ul className="small">{refined.questions.map((q) => <li key={q}>{q}</li>)}</ul></>}
              <div className="btn-row"><button className="btn xs primary" onClick={() => { setInstructions(refined.refined); setRefined(null); }}><Check />Use these instructions</button><button className="btn xs" onClick={() => setRefined(null)}>Keep mine</button></div>
            </div>
          )}
          <div className="wp-fields two">
            <label className="field">Title<input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Opposition to motion to suppress" /></label>
            <label className="field">Format<select value={format} onChange={(e) => setFormat(e.target.value)}>
              {opts.formats.map((f) => <option key={f} value={f}>{FORMAT_LABEL[f] ?? f}</option>)}
              <option value="precedent" disabled={!opts.precedents.length}>Follow a precedent's structure{opts.precedents.length ? "" : " (none in library)"}</option>
            </select></label>
          </div>
          <div className="wp-fields">
            <label className="field">Tone<select value={tone} onChange={(e) => setTone(e.target.value)}>{Object.entries(opts.tones).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            <label className="field">Length<select value={length} onChange={(e) => setLength(e.target.value)}><option value="">Any</option>{Object.entries(opts.lengths).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            <label className="field">Jurisdiction<input value={jurisdiction} onChange={(e) => setJurisdiction(e.target.value)} placeholder="For conventions only" /></label>
          </div>
        </div>
      ) : (
        <>
          <div className="row" style={{ marginTop: 12 }}><label className="field" style={{ marginBottom: 8, minWidth: 260 }}>Kind of document<select value={category} onChange={(e) => setCategory(e.target.value)}>{cats.map((c) => <option key={c} value={c}>{c === "All" ? "All kinds" : c}</option>)}</select></label></div>
          <div className="wp-templates">
            {shown.map((t) => {
              const blocked = t.office && t.status !== "approved";
              return (
                <button key={t.id} className={`wp-template ${type === t.id ? "on" : ""}`} disabled={blocked} onClick={() => setType(t.id)} title={blocked ? "Awaiting approval in the Office library" : ""}>
                  <span className="row">{t.office ? <Pill tone={blocked ? "warn" : "ok"} nodot>{blocked ? "Office · awaiting approval" : "Office"}</Pill> : null}<strong>{t.title}</strong></span>
                  <span>{t.description}</span>
                  <span className="faint small">{t.sections.join(" · ")}</span>
                </button>
              );
            })}
          </div>
          <p className="small muted">Your office's own templates are managed in the <a href={`#/case/${ctx.c.id}/library`}>Office library</a>.</p>
          {tpl && (
            <div className="stack" style={{ marginTop: 8, gap: 12 }}>
              <label className="field">Title<input value={title} placeholder={tpl.title} onChange={(e) => setTitle(e.target.value)} /></label>
              {tpl.id !== "blank" && <Seg value={from} onChange={setFrom} options={[["record", "Draft from reviewed record"], ["empty", "Empty sections"]]} />}
              {from === "record" && tpl.id !== "blank" && <label className="field">Instructions (optional)<textarea rows={2} value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="e.g. focus on the identification evidence; keep it under two pages." /></label>}
            </div>
          )}
        </>
      )}

      {(custom || (from === "record" && tpl?.id !== "blank")) && (
        <div className="wp-sources">
          <h4>Draw on</h4>
          <Notice tone={reviewed ? "info" : "warn"}>
            The {reviewed} reviewed assertion{reviewed === 1 ? "" : "s"}, the timeline, the {ctx.c.mode === "prosecution" ? "elements" : "issues"} matrix and contradictions.
            {waiting > 0 && ` ${waiting} assertion(s) still awaiting review are left out.`}
            {" "}Legal authority is never filled in: the draft marks where it is needed.
            {!claude && " Offline mode assembles the draft without AI wording; instructions choose which facts are included."}
          </Notice>
          {opts.tables.length > 0 && (
            <div className="wp-pick">
              <span className="small"><strong>Review tables</strong> <span className="muted">(reviewed cells only; none ticked = all)</span></span>
              {opts.tables.map((t) => <label key={t.id} className="row small"><input type="checkbox" checked={tableIds.includes(t.id)} onChange={() => toggle(tableIds, setTableIds, t.id)} />{t.title}</label>)}
            </div>
          )}
          <div className="wp-pick">
            <span className="small"><strong>Precedents</strong> <span className="muted">(up to 3; structure and style only, {claude ? "never facts" : "used by Claude when it is configured"})</span></span>
            {opts.precedents.length ? opts.precedents.map((p) => <label key={p.id} className="row small"><input type="checkbox" checked={precedentIds.includes(p.id)} onChange={() => toggle(precedentIds, setPrecedentIds, p.id, 3)} />{p.name} <span className="muted">· {p.category}</span></label>) : <span className="small muted">None yet. Add past work in the <a href={`#/case/${ctx.c.id}/library`}>Office library</a>.</span>}
          </div>
        </div>
      )}
      <ErrorNote error={error} />
      <div className="modal-actions">
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={!canCreate || busy} onClick={create}>{busy ? (claude ? "Claude is drafting…" : "Creating…") : "Create draft"}</button>
      </div>
    </Modal>
  );
}

const FORMAT_LABEL = { memo: "Memo", letter: "Letter", email: "Email", brief: "Brief or motion", outline: "Outline", declaration: "Declaration" };

// ---------------------------------------------------------------------------
// Rendering a section body: citation chips and highlighted placeholders.

function Rendered({ body }) {
  if (!body.trim()) return <p className="muted small">Empty section.</p>;
  return body.split(/\n\s*\n/).map((para, i) => (
    <p key={i}>
      {para.split("\n").map((line, j) => (
        <Fragment key={j}>
          {j > 0 && <br />}
          {line.split(TOKEN_RE).map((part, k) => {
            if (!part) return null;
            const c = part.match(/^\[\[(.+)\]\]$/);
            if (c) return c[1].startsWith("LAW-") ? <DraftLawCite key={k} id={c[1]} /> : <Cite key={k} id={c[1]} compact />;
            if (/^\[(AUTHORITY NEEDED|ATTORNEY TO COMPLETE|GAP|OPEN QUESTION)/.test(part)) return <mark key={k} className="wp-ph">{part.slice(1, -1)}</mark>;
            return <Fragment key={k}>{part}</Fragment>;
          })}
        </Fragment>
      ))}
    </p>
  ));
}

function DiffText({ parts }) {
  return <div className="wp-diff">{parts.map((p, i) => <span key={i} className={`d-${p.op}`}>{p.text}</span>)}</div>;
}

// ---------------------------------------------------------------------------
// Editor

function Editor({ id }) {
  const ctx = useCase();
  const [data, setData] = useState(null);
  const [draft, setDraft] = useState(null);
  const [editing, setEditing] = useState(() => new Set());
  const [check, setCheck] = useState(null);
  const [panel, setPanel] = useState("check");
  const [modal, setModal] = useState(null);
  const [note, setNote] = useState("");
  const [backup, setBackup] = useState(null);
  const [clashes, setClashes] = useState(null);
  const [sel, setSel] = useState(null);
  const areas = useRef({});
  const { busy, error, setError, run } = useAction();

  const runCheck = useCallback(async () => setCheck(await api.post(`/api/documents/${id}/check`)), [id]);
  const load = useCallback(async () => {
    // Read any unsaved copy kept on this computer before the first render of
    // the loaded document, which would otherwise clear it.
    let b = null;
    try { b = JSON.parse(localStorage.getItem(backupKey(id)) || "null"); } catch { b = null; }
    const d = await api.get(`/api/documents/${id}`);
    setBackup(b?.sections ? b : null);
    setData(d);
    setDraft({ title: d.document.title, sections: d.document.sections });
    setEditing(new Set());
    await runCheck();
  }, [id, runCheck]);
  useEffect(() => { run(load); }, [load]); // eslint-disable-line react-hooks/exhaustive-deps

  const doc = data?.document;
  const dirty = !!(doc && draft && (draft.title !== doc.title || JSON.stringify(draft.sections) !== JSON.stringify(doc.sections)));
  const editable = doc && ["draft", "in_review"].includes(doc.status);
  const attorney = ATTORNEY.test(getIdentity().role);

  // Keep a local copy of unsaved work so a crash or closed tab does not lose it.
  useEffect(() => {
    if (!doc) return;
    if (dirty) localStorage.setItem(backupKey(id), JSON.stringify({ base: doc.revision, at: new Date().toISOString(), ...draft }));
    else if (!backup) localStorage.removeItem(backupKey(id));
  }, [dirty, draft, doc, id, backup]);
  useEffect(() => {
    if (!dirty) return undefined;
    const on = (e) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", on);
    return () => window.removeEventListener("beforeunload", on);
  }, [dirty]);

  const [preview, setPreview] = useState(null);
  if (!data || !draft) return error ? <><BackLink dirty={false} /><ErrorNote error={error} /></> : <div className="loading">Loading draft…</div>;

  const setSection = (sid, patch) => setDraft((d) => ({ ...d, sections: d.sections.map((s) => (s.id === sid ? { ...s, ...patch } : s)) }));
  const move = (i, dir) => setDraft((d) => {
    const s = [...d.sections];
    [s[i], s[i + dir]] = [s[i + dir], s[i]];
    return { ...d, sections: s };
  });
  const addSection = () => {
    const sid = `S-${Math.random().toString(16).slice(2, 8)}`;
    setDraft((d) => ({ ...d, sections: [...d.sections, { id: sid, heading: "New section", body: "" }] }));
    setEditing((e) => new Set([...e, sid]));
  };
  // Remember a selection inside a section so Claude can rewrite just that part.
  const trackSel = (sid) => (e) => {
    const { selectionStart: a, selectionEnd: b } = e.target;
    setSel(b - a > 2 ? { sid, start: a, end: b } : null);
  };
  const toggleEdit = (sid) => setEditing((e) => { const n = new Set(e); if (n.has(sid)) n.delete(sid); else n.add(sid); return n; });

  const save = () => run(async () => {
    const r = await api.put(`/api/documents/${id}`, { baseRevision: doc.revision, title: draft.title, sections: draft.sections, note });
    setNote("");
    setClashes(null);
    localStorage.removeItem(backupKey(id));
    if (!r.unchanged) await load();
  });
  // Someone else saved first: load their revision and re-apply this user's
  // edits to every section they did not also change. Sections both people
  // changed keep the colleague's text; this user's version is shown to copy.
  const mergeLatest = () => run(async () => {
    const latest = await api.get(`/api/documents/${id}`);
    const { sections, conflicts } = mergeSections(doc.sections, draft.sections, latest.document.sections);
    setError(null);
    setData(latest);
    setDraft({ title: draft.title !== doc.title ? draft.title : latest.document.title, sections });
    setClashes(conflicts);
  });
  // Unsaved work kept on this computer. If a newer revision was saved since,
  // re-apply it on top the same way as above.
  const bringBack = () => run(async () => {
    const b = backup;
    setBackup(null);
    if (b.base === doc.revision) return setDraft({ title: b.title, sections: b.sections });
    const baseRev = data.revisions.find((r) => r.number === b.base);
    if (!baseRev) return setClashes(b.sections);
    const full = await api.get(`/api/revisions/${baseRev.id}`);
    const { sections, conflicts } = mergeSections(full.sections, b.sections, doc.sections);
    setDraft({ title: b.title !== full.title ? b.title : doc.title, sections });
    setClashes(conflicts);
  });
  const setStatus = (status, why = "") => run(async () => { await api.patch(`/api/documents/${id}/status`, { status, note: why }); await load(); setModal(null); });
  const exportDocx = (n = doc.revision) => run(() => api.download(`/api/documents/${id}/export.docx?revision=${n}`, `${(ctx.c.caseNumber || ctx.c.id)}-${doc.title}`.replace(/[^\w.-]+/g, "-") + `-rev${n}.docx`));
  const insertCitation = (sid, pid) => {
    const el = areas.current[sid];
    const sec = draft.sections.find((s) => s.id === sid);
    const at = el ? el.selectionEnd : sec.body.length;
    const token = `${sec.body.slice(0, at).match(/\s$/) || at === 0 ? "" : " "}[[${pid}]]`;
    setSection(sid, { body: sec.body.slice(0, at) + token + sec.body.slice(at) });
    setModal(null);
    requestAnimationFrame(() => { if (el) { el.focus(); el.selectionStart = el.selectionEnd = at + token.length; } });
  };

  const bySection = (check?.issues ?? []).reduce((m, i) => ({ ...m, [i.sectionId]: [...(m[i.sectionId] ?? []), i] }), {});
  const pending = (doc.suggestions ?? []).filter((s) => s.status === "pending");

  return (
    <>
      <BackLink dirty={dirty} />
      <div className="wp-head">
        <div className="grow">
          {editable ? <input className="wp-title" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} aria-label="Document title" /> : <h1 className="wp-title">{doc.title}</h1>}
          <div className="wp-meta">
            <StatusPill s={doc.status} />
            <span className="mono">v{doc.revision}</span>
            <span>Saved by <strong>{doc.updatedBy}</strong> · {fmtDate(doc.updatedAt)}</span>
            {doc.generatedWith?.mode && doc.generatedWith.mode !== "manual" && <span className="row">First draft: {doc.generatedWith.mode === "claude" ? <AiBadge mode="claude" model={doc.generatedWith.model} /> : doc.generatedWith.incoming ? "outline from the record check of an incoming document" : "assembled from reviewed record"}{doc.generatedWith.precedents?.length ? ` · following ${doc.generatedWith.precedents.map((p) => p.name).join(", ")}` : ""}{doc.generatedWith.officeTemplate ? " · office template" : ""}</span>}
            {dirty && <Pill tone="warn">Unsaved changes</Pill>}
          </div>
        </div>
        <div className="page-actions">
          {editable && <button className="btn primary" disabled={!dirty || busy} onClick={save}><Save />{busy ? "Saving…" : "Save revision"}</button>}
          <button className="btn" disabled={dirty} title={dirty ? "Save first: the preview shows a saved revision" : "See the Word file exactly as it will download"} onClick={() => setPreview(doc.revision)}><Eye />Preview</button>
            <button className="btn" disabled={dirty} title={dirty ? "Save first: export uses a saved revision" : ""} onClick={() => exportDocx()}><FileDown />Export .docx</button>
          <StatusMenu doc={doc} attorney={attorney} dirty={dirty} onSet={setStatus} onReopen={() => setModal({ kind: "reopen" })} needsApproval={!!getIdentity().office?.settings?.requireDraftApproval && !(doc.approval && doc.approval.revision === doc.revision)} />
        </div>
      </div>
      {backup && !dirty && (
        <Notice tone="warn">
          Unsaved changes from {fmtDate(backup.at)} were found on this computer{backup.base !== doc.revision ? ` (made on v${backup.base}; v${doc.revision} has been saved since, so they will be re-applied on top)` : ""}.{" "}
          <button className="link" onClick={bringBack}>Bring them back</button>{" · "}
          <button className="link" onClick={() => { localStorage.removeItem(backupKey(id)); setBackup(null); }}>Discard</button>
        </Notice>
      )}
      <ReviewBar doc={doc} data={data} onDone={load} />
      {!editable && <Notice icon={Lock}>{doc.status === "final" ? `Final since ${fmtDate(doc.finalizedAt)} (${doc.finalizedBy}, revision ${doc.finalRevision}). An attorney can reopen it as a draft.` : "Archived. Set it back to draft to edit."}</Notice>}
      {editable && dirty && <div className="wp-savebar"><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="What changed? (optional, kept with the revision)" /></div>}
      <ErrorNote error={error} />
      {error && /changed while you were working/.test(error) && (
        <div className="btn-row" style={{ marginBottom: 14 }}>
          <button className="btn sm primary" onClick={mergeLatest}><GitCompareArrows />Load latest and keep my changes</button>
          <button className="btn sm" onClick={() => { localStorage.removeItem(backupKey(id)); setError(null); run(load); }}><RotateCcw />Discard my changes and load the latest</button>
        </div>
      )}
      {clashes && (
        <Notice tone={clashes.length ? "warn" : "info"}>
          {clashes.length
            ? <>Loaded v{doc.revision}. Your changes were kept except in {clashes.length === 1 ? "one section" : `${clashes.length} sections`} that your colleague also changed, which show their text. Your version:{clashes.map((c) => <div key={c.id} className="wp-clash"><strong>{c.heading}</strong><textarea readOnly rows={4} value={c.body} /></div>)}</>
            : <>Loaded v{doc.revision} and re-applied your changes on top. Review, then save.</>}
          {" "}<button className="link" onClick={() => setClashes(null)}>Dismiss</button>
        </Notice>
      )}

      <div className="wp-layout">
        <div className="wp-doc">
          {draft.sections.map((s, i) => {
            const meta = data.authorship[s.id];
            const saved = doc.sections.find((x) => x.id === s.id);
            const changed = !saved || saved.body !== s.body || saved.heading !== s.heading;
            const issues = bySection[s.id] ?? [];
            const serious = issues.filter((x) => x.severity !== "info").length;
            const isEditing = editable && !s.locked && editing.has(s.id);
            const selHere = sel?.sid === s.id && !changed ? sel : null;
            return (
              <section key={s.id} id={`wp-${s.id}`} className={`wp-sec ${isEditing ? "editing" : ""}`}>
                <div className="wp-sec-head">
                  {isEditing ? <input className="wp-h" value={s.heading} onChange={(e) => setSection(s.id, { heading: e.target.value })} aria-label="Section heading" /> : <h2 className="wp-h">{s.heading || <span className="muted">Untitled</span>}</h2>}
                  {serious > 0 && <button className="link-btn" onClick={() => setPanel("check")}><Pill tone="warn">{serious} to check</Pill></button>}
                  {s.locked && <Pill tone="muted" nodot><Lock aria-hidden />Office wording · locked</Pill>}
                  {editable && !s.locked && (
                    <div className="wp-sec-tools">
                      {isEditing && <button className="btn xs" onClick={() => setModal({ kind: "cite", sid: s.id })}><Pilcrow />Cite</button>}
                      <button className={`btn xs ${selHere ? "on" : ""}`} disabled={changed || !s.body.trim()} title={changed ? "Save first: AI suggestions apply to saved text" : selHere ? "Ask Claude to rewrite the selected text only" : "Ask Claude to rewrite this section. Tip: click Edit and select text to rewrite only that part."} onClick={() => setModal({ kind: "rewrite", sid: s.id, selection: selHere ? { start: selHere.start, end: selHere.end, text: s.body.slice(selHere.start, selHere.end) } : null })}><Sparkles />{selHere ? "Rewrite selection" : "Rewrite"}</button>
                      <button className={`btn xs ${isEditing ? "on" : ""}`} onClick={() => toggleEdit(s.id)}>{isEditing ? <><Check />Done</> : "Edit"}</button>
                      <button className="icon-btn xs" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move section up"><ArrowUp /></button>
                      <button className="icon-btn xs" disabled={i === draft.sections.length - 1} onClick={() => move(i, 1)} aria-label="Move section down"><ArrowDown /></button>
                      <button className="icon-btn xs" disabled={draft.sections.length === 1 || s.locked} onClick={() => { if (window.confirm(`Remove the section "${s.heading}"? It stays in earlier revisions.`)) setDraft((d) => ({ ...d, sections: d.sections.filter((x) => x.id !== s.id) })); }} aria-label="Remove section"><Trash2 /></button>
                    </div>
                  )}
                </div>
                <div className="wp-sec-meta">
                  {changed ? <span className="t-warn">Unsaved changes</span> : meta ? <>Last changed by <strong>{meta.by}</strong> ({meta.role}) · {fmtDate(meta.at)} · v{meta.number}{meta.kind === "ai_accepted" ? " · AI suggestion" : meta.kind === "restored" ? " · restored" : ""}</> : null}
                </div>
                {isEditing && s.guide && <div className="wp-guide small">{s.guide}</div>}
                {isEditing ? (
                  <textarea ref={(el) => { areas.current[s.id] = el; }} className="wp-text" value={s.body} rows={Math.min(30, Math.max(5, s.body.split("\n").length + 2))} onChange={(e) => setSection(s.id, { body: e.target.value })}
                    onSelect={trackSel(s.id)} onMouseUp={trackSel(s.id)} onKeyUp={trackSel(s.id)} placeholder={`Write here. Put a citation after the sentence it supports, e.g. … as the witness states. [[${ctx.passages[0]?.id ?? "SRC-…"}]]`} />
                ) : <div className="wp-body serif" onDoubleClick={() => editable && toggleEdit(s.id)}><Rendered body={s.body} /></div>}
                {pending.filter((p) => p.sectionId === s.id).map((p) => <SuggestionCard key={p.id} s={p} doc={doc} onDone={load} />)}
              </section>
            );
          })}
          {editable && <button className="btn" onClick={addSection}><Plus />Add section</button>}
        </div>

        <aside className="wp-side">
          <Seg value={panel} onChange={setPanel} options={[["check", "Cite check", undefined, ShieldCheck], ["history", "History", data.revisions.length, History]]} />
          {panel === "check" && <CheckPanel check={check} dirty={dirty} onRun={() => run(runCheck)} />}
          {panel === "history" && <HistoryPanel data={data} editable={editable} dirty={dirty} onCompare={(a, b) => setModal({ kind: "compare", a, b })} onRestore={(r) => setModal({ kind: "restore", r })} onExport={exportDocx} onPreview={setPreview} onReload={load} />}
      {preview && <DocxPreview url={`/api/documents/${id}/export.docx?revision=${preview}&preview=1`} title={`${doc.title} · revision ${preview}`} onDownload={() => exportDocx(preview)} onClose={() => setPreview(null)} />}
        </aside>
      </div>

      {modal?.kind === "cite" && <CitePicker onClose={() => setModal(null)} onPick={(pid) => insertCitation(modal.sid, pid)} />}
      {modal?.kind === "rewrite" && <RewriteModal doc={doc} section={doc.sections.find((x) => x.id === modal.sid)} selection={modal.selection} onClose={() => setModal(null)} onDone={load} />}
      {modal?.kind === "compare" && <CompareModal data={data} a={modal.a} b={modal.b} onClose={() => setModal(null)} />}
      {modal?.kind === "restore" && <RestoreModal doc={doc} r={modal.r} onClose={() => setModal(null)} onDone={load} />}
      {modal?.kind === "reopen" && <ReasonModal title="Reopen as draft" label="Why is this final document being reopened?" onClose={() => setModal(null)} onSubmit={(why) => setStatus("draft", why)} />}
    </>
  );
}

function BackLink({ dirty }) {
  const ctx = useCase();
  return (
    <button className="side-back wp-back" onClick={() => { if (!dirty || window.confirm("Leave without saving? Your unsaved changes are kept on this computer and offered next time you open the draft.")) openDoc(ctx.c.id); }}>
      <ArrowLeft aria-hidden />All drafts
    </button>
  );
}

// Review before final: who sent it, who approved which revision, or what
// changes were asked for. Reviewers are attorneys or supervisors other than
// the sender and the author of the current revision (the server enforces it).
const REVIEWER = /attorney|dda|prosecutor|supervis|counsel|partner|associate|chief|head|managing/i;
function ReviewBar({ doc, data, onDone }) {
  const me = getIdentity();
  const [mode, setMode] = useState(null);
  const [note, setNote] = useState("");
  const { busy, error, run } = useAction();
  const author = data.revisions.find((r) => r.number === doc.revision)?.by;
  const approved = doc.approval && doc.approval.revision === doc.revision;
  const canReview = doc.status === "in_review" && REVIEWER.test(me.role) && doc.reviewRequest?.by !== me.name && author !== me.name;
  const decide = (decision) => run(async () => { await api.post(`/api/documents/${doc.id}/review`, { decision, note }); setMode(null); setNote(""); await onDone(); });
  if (doc.status === "draft" && doc.changesRequested) {
    return <Notice tone="warn"><strong>Changes requested</strong> by {doc.changesRequested.by} on revision {doc.changesRequested.revision} · {fmtDate(doc.changesRequested.at)}: “{doc.changesRequested.note}”</Notice>;
  }
  if (doc.status !== "in_review") return null;
  return (
    <Notice tone={approved ? "ok" : "info"}>
      {approved
        ? <><strong>Approved</strong> by {doc.approval.by} ({doc.approval.role}) on revision {doc.approval.revision} · {fmtDate(doc.approval.at)}{doc.approval.note ? `: “${doc.approval.note}”` : ""}. It can now be marked final.</>
        : <><strong>In review.</strong> Sent by {doc.reviewRequest?.by ?? "—"} {doc.reviewRequest ? `on revision ${doc.reviewRequest.revision} · ${fmtDate(doc.reviewRequest.at)}` : ""}{doc.reviewRequest?.note ? `: “${doc.reviewRequest.note}”` : ""}.{doc.approval ? ` ${doc.approval.by} approved revision ${doc.approval.revision}; it has changed since, so it needs approving again.` : ""}{!canReview ? " A supervisor or another attorney reviews it." : ""}</>}
      {canReview && !approved && !mode && (
        <div className="btn-row" style={{ marginTop: 8 }}>
          <button className="btn sm primary" onClick={() => setMode("approve")}><Check />Approve revision {doc.revision}</button>
          <button className="btn sm" onClick={() => setMode("changes")}>Request changes</button>
        </div>
      )}
      {mode && (
        <div className="mini-form" style={{ marginTop: 8 }}>
          <textarea rows={2} autoFocus value={note} onChange={(e) => setNote(e.target.value)} placeholder={mode === "approve" ? "Comment (optional)" : "What needs changing? (required)"} />
          <div className="btn-row">
            <button className="btn sm primary" disabled={busy || (mode === "changes" && !note.trim())} onClick={() => decide(mode)}>{mode === "approve" ? "Approve" : "Send back with changes"}</button>
            <button className="btn sm" onClick={() => setMode(null)}>Cancel</button>
          </div>
        </div>
      )}
      <ErrorNote error={error} />
    </Notice>
  );
}

function StatusMenu({ doc, attorney, dirty, onSet, onReopen, needsApproval }) {
  const options = {
    draft: [["in_review", "Send for review"], ["final", "Mark final"], ["archived", "Archive"]],
    in_review: [["draft", "Back to draft"], ["final", "Mark final"], ["archived", "Archive"]],
    final: [["reopen", "Reopen as draft"], ["archived", "Archive"]],
    archived: [["draft", "Restore to draft"]],
  }[doc.status];
  return (
    <select className="wp-status" value="" disabled={dirty} title={dirty ? "Save first" : "Change status"} onChange={(e) => {
      const v = e.target.value;
      if (v === "reopen") onReopen();
      else if (v === "final" && !window.confirm("Mark this document final? It will be locked; an attorney must reopen it to change it. Nyaya refuses if placeholders or citation problems remain.")) return;
      else onSet(v);
    }}>
      <option value="" disabled>Status…</option>
      {options.map(([v, l]) => {
        const off = ((v === "final" || v === "reopen") && !attorney) || (v === "final" && needsApproval);
        const why = (v === "final" || v === "reopen") && !attorney ? " (attorney only)" : v === "final" && needsApproval ? " (needs approval)" : "";
        return <option key={v} value={v} disabled={off}>{l}{why}</option>;
      })}
    </select>
  );
}

// ---------------------------------------------------------------------------
// Side panels

const SEV = { bad: ["Problems", "bad"], warn: ["Warnings", "warn"], info: ["Notes", "muted"] };

function CheckPanel({ check, dirty, onRun }) {
  if (!check) return <p className="muted small">Running…</p>;
  const s = check.summary;
  const jump = (sid) => document.getElementById(`wp-${sid}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  return (
    <div className="wp-panel">
      <p className="small muted">Checks every sentence of the saved revision against the case record: is it cited, does the citation exist, was the underlying assertion reviewed or rejected, is there an open conflict. Legal authority is flagged because Nyaya cannot verify it yet.</p>
      <div className="row wrap">
        <CheckSummary s={s} />
        <span className="muted small">{s.cited}/{s.sentences} sentences cited</span>
        <button className="btn xs ml-auto" onClick={onRun}><RotateCcw />Re-run</button>
      </div>
      {dirty && <p className="small t-warn">You have unsaved changes; the check covers the last saved revision.</p>}
      {["bad", "warn", "info"].map((sev) => {
        const list = check.issues.filter((i) => i.severity === sev);
        if (!list.length) return null;
        return (
          <div key={sev}>
            <h4>{SEV[sev][0]} · {list.length}</h4>
            <ul className="wp-issues">
              {list.slice(0, sev === "info" ? 30 : 200).map((i, n) => (
                <li key={n} className={`sev-${sev}`}>
                  <div>{i.message}</div>
                  <button className="link-btn wp-quote" onClick={() => jump(i.sectionId)} title={`Go to ${i.heading}`}>“{i.sentence.length > 140 ? `${i.sentence.slice(0, 137)}…` : i.sentence}” <span className="muted">— {i.heading}</span></button>
                  {i.passageIds.length > 0 && <div className="cites">{i.passageIds.map((p) => <Cite key={p} id={p} compact />)}</div>}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </div>
  );
}

// Renders the Word file itself (not a separate HTML view), so the preview
// shows exactly what will be downloaded: caption, footnotes, header, pages.
function DocxPreview({ url, title, onDownload, onClose }) {
  const box = useRef(null);
  const [state, setState] = useState({ loading: true, error: null });
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const [{ renderAsync }, blob] = await Promise.all([import("docx-preview"), api.blob(url)]);
        if (!live || !box.current) return;
        box.current.replaceChildren();
        await renderAsync(blob, box.current, undefined, { className: "docx", inWrapper: true, renderHeaders: true, renderFooters: true, renderFootnotes: true, renderEndnotes: true, breakPages: true, ignoreLastRenderedPageBreak: true, useBase64URL: true });
        if (live) setState({ loading: false, error: null });
      } catch (e) {
        if (live) setState({ loading: false, error: e });
      }
    })();
    return () => { live = false; };
  }, [url]);
  return (
    <Modal title={`Preview: ${title}`} onClose={onClose} wide>
      <div className="row" style={{ marginBottom: 10 }}>
        <span className="small muted grow">This is the Word file as it will download. Page breaks can differ slightly from Word.</span>
        <button className="btn primary sm" onClick={onDownload}><FileDown />Download .docx</button>
      </div>
      {state.loading && <p className="muted">Preparing the preview…</p>}
      <ErrorNote error={state.error} />
      <div ref={box} className="docx-preview-box" />
    </Modal>
  );
}

function HistoryPanel({ data, editable, dirty, onCompare, onRestore, onExport, onPreview, onReload }) {
  const [from, setFrom] = useState(null);
  const [labeling, setLabeling] = useState(null);
  const { error, run } = useAction();
  const current = data.document.revision;
  const saveLabel = (r, label) => run(async () => { await api.patch(`/api/revisions/${r.id}`, { label }); setLabeling(null); await onReload(); });
  return (
    <div className="wp-panel">
      <p className="small muted">Every saved revision is kept. Restoring an older one saves it again as a new revision, so nothing is lost. {from ? <strong>Pick a second revision to compare with v{from.number}.</strong> : "Compare any two revisions to see what changed."}</p>
      <ErrorNote error={error} />
      <ol className="wp-revs">
        {data.revisions.map((r) => (
          <li key={r.id} className={r.number === current ? "cur" : ""}>
            <div className="row">
              <span className="mono">v{r.number}</span>
              <Pill tone={r.kind === "ai_accepted" ? "ai" : r.kind === "restored" ? "amber" : "muted"} nodot>{KIND[r.kind] ?? r.kind}</Pill>
              {r.number === current && <span className="small muted">current</span>}
            </div>
            {r.label && <div className="wp-label"><Tag aria-hidden />{r.label}</div>}
            <div className="small"><strong>{r.by}</strong> <span className="muted">({r.role}) · {fmtDate(r.at)}</span></div>
            {r.note && <div className="small muted">{r.note}</div>}
            {labeling === r.id ? (
              <form className="row" onSubmit={(e) => { e.preventDefault(); saveLabel(r, e.target.elements.l.value); }}>
                <input name="l" defaultValue={r.label} placeholder="e.g. Sent to supervisor" autoFocus maxLength={80} />
                <button className="btn xs primary">Save</button>
                <button type="button" className="icon-btn xs" onClick={() => setLabeling(null)} aria-label="Cancel"><X /></button>
              </form>
            ) : (
              <div className="btn-row">
                {from && from.id !== r.id
                  ? <button className="btn xs primary" onClick={() => { const [a, b] = [from, r].sort((x, y) => x.number - y.number); setFrom(null); onCompare(a, b); }}><GitCompareArrows />Compare with v{from.number}</button>
                  : from?.id === r.id ? <button className="btn xs" onClick={() => setFrom(null)}>Cancel compare</button>
                    : <button className="btn xs" onClick={() => setFrom(r)}><GitCompareArrows />Compare…</button>}
                <button className="btn xs ghost" onClick={() => setLabeling(r.id)}><Tag />{r.label ? "Rename" : "Name"}</button>
                <button className="btn xs ghost" onClick={() => onPreview(r.number)}><Eye />Preview</button>
                <button className="btn xs ghost" onClick={() => onExport(r.number)}><FileDown />.docx</button>
                {editable && r.number !== current && <button className="btn xs ghost" disabled={dirty} title={dirty ? "Save or discard your changes first" : ""} onClick={() => onRestore(r)}><RotateCcw />Restore</button>}
              </div>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Modals

function CitePicker({ onClose, onPick }) {
  const ctx = useCase();
  const [q, setQ] = useState("");
  const [hits, setHits] = useState([]);
  const { error, run } = useAction();
  useEffect(() => {
    const t = setTimeout(() => { if (q.trim()) run(async () => setHits(await api.get(`/api/cases/${ctx.c.id}/passages/search?q=${encodeURIComponent(q)}`))); else setHits([]); }, 220);
    return () => clearTimeout(t);
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Modal title="Cite the record" onClose={onClose} wide>
      <div className="search-input wp-search"><Search aria-hidden /><input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search passages: a name, time, object, phrase…" /></div>
      <ErrorNote error={error} />
      <ul className="wp-hits">
        {hits.map((h) => (
          <li key={h.id}>
            <button className="link-btn" onClick={() => onPick(h.id)}>
              <div className="small"><strong>{h.source}</strong> <span className="muted">p.{h.page} ¶{h.para}{h.speaker ? ` · ${h.speaker}` : ""}</span> <span className="mono faint">{h.id}</span></div>
              <div className="serif">{h.text}</div>
            </button>
          </li>
        ))}
      </ul>
      {q.trim() && !hits.length && <p className="muted small">No matching passages.</p>}
    </Modal>
  );
}

function RewriteModal({ doc, section, selection, onClose, onDone }) {
  const ctx = useCase();
  const [instruction, setInstruction] = useState("");
  const [result, setResult] = useState(null);
  const { busy, error, run } = useAction();
  const claude = !!ctx.status?.aiFor?.drafting;
  const ask = () => run(async () => setResult(await api.post(`/api/documents/${doc.id}/suggestions`, { sectionId: section.id, instruction, selection })));
  return (
    <Modal title={selection ? `Rewrite selected text in “${section.heading}”` : `Rewrite “${section.heading}”`} onClose={onClose} wide>
      {!claude && <Notice tone="warn">AI rewriting needs Claude, which is not configured on this server (offline mode). You can still edit the section yourself.</Notice>}
      {!result ? (
        <>
          {selection && <blockquote className="wp-selq serif"><Rendered body={selection.text} /></blockquote>}
          <p className="small muted">Claude may change wording, tone, order and length{selection ? " of the selected text only; the rest of the section is untouched" : ""}. It is told not to add facts or legal authority and to keep every citation with its claim; anything it drops or invents is flagged. You can ask for further changes before accepting. Nothing changes until someone accepts.</p>
          <div className="suggest" style={{ justifyContent: "flex-start", marginTop: 4 }}>{PRESETS.map((p) => <button key={p} onClick={() => setInstruction(p)}>{p}</button>)}</div>
          <label className="field" style={{ marginTop: 12 }}>Instruction<textarea rows={3} value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder={selection ? "How should the selected text change?" : "How should this section change?"} /></label>
          <ErrorNote error={error} />
          <div className="modal-actions"><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!claude || busy || !instruction.trim()} onClick={ask}><Sparkles />{busy ? "Claude is rewriting…" : "Suggest a rewrite"}</button></div>
        </>
      ) : (
        <SuggestionCard s={result} doc={doc} onDone={async () => { onClose(); await onDone(); }} onRefined={setResult} expanded />
      )}
    </Modal>
  );
}

function SuggestionCard({ s, doc, onDone, onRefined, expanded }) {
  const [open, setOpen] = useState(!!expanded);
  const [more, setMore] = useState("");
  const { busy, error, run } = useAction();
  const parts = useMemo(() => (s.range ? diffWords(s.fragmentOriginal, s.fragment) : diffWords(s.original, s.proposed)), [s]);
  const decide = (d) => run(async () => { await api.post(`/api/documents/${doc.id}/suggestions/${s.id}/${d}`, {}); await onDone(); });
  const refine = () => run(async () => {
    const next = await api.post(`/api/documents/${doc.id}/suggestions/${s.id}/refine`, { instruction: more });
    setMore("");
    if (onRefined) onRefined(next); else await onDone();
  });
  const steps = [...(s.history ?? []), s.instruction];
  return (
    <div className="wp-sugg">
      <div className="row wrap">
        <Sparkles aria-hidden className="wp-ic" />
        <strong className="small">AI suggestion{s.range ? " · selected text" : ""}</strong>
        <span className="small muted">{steps.map((x) => `“${x}”`).join(" → ")} · requested by {s.by} · {fmtDate(s.at)}</span>
        {s.model && <AiBadge mode="claude" model={s.model} />}
        {!expanded && <button className="btn xs ml-auto" onClick={() => setOpen(!open)}>{open ? "Hide" : "Review"}</button>}
      </div>
      {open && (
        <>
          {s.notes && <p className="small">{s.notes}</p>}
          {s.warnings.map((w, i) => <Notice key={i} tone="warn">{w}</Notice>)}
          <DiffText parts={parts} />
          <form className="wp-refine" onSubmit={(e) => { e.preventDefault(); if (more.trim()) refine(); }}>
            <input value={more} onChange={(e) => setMore(e.target.value)} placeholder="Ask for a further change, e.g. “shorter still” or “keep the second sentence as it was”" aria-label="Further change" />
            <button className="btn sm" disabled={busy || !more.trim()}><Send />{busy ? "Working…" : "Refine"}</button>
          </form>
          <ErrorNote error={error} />
          <div className="btn-row" style={{ marginTop: 10 }}>
            <button className="btn sm primary" disabled={busy} onClick={() => decide("accept")}><Check />Accept as new revision</button>
            <button className="btn sm" disabled={busy} onClick={() => decide("reject")}><X />Reject</button>
          </div>
        </>
      )}
    </div>
  );
}
function CompareModal({ data, a, b, onClose }) {
  const [rows, setRows] = useState(null);
  const [all, setAll] = useState(false);
  const { error, run } = useAction();
  useEffect(() => { run(async () => { const [ra, rb] = await Promise.all([api.get(`/api/revisions/${a.id}`), api.get(`/api/revisions/${b.id}`)]); setRows({ ra, rb, diff: diffSections(ra.sections, rb.sections) }); }); }, [a.id, b.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = rows?.diff.filter((r) => all || r.change !== "same") ?? [];
  return (
    <Modal title={`Compare v${a.number} → v${b.number}`} onClose={onClose} wide>
      <p className="small muted">v{a.number}: {a.by}, {fmtDate(a.at)} · v{b.number}: {b.by}, {fmtDate(b.at)}. <span className="d-del">Removed</span> <span className="d-add">added</span>.</p>
      <ErrorNote error={error} />
      {rows && rows.ra.title !== rows.rb.title && <p className="small">Title: <span className="d-del">{rows.ra.title}</span> → <span className="d-add">{rows.rb.title}</span></p>}
      {rows && <label className="row small"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />Show unchanged sections</label>}
      {rows && !shown.length && <p className="muted">No differences in the text.</p>}
      {shown.map((r) => (
        <div key={r.id} className="wp-cmp">
          <h4>{r.headingBefore ? <><span className="d-del">{r.headingBefore}</span> → </> : null}{r.heading} <Pill tone={r.change === "added" ? "ok" : r.change === "removed" ? "bad" : r.change === "edited" ? "warn" : "muted"} nodot>{r.change}</Pill></h4>
          <DiffText parts={r.parts} />
        </div>
      ))}
    </Modal>
  );
}

function RestoreModal({ doc, r, onClose, onDone }) {
  const [why, setWhy] = useState("");
  const { busy, error, run } = useAction();
  const go = () => run(async () => { await api.post(`/api/documents/${doc.id}/restore`, { revisionId: r.id, baseRevision: doc.revision, note: why }); onClose(); await onDone(); });
  return (
    <Modal title={`Restore revision ${r.number}`} onClose={onClose}>
      <p className="small">The text of v{r.number} ({r.by}, {fmtDate(r.at)}) will be saved as a new revision v{doc.revision + 1}. {doc.revision - r.number === 1 ? `Revision v${doc.revision} stays` : `Revisions v${r.number + 1}–v${doc.revision} stay`} in the history.</p>
      <label className="field">Reason (optional)<input value={why} onChange={(e) => setWhy(e.target.value)} placeholder="e.g. Reverting edits made in error" /></label>
      <ErrorNote error={error} />
      <div className="modal-actions"><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={go}><RotateCcw />Restore as v{doc.revision + 1}</button></div>
    </Modal>
  );
}

function ReasonModal({ title, label, onClose, onSubmit }) {
  const [why, setWhy] = useState("");
  return (
    <Modal title={title} onClose={onClose}>
      <label className="field">{label}<textarea rows={3} value={why} onChange={(e) => setWhy(e.target.value)} autoFocus /></label>
      <div className="modal-actions"><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!why.trim()} onClick={() => onSubmit(why.trim())}>Confirm</button></div>
    </Modal>
  );
}
