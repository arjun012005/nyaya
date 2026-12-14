import React, { useEffect, useMemo, useState } from "react";
import {
  Archive, ArchiveRestore, Ban, Check, Clock3, Download, GitCompareArrows, Pencil, Plus, RotateCcw, Sparkles, Table2, Trash2, TriangleAlert, X,
} from "lucide-react";
import { api } from "../api.js";
import { HistoryButton } from "../History.jsx";
import { Byline, Cite, Empty, ErrorNote, Modal, Pill, Quote, SourceIcon, Working, costNote, fmtDate, label, shortName, useAction, useCase, useTracked } from "../ui.jsx";

const key = (row, col) => `${row}::${col}`;
const CX_CATEGORIES = ["direct_conflict", "changed_recollection", "omission", "ambiguity", "different_vantage_point", "non_comparable_time"];

// Mirrors server/tables.js rowsFor + needsFill so the UI can say what a fill
// will touch before it runs.
function rowsOf(t, sources) {
  const processed = sources.filter((s) => s.status === "processed");
  if (t.rows === "all") return processed;
  const keep = new Set(t.rows);
  return processed.filter((s) => keep.has(s.id));
}
function pending(t, s, col, byPassage) {
  const cell = t.cells[key(s.id, col.id)];
  if (!cell) return "empty";
  if (cell.stale) return cell.stale;
  if (cell.sourceSha && cell.sourceSha !== s.sha256) return "source_changed";
  if (cell.question && cell.question !== col.question) return "question_changed";
  if (cell.passageIds?.some((id) => !byPassage[id])) return "citation_missing";
  return null;
}
const STALE_TEXT = {
  source_changed: "The source changed after this cell was extracted.",
  question_changed: "The column's question was edited after this cell was extracted.",
  citation_missing: "A cited passage no longer exists.",
};

function csvCell(v) {
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // keep spreadsheets from running it as a formula
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function exportCsv(t, rows, ctx) {
  const cite = (id) => {
    const p = ctx.byPassage[id];
    return p ? `${shortName(ctx.bySource[p.sourceId])} p.${p.page} ¶${p.para}` : id;
  };
  const lines = [["Source", ...t.columns.flatMap((c) => [c.label, `${c.label} - citations`, `${c.label} - review`])]];
  for (const s of rows) {
    lines.push([s.name, ...t.columns.flatMap((c) => {
      const cell = t.cells[key(s.id, c.id)];
      if (!cell) return ["(not filled)", "", ""];
      return [cell.status === "not_stated" && !cell.value ? "Not stated" : cell.value, cell.passageIds.map(cite).join(" | "), cell.review];
    })]);
  }
  const blob = new Blob([lines.map((r) => r.map(csvCell).join(",")).join("\r\n")], { type: "text/csv" });
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: `${ctx.c.caseNumber || ctx.c.id} - ${t.title}.csv` });
  a.click();
  URL.revokeObjectURL(a.href);
}

// ---------------------------------------------------------------------------

function NewTable({ onClose, onCreated }) {
  const ctx = useCase();
  const templates = ctx.templates ?? [];
  const [tpl, setTpl] = useState(templates[0]?.id ?? "blank");
  const base = templates.find((t) => t.id === tpl);
  const [title, setTitle] = useState(base?.title ?? "");
  const [cols, setCols] = useState(base?.columns ?? []);
  const [allRows, setAllRows] = useState(true);
  const processed = ctx.sources.filter((s) => s.status === "processed");
  const [picked, setPicked] = useState(() => new Set(processed.map((s) => s.id)));
  const { busy, error, run } = useAction();

  const pickTemplate = (id) => {
    const t = templates.find((x) => x.id === id);
    setTpl(id);
    setTitle(t?.id === "blank" ? "" : t?.title ?? "");
    setCols(t?.columns?.length ? t.columns : [{ label: "", question: "", kind: "text" }]);
  };
  const setCol = (i, patch) => setCols((cs) => cs.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  const ok = title.trim() && cols.length && cols.every((c) => c.label.trim() && c.question.trim()) && (allRows || picked.size);
  const create = () => run(async () => {
    const t = await api.post(`/api/cases/${ctx.c.id}/tables`, { title, columns: cols, rows: allRows ? "all" : [...picked] });
    await ctx.reload();
    onCreated(t.id);
  });

  return (
    <Modal title="New review table" onClose={onClose} wide>
      <p className="muted small">Each source becomes a row and each question a column. Every cell is answered from that one source and cited, so differences between accounts line up in the same column.</p>
      <div className="rt-templates">
        {templates.map((t) => (
          <button key={t.id} className={`rt-template ${tpl === t.id ? "on" : ""}`} onClick={() => pickTemplate(t.id)}>
            <strong>{t.id === "blank" ? "Blank table" : t.title}</strong>
            <span>{t.columns.length ? t.columns.map((c) => c.label).join(" · ") : "Write your own questions"}</span>
          </button>
        ))}
      </div>
      <label className="field">Title<input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Eyewitness accounts" /></label>
      <div className="rt-cols-edit">
        <div className="rt-cols-head"><span>Column</span><span>Question asked of every source</span><span>Kind</span><span /></div>
        {cols.map((c, i) => (
          <div key={i} className="rt-col-row">
            <input value={c.label} onChange={(e) => setCol(i, { label: e.target.value })} placeholder="Label" />
            <input value={c.question} onChange={(e) => setCol(i, { question: e.target.value })} placeholder="What does this source say about…?" />
            <select value={c.kind ?? "text"} onChange={(e) => setCol(i, { kind: e.target.value })}><option value="text">Text</option><option value="time">Times</option></select>
            <button className="icon-btn sm" aria-label="Remove column" onClick={() => setCols((cs) => cs.filter((_, j) => j !== i))}><X /></button>
          </div>
        ))}
        <button className="btn xs ghost" onClick={() => setCols((cs) => [...cs, { label: "", question: "", kind: "text" }])}><Plus />Add column</button>
      </div>
      <div className="rt-rows-pick">
        <label className="toggle"><input type="radio" checked={allRows} onChange={() => setAllRows(true)} />All processed sources <span className="muted">(new uploads join as new rows)</span></label>
        <label className="toggle"><input type="radio" checked={!allRows} onChange={() => setAllRows(false)} />Choose sources</label>
        {!allRows && (
          <div className="rt-source-list">
            {processed.map((s) => (
              <label key={s.id} className="toggle">
                <input type="checkbox" checked={picked.has(s.id)} onChange={(e) => setPicked((p) => { const n = new Set(p); e.target.checked ? n.add(s.id) : n.delete(s.id); return n; })} />
                <SourceIcon kind={s.kind} name={s.name} />{shortName(s)}
              </label>
            ))}
          </div>
        )}
      </div>
      <ErrorNote error={error} />
      <div className="modal-actions"><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!ok || busy} onClick={create}>Create table</button></div>
    </Modal>
  );
}

function ColumnModal({ t, col, onClose }) {
  const ctx = useCase();
  const [lbl, setLbl] = useState(col?.label ?? "");
  const [q, setQ] = useState(col?.question ?? "");
  const [kind, setKind] = useState(col?.kind ?? "text");
  const { busy, error, run } = useAction();
  const save = () => run(async () => {
    await api.patch(`/api/tables/${t.id}`, col ? { updateColumn: { id: col.id, label: lbl, question: q } } : { addColumn: { label: lbl, question: q, kind } });
    await ctx.reload();
    onClose();
  });
  return (
    <Modal title={col ? "Edit column" : "Add column"} onClose={onClose}>
      <label className="field">Label<input autoFocus value={lbl} onChange={(e) => setLbl(e.target.value)} placeholder="e.g. Lighting" /></label>
      <label className="field">Question asked of every source<textarea rows={3} value={q} onChange={(e) => setQ(e.target.value)} placeholder="What does this source say about the lighting at the scene?" /></label>
      {!col && <label className="field">Kind<select value={kind} onChange={(e) => setKind(e.target.value)}><option value="text">Text</option><option value="time">Times and dates</option></select></label>}
      <p className="muted small">{col ? "Changing the question marks this column's cells as out of date; the next fill re-asks only this column." : "Only the new column's cells are filled; the rest of the table is reused."}</p>
      <ErrorNote error={error} />
      <div className="modal-actions"><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !lbl.trim() || !q.trim()} onClick={save}>{col ? "Save" : "Add column"}</button></div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------

function CellPanel({ t, row, col, rows, onClose }) {
  const ctx = useCase();
  const cell = t.cells[key(row.id, col.id)];
  const stale = pending(t, row, col, ctx.byPassage);
  const [mode, setMode] = useState(null); // edit | reject | conflict
  const [text, setText] = useState("");
  const [other, setOther] = useState("");
  const [cat, setCat] = useState("direct_conflict");
  const { busy, error, run } = useAction();
  const [msg, setMsg] = useState(null);
  useEffect(() => { setMode(null); setMsg(null); }, [row.id, col.id]);

  const review = (action, extra = {}) => run(async () => {
    await api.patch(`/api/tables/${t.id}/cell`, { row: row.id, col: col.id, action, ...extra });
    setMode(null);
    await ctx.reload();
  });
  const others = rows.filter((s) => s.id !== row.id && t.cells[key(s.id, col.id)]?.passageIds?.length);
  const otherCell = other ? t.cells[key(other, col.id)] : null;
  const flag = () => run(async () => {
    await api.post(`/api/cases/${ctx.c.id}/contradictions`, { a: cell.passageIds[0], b: otherCell.passageIds[0], category: cat, description: text });
    setMode(null);
    setMsg("Added to Contradictions for review.");
    await ctx.reload();
  });

  return (
    <div className="rt-panel">
      <div className="rt-panel-head">
        <div>
          <div className="eyebrow">{col.label}</div>
          <h3><button className="link-btn" onClick={() => ctx.openSource(row.id)}>{shortName(row)}</button></h3>
        </div>
        <button className="icon-btn sm" aria-label="Close" onClick={onClose}><X /></button>
      </div>
      <div className="rt-panel-body">
        <p className="rt-q">{col.question}</p>
        {!cell ? (
          <p className="muted">Not filled yet. Use <strong>Fill</strong> to answer it from this source.</p>
        ) : (
          <>
            <div className="row wrap" style={{ gap: 6 }}>
              <Pill value={cell.review} />
              {cell.status === "not_stated" && <Pill tone="muted">Not stated</Pill>}
              {cell.status === "unsupported" && <Pill tone="bad" title="The answer did not cite a passage from this source">Unsupported</Pill>}
              <Byline className="ml-auto" item={cell} />
            </div>
            {stale && stale !== "empty" && <div className="rt-stale"><TriangleAlert />{STALE_TEXT[stale] ?? "Out of date."} {["accepted", "edited"].includes(cell.review) ? "It was reviewed, so it will not be overwritten: re-check it against the source." : "The next fill will re-ask it."}</div>}
            <div className={`rt-answer ${cell.review === "rejected" ? "rejected" : ""}`}>
              {cell.value || <span className="muted">This source does not address the question.</span>}
            </div>
            {cell.passageIds.length > 0 && (
              <div>
                <h4>Sources</h4>
                <ul className="rt-cites">{cell.passageIds.map((id) => <li key={id}><Cite id={id} /><Quote id={id} /></li>)}</ul>
              </div>
            )}
            {mode === "edit" || mode === "reject" ? (
              <div className="mini-form">
                {mode === "edit"
                  ? <textarea autoFocus rows={4} value={text} onChange={(e) => setText(e.target.value)} />
                  : <input autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder="Reason for rejecting (required)" />}
                <div className="btn-row">
                  <button className="btn sm primary" disabled={busy || !text.trim()} onClick={() => review(mode, mode === "edit" ? { value: text } : { note: text })}>{mode === "edit" ? "Save edit" : "Reject"}</button>
                  <button className="btn sm" onClick={() => setMode(null)}>Cancel</button>
                </div>
              </div>
            ) : mode === "conflict" ? (
              <div className="mini-form">
                <label className="field">Compare with
                  <select value={other} onChange={(e) => { setOther(e.target.value); const oc = t.cells[key(e.target.value, col.id)]; setText(oc ? `${col.label}: ${shortName(row)} says "${cell.value}"; ${shortName(ctx.bySource[e.target.value])} says "${oc.value}".` : ""); }}>
                    <option value="">Choose a source…</option>
                    {others.map((s) => <option key={s.id} value={s.id}>{shortName(s)}</option>)}
                  </select>
                </label>
                {otherCell && <div className="rt-answer small">{otherCell.value}</div>}
                <label className="field">Kind of discrepancy
                  <select value={cat} onChange={(e) => setCat(e.target.value)}>{CX_CATEGORIES.map((c) => <option key={c} value={c}>{label(c)}</option>)}</select>
                </label>
                <label className="field">Description<textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} /></label>
                <div className="btn-row">
                  <button className="btn sm primary" disabled={busy || !otherCell || !text.trim()} onClick={flag}>Add to Contradictions</button>
                  <button className="btn sm" onClick={() => setMode(null)}>Cancel</button>
                </div>
              </div>
            ) : (
              <div className="btn-row">
                {cell.review !== "accepted" && <button className="btn xs ok-btn" disabled={busy} onClick={() => review("accept")}><Check />Accept</button>}
                <button className="btn xs" onClick={() => { setText(cell.value); setMode("edit"); }}><Pencil />Edit</button>
                {cell.review !== "rejected" && <button className="btn xs" onClick={() => { setText(""); setMode("reject"); }}><Ban />Reject</button>}
                {cell.review !== "unreviewed" && <button className="btn xs ghost" disabled={busy} onClick={() => review("reopen")}><RotateCcw />Reopen</button>}
                {cell.passageIds.length > 0 && others.length > 0 && <button className="btn xs" onClick={() => { setOther(""); setText(""); setMode("conflict"); }}><GitCompareArrows />Flag conflict…</button>}
              </div>
            )}
            {msg && <div className="ok-note">{msg} <a href={`#/case/${ctx.c.id}/contradictions`}>Open</a></div>}
            <ErrorNote error={error} />
            {cell.history?.length > 0 && (
              <div>
                <h4>History</h4>
                <ul className="rt-history">{cell.history.slice().reverse().map((h, i) => <li key={i}><strong>{label(h.action)}</strong> by {h.by} <span className="muted">· {fmtDate(h.at)}</span>{h.note && <div className="muted">{h.note}</div>}</li>)}</ul>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function CellView({ cell, stale, on, colOn, onClick }) {
  const cls = ["rt-cell", on && "on", colOn && "col-on", !cell && "unfilled", cell?.review === "rejected" && "rejected"].filter(Boolean).join(" ");
  return (
    <td className={cls} onClick={onClick}>
      {!cell ? <span className="rt-empty">Not filled</span>
        : cell.status === "not_stated" && !cell.value ? <span className="rt-na">Not stated</span>
          : <div className="rt-val">{cell.value}</div>}
      {cell && (
        <div className="rt-meta">
          {cell.passageIds.length > 0 && <span className="rt-cites-n" title={`${cell.passageIds.length} cited passage(s)`}>¶{cell.passageIds.length}</span>}
          {cell.status === "unsupported" && <span className="rt-flag bad">Unsupported</span>}
          {stale && stale !== "empty" && <span className="rt-flag warn" title={STALE_TEXT[stale]}><TriangleAlert />Out of date</span>}
          <span className={`rt-review r-${cell.review}`} title={label(cell.review)}>
            {cell.review === "accepted" ? <Check /> : cell.review === "edited" ? <Pencil /> : cell.review === "rejected" ? <Ban /> : null}
          </span>
        </div>
      )}
    </td>
  );
}

// ---------------------------------------------------------------------------

export default function Tables() {
  const ctx = useCase();
  const tables = ctx.tables ?? [];
  const [tid, setTid] = useState(() => localStorage.getItem(`nyaya.table.${ctx.c.id}`) || tables[0]?.id);
  const t = tables.find((x) => x.id === tid) ?? tables[0];
  useEffect(() => { if (t) localStorage.setItem(`nyaya.table.${ctx.c.id}`, t.id); }, [t, ctx.c.id]);
  const [sel, setSel] = useState(null); // {row, col}
  const [modal, setModal] = useState(null); // new | {col} | add
  const [msg, setMsg] = useState(null);
  const { busy, error, run } = useAction();
  const tracked = useTracked("table_fill");

  const rows = useMemo(() => (t ? rowsOf(t, ctx.sources) : []), [t, ctx.sources]);
  const stats = useMemo(() => {
    const s = { cells: 0, todo: 0, filled: 0, notStated: 0, reviewed: 0, stale: 0 };
    if (!t) return s;
    for (const r of rows) for (const c of t.columns) {
      s.cells++;
      const cell = t.cells[key(r.id, c.id)];
      const why = pending(t, r, c, ctx.byPassage);
      if (why && !(cell && ["accepted", "edited"].includes(cell.review))) s.todo++;
      if (why && why !== "empty") s.stale++;
      if (!cell) continue;
      if (cell.status === "not_stated" && !cell.value) s.notStated++; else s.filled++;
      if (cell.review !== "unreviewed") s.reviewed++;
    }
    return s;
  }, [t, rows, ctx.byPassage]);

  useEffect(() => {
    if (!sel || !t) return undefined;
    const on = (e) => {
      if (e.target.closest("input,textarea,select")) return;
      const r = rows.findIndex((x) => x.id === sel.row);
      const c = t.columns.findIndex((x) => x.id === sel.col);
      const moves = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
      if (e.key === "Escape") setSel(null);
      else if (moves[e.key]) {
        e.preventDefault();
        const nr = rows[Math.min(rows.length - 1, Math.max(0, r + moves[e.key][0]))];
        const nc = t.columns[Math.min(t.columns.length - 1, Math.max(0, c + moves[e.key][1]))];
        setSel({ row: nr.id, col: nc.id });
      }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [sel, rows, t]);

  const fill = () => run(async () => {
    const r = await tracked.post(`/api/tables/${t.id}/fill`);
    const how = r.mode === "claude" ? `Claude · ${r.model}` : "offline: best-matching excerpt";
    setMsg(`Filled ${r.filled + r.notStated + r.unsupported} cell(s) from ${r.rows} source(s) (${how}). ${r.notStated} not stated${r.unsupported ? `, ${r.unsupported} unsupported` : ""}. ${r.reused} cell(s) reused without re-reading.${r.errors?.length ? ` Failed: ${r.errors.join("; ")}` : ""}${costNote(r.cost)}`);
    await ctx.reload();
  });
  const removeCol = (col) => run(async () => {
    if (!window.confirm(`Remove the column "${col.label}"? You can put it back from the table's History.`)) return;
    await api.patch(`/api/tables/${t.id}`, { removeColumn: col.id });
    setSel(null);
    await ctx.reload();
  });
  const removeTable = () => run(async () => {
    if (!window.confirm(`Archive the table "${t.title}"? It is hidden from the case and from drafting, with all its cells and review history kept. You can restore it at any time.`)) return;
    await api.del(`/api/tables/${t.id}`);
    setSel(null);
    await ctx.reload();
  });
  const unarchive = (id) => run(async () => {
    await api.post(`/api/tables/${id}/unarchive`);
    setTid(id);
    setShowArchived(false);
    await ctx.reload();
  });
  const archived = ctx.archivedTables ?? [];
  const [showArchived, setShowArchived] = useState(false);

  const selRow = sel && rows.find((r) => r.id === sel.row);
  const selCol = sel && t?.columns.find((c) => c.id === sel.col);

  return (
    <div className="fill-col">
      <div className="view-head">
        <div>
          <h1>Review tables</h1>
          <div className="sub">One row per source, one question per column, every answer cited. Each cell is read once and kept; new sources and new columns fill only their own cells.</div>
        </div>
        <div className="ml-auto row wrap" style={{ gap: 8 }}>
          {tables.length > 1 && (
            <select className="rt-picker" value={t?.id} onChange={(e) => { setTid(e.target.value); setSel(null); setMsg(null); }} aria-label="Table">
              {tables.map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}
            </select>
          )}
          {archived.length > 0 && <button className="btn sm ghost" onClick={() => setShowArchived(true)}><Archive />Archived ({archived.length})</button>}
          <button className="btn sm" onClick={() => setModal("new")}><Plus />New table</button>
        </div>
      </div>
      {showArchived && (
        <Modal title="Archived review tables" onClose={() => setShowArchived(false)}>
          <ul className="hx-list">
            {archived.map((x) => (
              <li key={x.id}>
                <div className="hx-head">
                  <strong>{x.title}</strong>
                  <span className="muted small">{x.columns.length} questions · {Object.keys(x.cells).length} cells · archived by {x.archivedBy} · {fmtDate(x.archivedAt)}</span>
                  <button className="btn xs ml-auto" disabled={busy} onClick={() => unarchive(x.id)}><ArchiveRestore />Restore</button>
                </div>
              </li>
            ))}
          </ul>
          <ErrorNote error={error} />
        </Modal>
      )}

      {!t ? (
        <div className="content"><Empty title="No review tables yet">Ask the same questions of every source and compare the answers side by side. <div style={{ marginTop: 14 }}><button className="btn primary" onClick={() => setModal("new")}><Table2 />Create a review table</button></div></Empty></div>
      ) : (
        <>
          <div className="rt-bar">
            <h2>{t.title}</h2>
            <span className="muted small">{rows.length} sources × {t.columns.length} questions · {stats.filled} answered · {stats.notStated} not stated · {stats.reviewed} reviewed{stats.stale ? ` · ${stats.stale} out of date` : ""}</span>
            <div className="ml-auto row" style={{ gap: 6 }}>
              <button className="btn sm" onClick={() => setModal("add")}><Plus />Column</button>
              <button className="btn sm" onClick={() => exportCsv(t, rows, ctx)}><Download />CSV</button>
              <HistoryButton id={t.id} className="btn sm ghost" title={`History: ${t.title}`} />
              <button className="icon-btn sm" title="Archive table" aria-label="Archive table" onClick={removeTable}><Archive /></button>
              <button className="btn sm primary" disabled={busy || !stats.todo || !t.columns.length} onClick={fill} title="Only empty or out-of-date cells are sent for extraction">
                <Sparkles />{busy ? "Filling…" : stats.todo ? `Fill ${stats.todo} cell${stats.todo === 1 ? "" : "s"}` : "Up to date"}
              </button>
            </div>
          </div>
          {tracked.started && <div className="rt-msgs"><Working tracked={tracked} idleLabel="Filling the table" /></div>}
          {(msg || error) && <div className="rt-msgs">{msg && <div className="ok-note">{msg}</div>}<ErrorNote error={error} /></div>}
          <div className="grow-area rt-area">
            {!t.columns.length ? (
              <div className="content"><Empty title="No columns yet">Add a question to ask of every source.<div style={{ marginTop: 14 }}><button className="btn primary" onClick={() => setModal("add")}><Plus />Add column</button></div></Empty></div>
            ) : (
              <div className="rt-scroll">
                <table className="rt-grid">
                  <thead>
                    <tr>
                      <th className="rt-corner">Source</th>
                      {t.columns.map((c) => (
                        <th key={c.id} className={sel?.col === c.id ? "col-on" : ""} title={c.question}>
                          <div className="rt-th">
                            <span className="rt-th-label">{c.kind === "time" && <Clock3 />}{c.label}</span>
                            <span className="rt-th-actions">
                              <button className="icon-btn xs" aria-label={`Edit ${c.label}`} onClick={() => setModal({ col: c })}><Pencil /></button>
                              <button className="icon-btn xs" aria-label={`Remove ${c.label}`} onClick={() => removeCol(c)}><X /></button>
                            </span>
                          </div>
                          <div className="rt-th-q">{c.question}</div>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.id} className={sel?.row === r.id ? "row-on" : ""}>
                        <th className="rt-rowh">
                          <button onClick={() => ctx.openSource(r.id)} title="Open source">
                            <SourceIcon kind={r.kind} name={r.name} />
                            <span><strong>{shortName(r)}</strong><span>{label(r.kind)}</span></span>
                          </button>
                        </th>
                        {t.columns.map((c) => (
                          <CellView key={c.id} cell={t.cells[key(r.id, c.id)]} stale={pending(t, r, c, ctx.byPassage)}
                            on={sel?.row === r.id && sel?.col === c.id} colOn={sel?.col === c.id}
                            onClick={() => setSel({ row: r.id, col: c.id })} />
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!rows.length && <p className="muted" style={{ padding: 24 }}>No processed sources in this table yet.</p>}
              </div>
            )}
            {selRow && selCol && <CellPanel t={t} row={selRow} col={selCol} rows={rows} onClose={() => setSel(null)} />}
          </div>
        </>
      )}
      {modal === "new" && <NewTable onClose={() => setModal(null)} onCreated={(id) => { setTid(id); setModal(null); setSel(null); setMsg(null); }} />}
      {modal === "add" && t && <ColumnModal t={t} onClose={() => setModal(null)} />}
      {modal?.col && t && <ColumnModal t={t} col={modal.col} onClose={() => setModal(null)} />}
    </div>
  );
}
