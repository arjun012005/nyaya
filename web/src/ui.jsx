import React, { createContext, useContext, useEffect, useState } from "react";
import {
  CircleAlert, FileAudio, FileSpreadsheet, FileText, FileVideo, Gavel, Image, Info, Landmark, Mail,
  Mic, Pilcrow, ScrollText, Siren, X,
} from "lucide-react";

export const CaseCtx = createContext(null);
export const useCase = () => useContext(CaseCtx);

export const LABELS = {
  processed: "Processed", duplicate: "Duplicate", unsupported: "Not processed", failed: "Failed", empty: "No text", processing: "Processing",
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
  duplicate: "warn", flagged: "warn", disputed: "bad", needs_investigation: "warn", needs_supervisor: "warn", pending_review: "warn", open: "warn",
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

export function AiBadge({ mode, model }) {
  if (mode === "claude") return <Pill tone="ai">Claude · {model}</Pill>;
  return <Pill tone="muted" title="No Anthropic credentials. Deterministic retrieval and heuristics only.">Offline mode</Pill>;
}

export const initials = (name = "") => name.replace(/^(Officer|Det\.|Detective|Sgt\.|Dr\.|Mr\.|Ms\.|Mrs\.)\s+/i, "").split(/[ .]+/).filter(Boolean).map((x) => x[0]).slice(0, 2).join("").toUpperCase();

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
