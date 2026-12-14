// Delta-lite: what happens to the case when evidence is withdrawn or replaced.
//
// Rules:
// - Nothing is deleted. A withdrawn source keeps its original file, passages
//   and history (legal holds and disclosure duties outlive a withdrawal).
// - Withdrawn sources stop being used by Nyaya's analysis.
// - Work product that cites a withdrawn source is not changed or re-decided
//   automatically. It is flagged "out of date" with the reason, for a person
//   to re-check. Reinstating the source removes the flags it caused.
import * as store from "./store.js";

const COLLECTIONS = {
  assertions: { label: "assertion", cites: (x) => x.support ?? [] },
  events: { label: "timeline event", cites: (x) => (x.supports ?? []).map((s) => s.passageId) },
  contradictions: { label: "contradiction", cites: (x) => [x.a, x.b] },
  disclosures: { label: "disclosure review item", cites: (x) => [x.passageId] },
};
export const STALE_COLLECTIONS = Object.keys(COLLECTIONS);

const liveSource = (passageId) => {
  const p = store.get("passages", passageId);
  const s = p && store.get("sources", p.sourceId);
  return s && s.status !== "retracted";
};

// Everything in the case that cites a passage from this source.
export function impactOf(source) {
  const own = new Set(store.all("passages", { sourceId: source.id }).map((p) => p.id));
  const out = {};
  for (const [col, def] of Object.entries(COLLECTIONS)) {
    out[col] = store.all(col, { caseId: source.caseId }).filter((x) => def.cites(x).some((id) => own.has(id)));
  }
  out.tables = store.all("tables", { caseId: source.caseId }).filter((t) => Object.keys(t.cells).some((k) => k.startsWith(`${source.id}::`)));
  out.messages = store.all("messages", { caseId: source.caseId }).filter((m) => (m.sentences ?? []).some((s) => (s.passageIds ?? []).some((id) => own.has(id))));
  return out;
}

export function impactSummary(impact) {
  return Object.fromEntries(Object.entries(impact).map(([k, v]) => [k, v.length]));
}

function reasonFor(col, item, source, replacement) {
  const def = COLLECTIONS[col];
  const cites = def.cites(item);
  const remaining = cites.filter((id) => store.get("passages", id)?.sourceId !== source.id && liveSource(id)).length;
  const what = replacement ? `${source.name} was replaced by ${replacement.name} (version ${replacement.version}).` : `${source.name} was withdrawn from the case.`;
  if (col === "contradictions") return `${what} One side of this comparison is no longer live evidence.`;
  if (col === "disclosures") return `${what} The disclosure question may still apply to the withdrawn material; an attorney should confirm.`;
  if (remaining === 0) return `${what} This ${def.label} has no remaining live source.`;
  return `${what} ${remaining} other citation${remaining === 1 ? "" : "s"} still support${remaining === 1 ? "s" : ""} this ${def.label}.`;
}

export function retractSource(source, who, reason, replacement = null) {
  const at = new Date().toISOString();
  store.update("sources", source.id, {
    status: "retracted",
    retracted: { at, by: who.name, role: who.role, reason, previousStatus: source.status, replacedBy: replacement?.id ?? null },
  });
  const impact = impactOf(source);
  for (const col of Object.keys(COLLECTIONS)) {
    for (const item of impact[col]) {
      const reasons = (item.staleReasons ?? []).filter((r) => r.sourceId !== source.id);
      reasons.push({ sourceId: source.id, at, text: reasonFor(col, item, source, replacement) });
      item.staleReasons = reasons;
    }
  }
  store.save();
  store.audit(source.caseId, who, replacement ? "source.replaced" : "source.retracted", source.id, { name: source.name, reason, replacedBy: replacement?.id ?? null, flagged: impactSummary(impact) });
  return impact;
}

export function reinstateSource(source, who) {
  if (source.status !== "retracted") throw Object.assign(new Error("Only a withdrawn source can be reinstated."), { status: 400 });
  const prev = source.retracted?.previousStatus ?? "processed";
  const impact = impactOf(source);
  for (const col of Object.keys(COLLECTIONS)) {
    for (const item of impact[col]) {
      item.staleReasons = (item.staleReasons ?? []).filter((r) => r.sourceId !== source.id);
      if (!item.staleReasons.length) delete item.staleReasons;
    }
  }
  const history = [...(source.retractionHistory ?? []), { ...source.retracted, reinstatedAt: new Date().toISOString(), reinstatedBy: who.name }];
  store.update("sources", source.id, { status: prev, retracted: null, retractionHistory: history });
  store.audit(source.caseId, who, "source.reinstated", source.id, { name: source.name, cleared: impactSummary(impact) });
  return impact;
}

export function clearStale(col, id, who, note = "") {
  if (!COLLECTIONS[col]) throw Object.assign(new Error("Unknown item type."), { status: 400 });
  const item = store.get(col, id);
  if (!item) throw Object.assign(new Error("Item not found."), { status: 404 });
  const cleared = item.staleReasons ?? [];
  delete item.staleReasons;
  store.save();
  store.audit(item.caseId, who, "stale.cleared", id, { type: COLLECTIONS[col].label, cleared: cleared.map((r) => r.text), note });
  return item;
}
