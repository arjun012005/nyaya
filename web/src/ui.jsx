import React, { createContext, useContext, useEffect, useState } from "react";
import {
  CircleAlert, FileAudio, FileSpreadsheet, FileText, FileVideo, Gavel, Image, Info, Landmark, Mail,
  Mic, Pilcrow, ScrollText, Siren, X, Sparkles, UserRound, History as HistoryIcon, Archive, ArchiveRestore,
} from "lucide-react";
import { createPortal } from "react-dom";
import { api } from "./api.js";

export const CaseCtx = createContext(null);
export const useCase = () => useContext(CaseCtx);

export const LABELS = {
  processed: "Processed", retracted: "Withdrawn", duplicate: "Duplicate", unsupported: "Not processed", failed: "Failed", empty: "No text", processing: "Processing",
  unreviewed: "Unreviewed", accepted: "Accepted", edited: "Edited", rejected: "Rejected", flagged: "Flagged",
  confirmed: "Confirmed", disputed: "Disputed",
  open: "Open", material: "Material", not_material: "Not material", needs_investigation: "Needs investigation", not_a_conflict: "Not a conflict",
  direct_conflict: "Direct conflict", changed_recollection: "Changed recollection", omission: "Omission", ambiguity: "Ambiguity",
  different_vantage_point: "Different vantage point", non_comparable_time: "Non-comparable time",
  pending_review: "Pending attorney review", disclose: "Disclose", do_not_disclose: "Do not disclose", needs_supervisor: "Needs supervisor",
  potentially_exculpatory: "Potentially exculpatory", potential_impeachment: "Potential impeachment", other_review: "Other review",
  ai: "AI (Claude)", heuristic: "Heuristic", manual: "Manual", demo: "Demo data",
  fact: "Fact", inference: "Inference", gap: "Gap", unsupported_claim: "Unsupported", excerpt: "Excerpt",
};
export const label = (k) => LABELS[k] ?? String(k ?? "").replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

const TONE = {
  processed: "ok", accepted: "ok", edited: "ok", confirmed: "ok", disclose: "ok", not_material: "muted", not_a_conflict: "muted",
  retracted: "muted", duplicate: "warn", flagged: "warn", disputed: "bad", needs_investigation: "warn", needs_supervisor: "warn", pending_review: "warn", open: "warn",
  unsupported: "bad", failed: "bad", empty: "bad", rejected: "muted", material: "bad", do_not_disclose: "muted",
  unreviewed: "info", fact: "info", inference: "amber", gap: "muted", excerpt: "info",
  potentially_exculpatory: "bad", potential_impeachment: "warn",
};
export const toneOf = (v) => TONE[v] ?? "muted";

export function Pill({ value, tone, children, title, nodot }) {
  return <span className={`pill pill-${tone ?? toneOf(value)} ${nodot ? "nodot" : ""}`} title={title}>{children ?? label(value)}</span>;
}

export const shortName = (s) => (s?.name ?? "").replace(/\.(txt|eml|pdf|docx|md)$/i, "");

export function passageLabel(p, s) {
  if (!p) return "?";
  return `${shortName(s) || p.sourceId} · p.${p.page} ¶${p.para}${p.timecode ? ` · ${p.timecode}` : ""}`;
}

const KIND_ICON = {
  police_report: Siren, witness_statement: ScrollText, transcript: Mic, evidence_log: FileSpreadsheet, dispatch_record: FileAudio,
  media: FileVideo, email: Mail, deposition: Gavel, business_record: Landmark, contract: FileText, pleading: Gavel,
};
export function SourceIcon({ kind, name }) {
  const ext = (name ?? "").split(".").pop()?.toLowerCase();
  const I = ["mp4", "mov", "avi", "webm"].includes(ext) ? FileVideo : ["mp3", "wav", "m4a"].includes(ext) ? FileAudio : ["jpg", "jpeg", "png", "tif", "tiff", "heic"].includes(ext) ? Image : KIND_ICON[kind] ?? FileText;
  return <I aria-hidden />;
}

// Clickable citation chip: opens the source drawer at the exact passage.
export function Cite({ id, compact }) {
  const { byPassage, bySource, openPassage } = useCase();
  const p = byPassage[id];
  if (!p) return <span className="cite cite-bad" title="This citation does not resolve to a passage in the case"><CircleAlert aria-hidden /><span>Unresolved {id}</span></span>;
  const s = bySource[p.sourceId];
  const text = compact ? `${shortName(s).slice(0, 26)} · p.${p.page} ¶${p.para}` : passageLabel(p, s);
  return (
    <button className="cite" onClick={() => openPassage(id)} title={p.text}>
      <Pilcrow aria-hidden />
      <span>{text}</span>
    </button>
  );
}

// A statute from the law library (or looked up live), with its text and
// where it came from.
const officialUrl = (u) => (/^https:\/\/[^\s"'<>]+$/i.test(String(u ?? "")) ? u : null);

export function LawCite({ id, info, n }) {
  const [open, setOpen] = useState(false);
  const link = officialUrl(info?.url);
  const label = info?.citation ?? id;
  return (
    <>
      <button className={`law-cite ${info?.live ? "live" : ""}`} onClick={() => setOpen(true)} title={info?.text}>
        <Landmark aria-hidden />
        <span>{n != null ? `${n}. ` : ""}{label}</span>
      </button>
      {open && (
        <Modal title={label} onClose={() => setOpen(false)}>
          {info?.heading && <div className="law-heading">{info.heading}</div>}
          <blockquote className="quote law-text">{info?.text ?? "This law passage is no longer in the library."}</blockquote>
          <div className="law-meta faint tiny">
            {info?.live ? "Looked up live from the official site and checked word for word." : "From Nyaya's law library."}
            {info?.currentThrough ? ` Source: ${info.currentThrough}.` : ""}
            {link && <> <a href={link} target="_blank" rel="noreferrer">Official text</a></>}
          </div>
          <div className="law-meta faint tiny">Check the official code before relying on it in a filing.</div>
        </Modal>
      )}
    </>
  );
}

// A law-library citation in a draft ([[LAW-...]]): fetches its text once.
const lawInfo = new Map();
export function DraftLawCite({ id }) {
  const [info, setInfo] = useState(lawInfo.get(id) ?? null);
  useEffect(() => {
    if (info) return;
    let live = true;
    api.get(`/api/law/${encodeURIComponent(id)}`).then((x) => { lawInfo.set(id, x); if (live) setInfo(x); }).catch(() => {});
    return () => { live = false; };
  }, [id, info]);
  return <LawCite id={id} info={info ?? { citation: id }} />;
}

export function Quote({ id }) {
  const { byPassage } = useCase();
  const p = byPassage[id];
  if (!p) return null;
  return (
    <blockquote className="quote">
      {p.speaker && <span className="speaker">{p.speaker} </span>}
      {p.text}
    </blockquote>
  );
}

export function Empty({ title, children }) {
  return (
    <div className="empty">
      <strong>{title}</strong>
      {children && <div>{children}</div>}
    </div>
  );
}

export function Notice({ tone = "info", icon: I = Info, children }) {
  return <div className={`notice notice-${tone}`}><I aria-hidden /><div>{children}</div></div>;
}

export function Modal({ title, onClose, children, wide }) {
  useEffect(() => {
    const on = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [onClose]);
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? "modal-wide" : ""}`} role="dialog" aria-label={title}>
        <div className="modal-head">
          <h3>{title}</h3>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><X /></button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const run = async (fn) => {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError(e.message);
      return undefined;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, run };
}

export function ErrorNote({ error }) {
  return error ? <div className="error-note" role="alert">{error}</div> : null;
}

export function fmtDate(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return d.toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function PageHead({ title, sub, children, eyebrow }) {
  return (
    <div className="page-head">
      <div>
        {eyebrow && <div className="eyebrow" style={{ marginBottom: 8 }}>{eyebrow}</div>}
        <h1>{title}</h1>
        {sub && <p className="sub">{sub}</p>}
      </div>
      {children && <div className="page-actions">{children}</div>}
    </div>
  );
}

export function Seg({ value, onChange, options }) {
  return (
    <div className="seg" role="tablist">
      {options.map(([v, l, n, Icon]) => (
        <button key={v} role="tab" aria-selected={value === v} className={value === v ? "on" : ""} onClick={() => onChange(v)}>
          {Icon && <Icon aria-hidden />}{l}{n !== undefined && <span className="n">{n}</span>}
        </button>
      ))}
    </div>
  );
}

export function AiBadge({ mode, model, only }) {
  if (mode === "claude") return <Pill tone="ai" title={only ? `Claude is used only for: ${only}. Everything else runs offline.` : undefined}>Claude · {model}{only ? ` · ${only} only` : ""}</Pill>;
  return <Pill tone="muted" title="No Anthropic credentials. Deterministic retrieval and heuristics only.">Offline mode</Pill>;
}

export const initials = (name = "") => name.replace(/^(Officer|Det\.|Detective|Sgt\.|Dr\.|Mr\.|Ms\.|Mrs\.)\s+/i, "").split(/[ .]+/).filter(Boolean).map((x) => x[0]).slice(0, 2).join("").toUpperCase();

// Who added an item, in one style everywhere (like a git blame line).
// kind: "nyaya" when Nyaya produced or suggested it, "person", or "demo".
export function provenance(item) {
  if (!item) return null;
  const when = item.createdAt ?? item.flaggedAt ?? item.at ?? null;
  const nyaya = item.method === "ai" ? `Nyaya (${item.model ?? "Claude"})` : item.method === "heuristic" ? "Nyaya (offline rules)" : null;
  if (item.method === "nyaya_proposal" || item.proposedBy) {
    const by = item.approvedBy ?? item.createdBy ?? item.flaggedBy ?? item.by;
    return { kind: "nyaya", text: `Suggested by ${item.proposedBy ?? "Nyaya"}${by ? ` · approved by ${by}` : ""}`, when };
  }
  if (nyaya) {
    const by = item.createdBy ?? item.by;
    const reviewed = [item.status, item.state, item.review, item.disposition].some((v) => ["accepted", "edited", "rejected", "confirmed", "disputed", "material", "not_material", "needs_investigation", "not_a_conflict"].includes(v));
    return { kind: "nyaya", text: `Found by ${nyaya}${by ? ` · run by ${by}` : ""}${reviewed ? "" : " · not yet reviewed"}`, when };
  }
  if (item.method === "demo") return { kind: "demo", text: "Demo data", when: null };
  const by = item.createdBy ?? item.flaggedBy ?? item.by;
  const verb = item.flaggedBy && !item.createdBy ? "Flagged" : "Added";
  return { kind: "person", text: by ? `${verb} by ${by}` : `${verb} by a team member`, when };
}

const HISTORY_ACTIONS = {
  "item.added": "Added", "event.created": "Added", "assertion.created": "Added", "contradiction.created": "Added", "disclosure.flagged": "Flagged for review",
  "event.updated": "Edited", "assertion.accepted": "Accepted", "assertion.edited": "Edited", "assertion.rejected": "Rejected", "assertion.flagged": "Flagged", "assertion.unreviewed": "Reset to unreviewed",
  "contradiction.reviewed": "Reviewed", "disclosure.decided": "Decided", "proposal.approved": "Approved Nyaya's suggestion",
  "event.merged": "Merged a duplicate into this", "event.removed": "Removed", "assertion.removed": "Removed", "contradiction.removed": "Removed",
  "event.restored": "Restored", "assertion.restored": "Restored", "contradiction.restored": "Restored",
};
const show = (v) => (v == null || v === "" ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v));

function HistoryEntry({ r }) {
  const d = r.detail ?? {};
  const changed = d.before && d.after ? Object.keys(d.after).filter((k) => JSON.stringify(d.before[k]) !== JSON.stringify(d.after[k])) : [];
  const extra = [
    d.origin && `suggested by ${d.origin.mode === "claude" ? `Nyaya (${d.origin.model})` : "Nyaya (offline rules)"}${d.origin.edited ? ", edited before approval" : ""}`,
    d.runBy && `run by ${d.runBy}`,
    d.fromSource && `from ${d.fromSource}`,
    d.proposedBy && `suggested by ${d.proposedBy}`,
    d.mergedTitle && `merged in “${d.mergedTitle}”`,
    d.mergedInto && `merged into ${d.mergedInto}`,
    d.removedBy && `had been removed by ${d.removedBy}${d.removedReason ? `: “${d.removedReason}”` : ""}`,
  ].filter(Boolean);
  return (
    <li className={`hist-entry ${/^Nyaya/.test(r.actor) ? "is-nyaya" : ""}`}>
      <span className="hist-dot" aria-hidden>{/^Nyaya/.test(r.actor) ? <Sparkles /> : <UserRound />}</span>
      <div>
        <div><strong>{HISTORY_ACTIONS[r.action] ?? r.action}</strong> by {r.actor}{r.role && r.role !== "AI" ? <span className="muted"> ({r.role})</span> : null}<span className="muted"> · {r.at ? fmtDate(r.at) : "date not recorded"}</span></div>
        {extra.length > 0 && <div className="muted small">{extra.join(" · ")}</div>}
        {changed.map((k) => <div key={k} className="small hist-diff"><span className="muted">{k}:</span> <del>{show(d.before[k])}</del> → <ins>{show(d.after[k])}</ins></div>)}
        {(d.note || d.rationale || d.after?.rationale || d.reason) && <div className="small">“{d.note || d.rationale || d.after?.rationale || d.reason}”</div>}
      </div>
    </li>
  );
}

export function HistoryModal({ collection, item, title, onClose }) {
  const ctx = useCase();
  const [rows, setRows] = useState(null);
  const [err, setErr] = useState(null);
  useEffect(() => {
    api.get(`/api/cases/${ctx.c.id}/history/${collection}/${item.id}`).then(setRows).catch((e) => setErr(e.message));
  }, [ctx.c.id, collection, item.id]);
  return (
    <Modal title={title ?? "History"} onClose={onClose}>
      <ErrorNote error={err} />
      {!rows && !err && <p className="muted">Loading…</p>}
      {rows && <ol className="hist">{rows.map((r) => <HistoryEntry key={r.id} r={r} />)}</ol>}
      <p className="muted tiny">Every change is also kept in the case's Audit log.</p>
    </Modal>
  );
}

// The byline under an item. With `collection`, it also opens the item's history.
export function Byline({ item, collection, className = "" }) {
  const [open, setOpen] = useState(false);
  const p = provenance(item);
  if (!p) return null;
  return (
    <span className={`byline by-${p.kind} ${className}`} title={item.model ? `Model: ${item.model}` : undefined}>
      {p.kind === "nyaya" ? <Sparkles aria-hidden /> : <UserRound aria-hidden />}
      <span>{p.text}{p.when ? ` · ${fmtDate(p.when)}` : ""}</span>
      {collection && <button type="button" className="link-btn" onClick={(e) => { e.stopPropagation(); setOpen(true); }}><HistoryIcon aria-hidden />History</button>}
      {open && createPortal(<HistoryModal collection={collection} item={item} onClose={() => setOpen(false)} />, document.body)}
    </span>
  );
}

// --- Money -------------------------------------------------------------------
// Estimated USD at list prices. Small amounts keep a significant digit.
export function fmtUsd(n) {
  if (n == null || !Number.isFinite(n)) return "";
  if (n === 0) return "$0.00";
  if (n < 0.01) return `$${n.toFixed(3)}`;
  return `$${n.toFixed(2)}`;
}
// " Est. cost $0.04." for an action's result message, or "" when no AI call ran.
export const costNote = (cost) => (cost?.usd != null ? ` Est. cost ${fmtUsd(cost.usd)}.` : "");

// --- Waiting on Claude -----------------------------------------------------------
// What a slow request is doing right now, as the server reports it, plus the
// elapsed time and how long the same kind of request took recently here.
const durKey = (kind) => `nyaya.dur.${kind}`;
function typical(kind) {
  try {
    const xs = JSON.parse(localStorage.getItem(durKey(kind)) || "[]");
    return xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length / 1000) : null;
  } catch { return null; }
}
function remember(kind, ms) {
  if (ms < 2000) return; // offline runs are instant; only Claude runs set expectations
  try {
    const xs = JSON.parse(localStorage.getItem(durKey(kind)) || "[]");
    localStorage.setItem(durKey(kind), JSON.stringify([...xs, ms].slice(-5)));
  } catch { /* storage full or blocked */ }
}

// const { post, job, started } = useTracked("chat"); await post(url, body)
export function useTracked(kind) {
  const [job, setJob] = useState(null);
  const [started, setStarted] = useState(null);
  const post = async (url, body) => {
    const t0 = Date.now();
    setJob(null);
    setStarted(t0);
    try {
      const out = await api.postTracked(url, body, setJob);
      remember(kind, Date.now() - t0);
      return out;
    } finally {
      setStarted(null);
      setJob(null);
    }
  };
  return { post, job, started, kind };
}

export function Working({ tracked, idleLabel = "Working", compact }) {
  const { job, started, kind } = tracked;
  const [, tick] = useState(0);
  useEffect(() => {
    if (!started) return undefined;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [started]);
  if (!started) return null;
  const secs = Math.floor((Date.now() - started) / 1000);
  const usual = typical(kind);
  const words = job?.outputChars ? Math.max(1, Math.round(job.outputChars / 6)) : 0;
  const label = job?.label ?? idleLabel;
  return (
    <div className={`working ${compact ? "compact" : ""}`} role="status" aria-live="polite">
      <span className="working-dot" aria-hidden />
      <span className="working-label">{label}{job?.detail ? <span className="muted"> · {job.detail}</span> : null}</span>
      {job?.total ? (
        <span className="working-bar" title={`${job.done} of ${job.total}`}><i style={{ width: `${Math.round((100 * job.done) / job.total)}%` }} /></span>
      ) : null}
      <span className="muted small ml-auto nowrap">
        {words && job?.phase === "writing" ? `${words} words so far · ` : ""}{secs}s{usual && secs < usual * 2 ? ` · usually about ${usual}s` : ""}
      </span>
    </div>
  );
}

// --- Removing and restoring work product ------------------------------------------
// Removal never deletes: the item leaves the case views, keeps its record, and
// can be restored from the "Removed" list. A reason is always required.
const NOUN = { events: "timeline event", assertions: "assertion", contradictions: "contradiction" };
export const itemLabel = (collection, x) => (collection === "events" ? x.title : collection === "assertions" ? x.text : x.description);

export function RemoveControl({ collection, item, small = true }) {
  const ctx = useCase();
  const [open, setOpen] = useState(false);
  const [why, setWhy] = useState("");
  const { busy, error, run } = useAction();
  const go = () => run(async () => { await api.post(`/api/cases/${ctx.c.id}/items/${collection}/${item.id}/remove`, { reason: why }); setOpen(false); await ctx.reload(); });
  if (!open) return <button className={`btn ${small ? "xs" : "sm"} ghost`} onClick={(e) => { e.stopPropagation(); setOpen(true); }} title={`Take this ${NOUN[collection]} out of the case. It stays recoverable.`}><Archive />Remove</button>;
  return (
    <div className="mini-form" onClick={(e) => e.stopPropagation()} style={{ flexBasis: "100%" }}>
      <input autoFocus value={why} onChange={(e) => setWhy(e.target.value)} placeholder={`Why remove this ${NOUN[collection]}? (required, e.g. duplicate of …)`} onKeyDown={(e) => e.key === "Enter" && why.trim() && go()} />
      <div className="btn-row"><button className="btn sm danger" disabled={busy || !why.trim()} onClick={go}>Remove</button><button className="btn sm" onClick={() => setOpen(false)}>Cancel</button><span className="faint tiny">Recoverable from “Removed”.</span></div>
      <ErrorNote error={error} />
    </div>
  );
}

function RemovedRow({ collection, x }) {
  const ctx = useCase();
  const [hist, setHist] = useState(false);
  const { busy, error, run } = useAction();
  const r = x.removed;
  const into = r.mergedInto && ctx.events.find((e) => e.id === r.mergedInto);
  return (
    <li className="removed-row">
      <div className="removed-text">{itemLabel(collection, x)}</div>
      <div className="muted small">
        Removed by {r.by}{r.proposedBy ? ` on ${r.proposedBy}'s suggestion` : ""} · {fmtDate(r.at)}
        {into && <> · merged into “{into.title}”</>}
      </div>
      <div className="small">“{r.reason}”</div>
      <div className="btn-row">
        <button className="btn xs" disabled={busy} onClick={() => run(async () => { await api.post(`/api/cases/${ctx.c.id}/items/${collection}/${x.id}/restore`, {}); await ctx.reload(); })}><ArchiveRestore />Restore</button>
        <button className="btn xs ghost" onClick={() => setHist(true)}><HistoryIcon />History</button>
      </div>
      {r.mergedInto && <div className="faint tiny">Restoring brings this event back; its citations stay on the event it was merged into too.</div>}
      <ErrorNote error={error} />
      {hist && createPortal(<HistoryModal collection={collection} item={x} onClose={() => setHist(false)} />, document.body)}
    </li>
  );
}

// "Removed (n)" button for a view's toolbar; opens the recoverable list.
export function RemovedButton({ collection }) {
  const ctx = useCase();
  const [open, setOpen] = useState(false);
  const items = ctx.removed?.[collection] ?? [];
  if (!items.length) return null;
  return (
    <>
      <button className="btn sm ghost" onClick={() => setOpen(true)} title="Items taken out of the case. Nothing is deleted."><Archive />Removed ({items.length})</button>
      {open && createPortal(
        <Modal title={`Removed ${NOUN[collection]}s`} onClose={() => setOpen(false)} wide>
          <p className="muted small">These were taken out of the case with a recorded reason. They are not used by Nyaya, exports or counts. Restore one to bring it back.</p>
          <ul className="removed-list">{items.slice().sort((a, b) => String(b.removed.at).localeCompare(String(a.removed.at))).map((x) => <RemovedRow key={x.id} collection={collection} x={x} />)}</ul>
        </Modal>, document.body)}
    </>
  );
}

export function Avatar({ name }) {
  return <span className="avatar" aria-hidden>{initials(name)}</span>;
}

export const go = (caseId, tab = "overview") => {
  window.location.hash = caseId ? `#/case/${caseId}/${tab}` : "#/";
};

export function useTheme() {
  const [theme, setTheme] = useState(() => localStorage.getItem("nyaya.theme") || "light");
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("nyaya.theme", theme);
  }, [theme]);
  return [theme, () => setTheme((t) => (t === "dark" ? "light" : "dark"))];
}

// "Out of date" flag on work product whose source was withdrawn or replaced.
// A person re-checks the item and clears the flag; nothing is changed for them.
export function StaleNote({ item, collection, compact }) {
  const ctx = useCase();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  if (!item?.staleReasons?.length) return null;
  const clear = async (e) => {
    e.stopPropagation();
    setBusy(true);
    setErr(null);
    try {
      await api.post(`/api/stale/${collection}/${item.id}/clear`, {});
      await ctx.reload();
    } catch (x) {
      setErr(x.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={`stale-note ${compact ? "compact" : ""}`} role="status" onClick={(e) => e.stopPropagation()}>
      <CircleAlert aria-hidden />
      <div>
        <strong>Out of date.</strong> {item.staleReasons.map((r) => r.text).join(" ")}
        {err && <span className="stale-err"> {err}</span>}
      </div>
      <button className="btn xs" disabled={busy} onClick={clear} title="Record that a person re-checked this item">Mark re-checked</button>
    </div>
  );
}
