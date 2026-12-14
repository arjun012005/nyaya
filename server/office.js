// Each office's law settings (home state, Possible charges on/off), kept in
// the office record's settings, and each case's law: which jurisdiction
// applies, whether Nyaya holds that law, and warnings when the documents or
// the team's licences do not match.
import * as store from "./store.js";
import * as law from "./law.js";
import { isLawyer } from "./auth.js";

const DEFAULTS = { homeState: "CA", possibleCharges: true };
const err = (status, message) => Object.assign(new Error(message), { status, expose: true });

export function getOffice(officeId) {
  const o = officeId ? store.get("offices", officeId) : null;
  const s = o?.settings ?? {};
  return {
    officeId: o?.id ?? null,
    officeName: o?.name ?? "",
    homeState: law.isJurisdiction(s.homeState) ? s.homeState : DEFAULTS.homeState,
    possibleCharges: typeof s.possibleCharges === "boolean" ? s.possibleCharges : DEFAULTS.possibleCharges,
  };
}

// The law fields of an office-settings change, checked. Other fields are
// handled by the office settings route.
export function cleanLawSettings(patch = {}) {
  const next = {};
  if ("homeState" in patch) {
    if (!law.isJurisdiction(patch.homeState)) throw err(400, "homeState must be a state code such as CA, or US for a federal office");
    next.homeState = patch.homeState;
  }
  if ("possibleCharges" in patch) {
    if (typeof patch.possibleCharges !== "boolean") throw err(400, "possibleCharges must be true or false");
    next.possibleCharges = patch.possibleCharges;
  }
  return next;
}

// The jurisdiction whose law applies to a case: its own setting, else the office's.
export const caseState = (c) => (law.isJurisdiction(c?.lawState) ? c.lawState : getOffice(c?.officeId).homeState);

export function lawSource(code) {
  const st = law.libraryStatus(code);
  if (st.loaded) return { ...st, mode: st.full ? "stored" : "core" };
  const j = law.JURISDICTIONS.find((x) => x.code === code);
  return { code, name: law.jurisdictionName(code), loaded: false, mode: "live", site: j?.site ?? null };
}

export function caseLawStatus(c, passages) {
  const state = caseState(c);
  const warnings = [];
  // 1. Do the documents point to another state?
  const seen = law.documentJurisdictions(passages).filter((d) => d.code !== state && d.code !== "US");
  for (const d of seen) {
    warnings.push({ type: "documents_other_state", text: `${d.passages} passage${d.passages === 1 ? "" : "s"} in this case ${d.passages === 1 ? "refers" : "refer"} to ${d.name} law, but the case is set to ${law.jurisdictionName(state)}. Check the case's jurisdiction.`, passageId: d.example, state: d.code });
  }
  // 2. Is anyone on the team licensed where the case is?
  const users = store.all("users");
  const people = c.members?.length
    ? c.members.map((m) => users.find((u) => u.id === m.userId)).filter(Boolean).map((u) => ({ name: u.name, role: u.role, u }))
    : (c.team ?? []).map((t) => ({ name: t.name, role: t.role, u: users.find((x) => x.name.toLowerCase() === t.name.toLowerCase()) }));
  const team = people.map(({ name, role, u }) => ({ name, role, lawyer: isLawyer(u ?? { role }), licenses: u?.licenses ?? [] }));
  const lawyers = team.filter((t) => t.lawyer);
  const covers = (t) => (state === "US" ? t.licenses.length > 0 : t.licenses.includes(state));
  if (lawyers.length && !lawyers.some(covers)) {
    warnings.push({ type: "no_licensed_lawyer", text: state === "US" ? "No lawyer on this case team has a bar licence recorded. A federal case needs a lawyer licensed in at least one state." : `No lawyer on this case team has a ${law.jurisdictionName(state)} licence recorded.` });
  }
  // 3. Does Nyaya hold this state's law?
  const source = lawSource(state);
  if (!source.loaded) {
    warnings.push({ type: "no_library", text: `Nyaya does not store ${source.name} law yet. Legal answers look it up live from the official site${source.site ? ` (${source.site})` : ""} and say so; anything not found there is labelled unverified.` });
  }
  return {
    state,
    stateName: law.jurisdictionName(state),
    fromOffice: !law.isJurisdiction(c?.lawState),
    law: source,
    federal: lawSource("US"),
    checklists: Boolean(law.checklists(state)),
    team: team.map((t) => ({ ...t, licensedHere: t.lawyer ? covers(t) : null })),
    warnings,
  };
}
