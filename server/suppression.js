// Suppression checklist: where the record shows a stop, an arrest, a search,
// a statement by the defendant or an identification procedure, list the
// issue, the passages that raise it and the facts to confirm (found in the
// record or still to ask about). Deterministic and offline: it reads the
// case's own passages against the state's checklist (law/checklists/CA.json,
// "suppression"). A worklist for a lawyer, never a finding that evidence
// would or would not be suppressed.
//
// A person's decision on an item (checked, possible problem, not an issue)
// is kept on the case and survives every re-run; if new material raising the
// item arrives after the decision, the item says so.
import * as law from "./law.js";

export const DECISIONS = {
  open: "Not reviewed",
  checked: "Checked: no problem found",
  concern: "Possible problem: follow up",
  not_applicable: "Not an issue in this case",
};

const MAX_PASSAGES = 6;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// "People v. Desmond Okafor (fictional benchmark)" -> ["Okafor", "Desmond Okafor"]
export function defendantNames(caseRec) {
  const m = String(caseRec?.title ?? "").match(/\bv[s]?\.?\s+([^()\n,;]+?)(?:\s*[([,;]|\s+et al\b|$)/i);
  if (!m) return [];
  const full = m[1].trim().replace(/\s+/g, " ");
  if (!full || /^(?:the )?(?:state|people|united states|commonwealth)\b/i.test(full)) return [];
  const words = full.split(" ").filter((w) => /^[A-Z][\w'’-]+$/.test(w));
  const last = words.at(-1);
  return [...new Set([last, full].filter((x) => x && x.length > 2))];
}

function compile(patterns, names) {
  const who = names.length ? `(?:${names.map(esc).join("|")})` : null;
  const out = [];
  for (const p of patterns ?? []) {
    if (p.includes("{D}")) {
      if (!who) continue;
      out.push(new RegExp(p.replaceAll("{D}", `\\b${who}`), "i"));
    } else out.push(new RegExp(p, "i"));
  }
  return out;
}

const hits = (res, text) => res.reduce((n, re) => n + (re.test(text) ? 1 : 0), 0);

/**
 * caseRec: the case (title, lawState, suppression decisions).
 * passages: the case's live passages [{ id, sourceId, text }].
 * Returns { available, jurisdiction, about, items: [...] } or
 * { available: false, reason } when the state has no checklist yet.
 */
export function review({ caseRec, passages }, { withAll = false } = {}) {
  const state = caseRec?.lawState || "CA";
  const list = law.checklists(state);
  if (!list?.suppression?.length) {
    return { available: false, jurisdiction: state, reason: `Nyaya has a suppression checklist for California so far, not for ${law.jurisdictionName(state)}.`, items: [] };
  }
  const names = defendantNames(caseRec);
  const nameRe = names.length ? new RegExp(`\\b(?:${names.map(esc).join("|")})\\b`, "i") : null;
  const decisions = caseRec?.suppression ?? {};
  const raised = new Set();
  const items = [];
  for (const it of list.suppression) {
    const res = compile(it.match, names);
    const scored = [];
    for (const p of passages) {
      const n = hits(res, p.text);
      if (!n) continue;
      if (it.withDefendant && !(nameRe && nameRe.test(p.text))) continue;
      scored.push({ p, n });
    }
    const needs = (it.requires ?? []).every((id) => raised.has(id));
    const isRaised = scored.length > 0 && needs;
    if (isRaised) raised.add(it.id);
    // Strongest passages first, one source at a time so several documents show.
    scored.sort((a, b) => b.n - a.n);
    const picked = [];
    const seenSource = new Set();
    for (const s of scored) if (picked.length < MAX_PASSAGES && !seenSource.has(s.p.sourceId)) { picked.push(s.p.id); seenSource.add(s.p.sourceId); }
    for (const s of scored) if (picked.length < MAX_PASSAGES && !picked.includes(s.p.id)) picked.push(s.p.id);
    const facts = it.facts.map((f) => {
      const looks = compile(f.look, names);
      const found = looks.length ? passages.filter((p) => looks.some((re) => re.test(p.text))).slice(0, 3).map((p) => p.id) : [];
      return { text: f.text, found: found.length > 0, passageIds: found };
    });
    const d = decisions[it.id] ?? null;
    const newSince = d && isRaised ? scored.map((s) => s.p.id).filter((id) => !(d.passageIds ?? []).includes(id)) : [];
    items.push({
      id: it.id,
      name: it.name,
      basis: it.basis ?? "",
      why: it.why,
      law: it.law.filter((id) => law.lawPassage(id)),
      raised: isRaised,
      passageIds: isRaised ? picked : [],
      matched: isRaised ? scored.length : 0,
      facts: isRaised ? facts : [],
      decision: d ? { ...d, label: DECISIONS[d.status] ?? d.status } : null,
      newSinceDecision: newSince.length,
      ...(withAll ? { allPassageIds: isRaised ? scored.map((s) => s.p.id) : [] } : {}),
    });
  }
  return { available: true, jurisdiction: state, about: list.suppressionAbout, defendant: names[0] ?? null, items };
}

/** The passage ids that currently raise an item (kept with a decision). */
export function raisingPassages({ caseRec, passages }, itemId) {
  return review({ caseRec, passages }, { withAll: true }).items.find((x) => x.id === itemId)?.allPassageIds ?? [];
}

export function itemExists(state, itemId) {
  return Boolean(law.checklists(state || "CA")?.suppression?.some((x) => x.id === itemId));
}
