// Nyaya's law library: statutes Nyaya may cite, the "what must be proven"
// checklists built on them, retrieval for a question, and the citation check
// that blocks any legal citation Nyaya cannot verify.
//
// Libraries: <data>/law/<code>.json (built by `npm run law:build` from the
// official sources), else the small core library committed in law/core/.
// Federal law (US) is always available; a case also gets its own state's law.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DATA_DIR } from "./store.js";
import { tokenize } from "./search.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const LAW_DIR = path.resolve(here, "..", "law");

// Every jurisdiction a case can be set to. `site` is the state's official
// statutes website, used by live lookup for states without a stored library.
export const JURISDICTIONS = [
  ["US", "Federal", "uscode.house.gov"],
  ["AL", "Alabama", "alison.legislature.state.al.us"], ["AK", "Alaska", "akleg.gov"], ["AZ", "Arizona", "azleg.gov"], ["AR", "Arkansas", "arkleg.state.ar.us"],
  ["CA", "California", "leginfo.legislature.ca.gov"], ["CO", "Colorado", "leg.colorado.gov"], ["CT", "Connecticut", "cga.ct.gov"], ["DE", "Delaware", "delcode.delaware.gov"],
  ["DC", "District of Columbia", "code.dccouncil.gov"], ["FL", "Florida", "leg.state.fl.us"], ["GA", "Georgia", "legis.ga.gov"], ["HI", "Hawaii", "capitol.hawaii.gov"],
  ["ID", "Idaho", "legislature.idaho.gov"], ["IL", "Illinois", "ilga.gov"], ["IN", "Indiana", "iga.in.gov"], ["IA", "Iowa", "legis.iowa.gov"], ["KS", "Kansas", "ksrevisor.gov"],
  ["KY", "Kentucky", "legislature.ky.gov"], ["LA", "Louisiana", "legis.la.gov"], ["ME", "Maine", "legislature.maine.gov"], ["MD", "Maryland", "mgaleg.maryland.gov"],
  ["MA", "Massachusetts", "malegislature.gov"], ["MI", "Michigan", "legislature.mi.gov"], ["MN", "Minnesota", "revisor.mn.gov"], ["MS", "Mississippi", "legislature.ms.gov"],
  ["MO", "Missouri", "revisor.mo.gov"], ["MT", "Montana", "leg.mt.gov"], ["NE", "Nebraska", "nebraskalegislature.gov"], ["NV", "Nevada", "leg.state.nv.us"],
  ["NH", "New Hampshire", "gencourt.state.nh.us"], ["NJ", "New Jersey", "pub.njleg.gov"], ["NM", "New Mexico", "nmonesource.com"], ["NY", "New York", "nysenate.gov"],
  ["NC", "North Carolina", "ncleg.gov"], ["ND", "North Dakota", "ndlegis.gov"], ["OH", "Ohio", "codes.ohio.gov"], ["OK", "Oklahoma", "oksenate.gov"], ["OR", "Oregon", "oregonlegislature.gov"],
  ["PA", "Pennsylvania", "palegis.us"], ["RI", "Rhode Island", "rilegislature.gov"], ["SC", "South Carolina", "scstatehouse.gov"], ["SD", "South Dakota", "sdlegislature.gov"],
  ["TN", "Tennessee", "capitol.tn.gov"], ["TX", "Texas", "statutes.capitol.texas.gov"], ["UT", "Utah", "le.utah.gov"], ["VT", "Vermont", "legislature.vermont.gov"],
  ["VA", "Virginia", "law.lis.virginia.gov"], ["WA", "Washington", "app.leg.wa.gov"], ["WV", "West Virginia", "code.wvlegislature.gov"], ["WI", "Wisconsin", "docs.legis.wisconsin.gov"],
  ["WY", "Wyoming", "wyoleg.gov"],
].map(([code, name, site]) => ({ code, name, site }));
const J_BY_CODE = Object.fromEntries(JURISDICTIONS.map((j) => [j.code, j]));
export const jurisdictionName = (code) => J_BY_CODE[code]?.name ?? code ?? "";
export const isJurisdiction = (code) => Boolean(J_BY_CODE[code]);

const CA_SHORT = { PEN: "Pen. Code", VEH: "Veh. Code", EVID: "Evid. Code" };
function citationOf(jur, sec) {
  if (jur === "US") return `${sec.code} U.S.C. § ${sec.num}`;
  if (jur === "CA") return `Cal. ${CA_SHORT[sec.code] ?? sec.code} § ${sec.num}`;
  return `${jur} ${sec.code} § ${sec.num}`;
}

// ---------------------------------------------------------------------------
// Loading and indexing

const libs = new Map();

function readLibrary(code) {
  for (const [file, full] of [[path.join(DATA_DIR, "law", `${code}.json`), true], [path.join(LAW_DIR, "core", `${code}.json`), false]]) {
    if (!fs.existsSync(file)) continue;
    try {
      return { raw: JSON.parse(fs.readFileSync(file, "utf8")), full, file };
    } catch (err) {
      console.error(`law library ${file}: ${err.message}`);
    }
  }
  return null;
}

export function library(code) {
  if (libs.has(code)) return libs.get(code);
  const found = readLibrary(code);
  if (!found) {
    libs.set(code, null);
    return null;
  }
  const { raw, full } = found;
  const passages = [];
  const byKey = new Map();
  for (const sec of raw.sections) {
    const citation = citationOf(code, sec);
    const ids = sec.text.map((text, i) => {
      const p = { id: `LAW-${code}-${sec.key}.p${i + 1}`, jurisdiction: code, sectionKey: sec.key, code: sec.code, num: sec.num, citation, heading: sec.heading || sec.group || "", text, url: sec.url };
      passages.push(p);
      return p.id;
    });
    byKey.set(sec.key, { ...sec, citation, passageIds: ids });
  }
  const lib = { code, name: jurisdictionName(code), full, source: raw.source, codes: raw.codes, sections: byKey, passages, byId: new Map(passages.map((p) => [p.id, p])), index: null };
  libs.set(code, lib);
  return lib;
}

// Inverted BM25 index, built on first search (a full state code is tens of
// thousands of passages, so the per-call scan used for case records is too slow).
function indexOf(lib) {
  if (lib.index) return lib.index;
  const post = new Map();
  const lens = new Float64Array(lib.passages.length);
  lib.passages.forEach((p, i) => {
    const toks = tokenize(`${p.heading} ${p.text}`);
    lens[i] = toks.length;
    const tf = new Map();
    for (const t of toks) tf.set(t, (tf.get(t) ?? 0) + 1);
    for (const [t, f] of tf) {
      let l = post.get(t);
      if (!l) post.set(t, (l = []));
      l.push(i, f);
    }
  });
  const avg = lens.reduce((s, x) => s + x, 0) / (lens.length || 1);
  lib.index = { post, lens, avg };
  return lib.index;
}

// BM25 score of every passage in `lib` that shares a term with `terms`
// (passage index -> score). `only`, if given, limits scoring to those indexes.
function scorePassages(lib, terms, only = null) {
  const { post, lens, avg } = indexOf(lib);
  const N = lib.passages.length;
  const score = new Map();
  for (const t of terms) {
    const l = post.get(t);
    if (!l) continue;
    const df = l.length / 2;
    const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
    for (let j = 0; j < l.length; j += 2) {
      const i = l[j];
      if (only && !only.has(i)) continue;
      const f = l[j + 1];
      score.set(i, (score.get(i) ?? 0) + idf * ((f * 2.4) / (f + 1.4 * (0.25 + (0.75 * lens[i]) / avg))));
    }
  }
  return score;
}

export function searchLaw(codes, query, k = 10) {
  const q = [...new Set(tokenize(query))];
  const out = [];
  for (const code of codes) {
    const lib = library(code);
    if (!lib || !q.length) continue;
    for (const [i, s] of scorePassages(lib, q)) out.push({ passage: lib.passages[i], score: s });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, k);
}

// Search for a question, re-ranked by the case facts. Only passages that match
// the question itself are candidates; the facts can lift one candidate over
// another by at most FACT_WEIGHT of the best question score, so they refine the
// ranking without pulling in law the question is not about.
const FACT_WEIGHT = 0.5;
export function searchQuestion(codes, query, facts, k = 10) {
  const q = [...new Set(tokenize(query))];
  const x = [...new Set(tokenize(facts))].filter((t) => !q.includes(t));
  const out = [];
  for (const code of codes) {
    const lib = library(code);
    if (!lib || !q.length) continue;
    for (const [i, s] of scorePassages(lib, q)) out.push({ lib, i, q: s, passage: lib.passages[i], score: s });
  }
  if (!out.length) return [];
  if (x.length) {
    const topQ = Math.max(...out.map((h) => h.q));
    const byLib = new Map();
    for (const h of out) {
      if (!byLib.has(h.lib)) byLib.set(h.lib, new Set());
      byLib.get(h.lib).add(h.i);
    }
    const xs = new Map([...byLib].map(([lib, only]) => [lib, scorePassages(lib, x, only)]));
    const topX = Math.max(0, ...[...xs.values()].flatMap((m) => [...m.values()]));
    if (topX > 0) for (const h of out) h.score = h.q + (FACT_WEIGHT * topQ * (xs.get(h.lib).get(h.i) ?? 0)) / topX;
  }
  return out.sort((a, b) => b.score - a.score).slice(0, k);
}

// Words that say a question is legal but do not say what it is about: left in
// the search query they match every short passage that mentions "the Penal
// Code" (a battery question found burglary's § 460(c) that way).
const QUERY_NOISE = /\b(?:(?:penal|vehicle|evidence)\s+code|code|statutes?|sections?|laws?|california|definitions?|define[sd]?|meaning|means?|elements?|requires?|required|must|proven|prove|what|whats|how)\b/gi;
const searchQuery = (text) => String(text ?? "").replace(QUERY_NOISE, " ");

export function lawPassage(id) {
  const m = String(id).match(/^LAW-([A-Z]{2})-/);
  return m ? library(m[1])?.byId.get(id) ?? null : null;
}

export function libraryStatus(code) {
  const lib = library(code);
  if (!lib) return { code, name: jurisdictionName(code), loaded: false };
  return { code, name: lib.name, loaded: true, full: lib.full, sections: lib.sections.size, source: lib.source };
}

// ---------------------------------------------------------------------------
// Checklists: what must be proven, per offense

const checklistCache = new Map();
export function checklists(code) {
  if (checklistCache.has(code)) return checklistCache.get(code);
  const file = path.join(LAW_DIR, "checklists", `${code}.json`);
  if (!fs.existsSync(file)) {
    checklistCache.set(code, null);
    return null;
  }
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  const resolve = (refs) => (refs ?? []).map((r) => `LAW-${code}-${r}`);
  const list = {
    jurisdiction: code,
    about: raw.about,
    reviewed: typeof raw.reviewed === "object" && raw.reviewed ? `${raw.reviewed.by}${raw.reviewed.on ? `, ${raw.reviewed.on}` : ""}` : (raw.reviewed ?? ""),
    offenses: raw.offenses.map((o) => ({ ...o, elements: o.elements.map((e) => ({ ...e, law: resolve(e.law) })), degrees: (o.degrees ?? []).map((d) => ({ ...d, law: resolve(d.law) })), notes: (o.notes ?? []).map((n) => ({ ...n, law: resolve(n.law) })) })),
    enhancements: (raw.enhancements ?? []).map((e) => ({ ...e, law: resolve(e.law) })),
    evidenceRules: (raw.evidenceRules ?? []).map((e) => ({ ...e, law: resolve(e.law) })),
    suppressionAbout: raw.suppressionAbout ?? "",
    suppression: (raw.suppression ?? []).map((x) => ({ ...x, law: resolve(x.law) })),
  };
  checklistCache.set(code, list);
  return list;
}

// Every law reference in a checklist must resolve to a stored passage.
export function checklistProblems(code) {
  const list = checklists(code);
  if (!list) return [];
  const bad = [];
  const each = (where, refs) => refs.forEach((id) => { if (!lawPassage(id)) bad.push(`${where}: ${id}`); });
  for (const o of list.offenses) {
    o.elements.forEach((e) => each(`${o.id}.${e.id}`, e.law));
    o.degrees.forEach((d) => each(`${o.id} ${d.label}`, d.law));
    o.notes.forEach((n, i) => each(`${o.id} note ${i + 1}`, n.law));
  }
  list.enhancements.forEach((e) => each(e.id, e.law));
  list.evidenceRules.forEach((e) => each(e.id, e.law));
  list.suppression.forEach((x) => each(x.id, x.law));
  return bad;
}

// ---------------------------------------------------------------------------
// Which law to show Claude for a question

const LEGAL_RE = /\b(charges?|charg(?:ed|ing)|statutes?|laws?|legal(?:ly)?|elements?|prove|proof|offen[cs]es?|felony|misdemeanor|violat\w*|penal|vehicle code|evidence code|code|section|subdivision|hearsay|admissib\w*|inadmissib\w*|suppress\w*|miranda|fourth amendment|search warrant|defen[cs]es?|self-defense|enhancement|sentenc\w*|lesser|degree|jury instruction|calcrim|u\.s\.c|possible charges|spontaneous statements?|excited utterance|prior inconsistent|exceptions?|(?:hearsay )?rule|statute of limitations|probable cause|(?:can|could|may) (?:we|i|the (?:prosecution|people|defen[cs]e)) (?:use|introduce|admit|offer|charge)|(?:be )?(?:used|admitted|allowed) (?:in court|at trial|as evidence))\b|§/i;
// Offense names count only when the question is about the offense itself
// ("is this burglary?", "what crime"), not a fact question that names it
// ("what weapon was used in the robbery?").
const OFFENSE = String.raw`(?:burglary|robbery|assault|battery|theft|larceny|dui|dwi|domestic violence|dissuad\w*|criminal threats?|resisting|receiving stolen property|crimes?)`;
const OFFENSE_Q = new RegExp(String.raw`\b(?:what|which) (?:crimes?|offen[cs]es?)\b|\b(?:(?:is|was|were|are) (?:this|that|it|these|those|there|he|she|they)|counts? as|qualif\w* as|amounts? to|constitutes?|commit(?:ted)?|guilty of|define[sd]?|definition of|meaning of)\b[^?.]{0,40}\b${OFFENSE}\b|\b${OFFENSE}\b[^?.]{0,25}\b(?:require[sd]?|mean[st]?|defined)\b`, "i");
export const isLegalQuestion = (q) => LEGAL_RE.test(String(q ?? "")) || OFFENSE_Q.test(String(q ?? ""));

// Explicit references in a question: "PC 459", "Penal Code section 273.5",
// "18 U.S.C. 2113", "§ 23152".
function explicitSections(text, codes) {
  const out = [];
  const add = (jur, key) => {
    const sec = library(jur)?.sections.get(key);
    if (sec) out.push(...sec.passageIds.slice(0, 8));
  };
  for (const c of findCitations(text)) {
    if (c.kind !== "statute") continue;
    for (const { jur, key } of c.candidates) {
      if (jur && codes.includes(jur)) add(jur, key);
      else if (!jur) for (const code of codes) for (const k of library(code)?.sections.keys() ?? []) if (k.endsWith(`-${key}`)) add(code, k);
    }
  }
  return out;
}

export function lawForQuestion({ question, jurisdiction, extraText = "", limit = 18 }) {
  const codes = [...new Set([jurisdiction, "US"].filter((c) => c && library(c)))];
  if (!codes.length) return [];
  const picked = new Map();
  const take = (id, cap = limit) => {
    const p = lawPassage(id);
    if (p && !picked.has(id) && picked.size < Math.min(cap, limit)) picked.set(id, p);
  };
  for (const id of explicitSections(question, codes)) take(id);
  const low = (s) => String(s ?? "").toLowerCase().replace(/[‘’]/g, "'");
  const qText = low(question);
  const xText = low(extraText);
  const all = `${qText} ${xText}`;
  const hits = (keywords, text) => (keywords ?? []).filter((k) => new RegExp(`\\b${low(k).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(text)).length;
  const list = jurisdiction ? checklists(jurisdiction) : null;
  // Offenses the question names come first, the one it names most strongly
  // leading. The case facts (extraText) choose offenses only when the question
  // names none ("is that first degree?"), and then rank below it.
  const matched = (list?.offenses ?? []).map((o, i) => ({ o, i, inQ: hits(o.keywords, qText), inX: hits(o.keywords, xText) }));
  const named = matched.some((m) => m.inQ) ? matched.filter((m) => m.inQ) : matched.filter((m) => m.inX);
  named.sort((a, b) => b.inQ - a.inQ || b.inX - a.inX || a.i - b.i);
  const grading = /\b(degree|first|second|grade|felony|misdemeanor|wobbler|grand|petty|petit|aggravated|punish\w*)\b/.test(qText);
  for (const { o } of named) {
    o.elements.forEach((e) => e.law.forEach((id) => take(id, picked.size < 10 ? limit : 10)));
    // "first-degree", "felony or misdemeanor", "grand theft": bring the
    // sections that grade the offense too. A degree with its own keywords
    // ("serious bodily injury", "residential") also comes in when the question
    // or the facts mention it.
    for (const d of o.degrees ?? []) if (grading || hits(d.keywords, all)) d.law.forEach((id) => take(id, 14));
  }
  const evidence = /\b(hearsay|admissib\w*|inadmissib\w*|excited utterance|spontaneous|inconsistent statement|prior (?:act|domestic|incident)s?)\b/i.test(question);
  if (evidence) {
    const cap = picked.size + 6;
    for (const r of list?.evidenceRules ?? []) {
      const wanted = /hearsay|admissib|spontaneous|excited/i.test(question) ? /HEARSAY|SPONTANEOUS|INCONSISTENT|DV-STATEMENT/.test(r.id) : true;
      if (wanted) r.law.forEach((id) => take(id, cap));
    }
  }
  // Search state law first; federal only when it scores well or is named.
  const federal = /\bfederal|u\.s\.c|united states|title 18\b/i.test(question);
  // A search hit brings its section's opening subdivision (the main rule) too.
  const fromSearch = (hits) => {
    const top = hits[0]?.score ?? 0;
    for (const h of hits) {
      if (h.score < top * 0.6) break;
      const first = library(h.passage.jurisdiction)?.sections.get(h.passage.sectionKey)?.passageIds[0];
      if (first) take(first);
      take(h.passage.id);
    }
  };
  const query = searchQuery(question);
  const facts = searchQuery(extraText);
  fromSearch(searchQuestion(codes.filter((c) => c !== "US"), query, facts, 4));
  if (federal || codes.length === 1) fromSearch(searchQuestion(["US"], query, facts, 4));
  return [...picked.values()];
}

export function renderLawLibrary(passages, jurisdiction) {
  if (!passages.length) return "";
  const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const srcs = [...new Set(passages.map((p) => p.jurisdiction))].map((c) => {
    const st = libraryStatus(c);
    return `${st.name}: ${st.source?.currentThrough ?? "unknown currency"}`;
  });
  const lines = passages.map((p) => `<law id="${esc(p.id)}" citation="${esc(p.citation)}" heading="${esc(p.heading)}">${esc(p.text)}</law>`);
  return `<law_library case_jurisdiction="${esc(jurisdictionName(jurisdiction))}" currency="${esc(srcs.join("; "))}">\n${lines.join("\n")}\n</law_library>`;
}

// A citation typed by a person ("Penal Code 459", "PC 245(a)(1)", "Veh. Code
// § 23152(b)") -> law passages in the stored libraries. A subdivision picks
// the paragraph that starts with it; otherwise the section's first paragraph.
// Text that is not a citation falls back to a search of the law text.
export function resolveCitation(text, codes, k = 6) {
  const out = [];
  const add = (p) => { if (p && !out.some((x) => x.id === p.id)) out.push(p); };
  for (const c of findCitations(text)) {
    if (c.kind !== "statute" || c.other) continue;
    const sub = (c.raw.match(/\(([a-z0-9]{1,4})\)/i) ?? [])[1];
    for (const cand of c.candidates) {
      const jurs = cand.jur ? [cand.jur] : codes;
      for (const j of jurs) {
        const lib = library(j);
        if (!lib) continue;
        const keys = cand.jur ? [cand.key] : [...lib.sections.keys()].filter((key) => key.endsWith(`-${cand.key}`));
        for (const key of keys) {
          const sec = lib.sections.get(key);
          if (!sec) continue;
          const paras = sec.passageIds.map((id) => lib.byId.get(id));
          add((sub && paras.find((p) => p.text.trim().toLowerCase().startsWith(`(${sub.toLowerCase()})`))) || paras[0]);
        }
      }
    }
  }
  if (!out.length) for (const r of searchLaw(codes, text, k)) add(r.passage);
  return out.slice(0, k).map((p) => ({ id: p.id, citation: p.citation, heading: p.heading, text: p.text.slice(0, 300) }));
}

export function lawRefs(ids) {
  const out = {};
  for (const id of ids) {
    const p = lawPassage(id);
    if (p) out[id] = { citation: p.citation, heading: p.heading, text: p.text, url: p.url, jurisdiction: p.jurisdiction, currentThrough: libraryStatus(p.jurisdiction).source?.currentThrough ?? "" };
  }
  return out;
}

// ---------------------------------------------------------------------------
// Citation check. Anything shaped like a legal citation in Nyaya's own words
// must be verifiable: a statute section in a stored library, or text that
// appears in a passage the sentence cites. Everything else is removed.

const CA_CODE_NAMES = [
  [/^(?:penal|pen\.?|pc)$/i, "PEN"],
  [/^(?:vehicle|veh\.?|vc)$/i, "VEH"],
  [/^(?:evidence|evid\.?|ec)$/i, "EVID"],
];
const caCode = (word) => CA_CODE_NAMES.find(([re]) => re.test(word.replace(/\s+code$/i, "").trim()))?.[1] ?? null;
const NUM = String.raw`(\d+(?:\.\d+)*[a-z]?)((?:\s?\([a-z0-9]{1,4}\))*)`;
const REPORTER = String.raw`(?:U\.\s?S\.|S\.\s?Ct\.|L\.\s?Ed\.(?:\s?2d)?|F\.(?:\s?(?:2d|3d|4th))?|F\.\s?Supp\.(?:\s?(?:2d|3d))?|F\.\s?App'x|Cal\.(?:\s?(?:2d|3d|4th|5th))?|Cal\.\s?App\.(?:\s?(?:2d|3d|4th|5th))?|Cal\.\s?Rptr\.(?:\s?(?:2d|3d))?|P\.(?:\s?(?:2d|3d))?|N\.E\.(?:\s?(?:2d|3d))?|N\.W\.(?:\s?2d)?|S\.E\.(?:\s?2d)?|S\.W\.(?:\s?(?:2d|3d))?|So\.(?:\s?(?:2d|3d))?|A\.(?:\s?(?:2d|3d))?|N\.Y\.S\.(?:\s?(?:2d|3d))?)`;

const STATE_ABBR = "Ala|Alaska|Ariz|Ark|Colo|Conn|Del|D\\.C|Fla|Ga|Haw|Idaho|Ill|Ind|Iowa|Kan|Ky|La|Me|Md|Mass|Mich|Minn|Miss|Mo|Mont|Neb|Nev|N\\.H|N\\.J|N\\.M|N\\.Y|N\\.C|N\\.D|Ohio|Okla|Or|Pa|R\\.I|S\\.C|S\\.D|Tenn|Tex|Utah|Vt|Va|Wash|W\\.\\s?Va|Wis|Wyo";
const OTHER_STATE = `(?:${JURISDICTIONS.filter((j) => !["US", "CA"].includes(j.code)).map((j) => j.name.replace(/ /g, "\\s")).join("|")}|(?:${STATE_ABBR})\\.?)`;

const PATTERNS = [
  // Other states' codes first, so "Texas Penal Code § 30.02" is not read as California's.
  { re: new RegExp(String.raw`\b${OTHER_STATE}\s+(?:Penal|Criminal|Crim\.|Vehicle|Veh\.|Transportation|Transp\.|Evidence|Evid\.|Revised|Rev\.|Compiled|Comp\.|General|Gen\.)?\s*(?:Code|Law|Laws|Procedure|Statutes?|Stat\.)(?:\s+Ann\.)?\s*(?:§+|sec(?:tion|\.))?\s*\d+[\d.:/-]*(?:\s?\([a-z0-9]{1,4}\))*`, "gi"), kind: "statute", map: () => [], other: true },
  { re: /\b\d{1,4}\s+ILCS\s+\d+\/[\d.-]+/g, kind: "statute", map: () => [], other: true },
  // 18 U.S.C. § 2113(a)
  { re: new RegExp(String.raw`\b(\d{1,2})\s*U\.?\s?S\.?\s?C\.?(?:\s?A\.?)?\s*(?:§+\s*|sec(?:tion|\.)\s*)?(\d+[a-z]?(?:-\d+)?)((?:\s?\([a-z0-9]{1,4}\))*)`, "gi"), kind: "statute", map: (m) => [{ jur: "US", key: `${m[1]}-${m[2]}` }] },
  // Penal Code section 459 / Cal. Pen. Code § 273.5(a) / Vehicle Code § 23152(b)
  { re: new RegExp(String.raw`\b(?:Cal(?:ifornia|\.)?\s+)?(Penal|Pen\.|Vehicle|Veh\.|Evidence|Evid\.)\s+Code\s*,?\s*(?:§+\s*|sec(?:tion|\.)\s*|s\.\s*)?${NUM}`, "gi"), kind: "statute", map: (m) => [{ jur: "CA", key: `${caCode(m[1])}-${m[2]}` }] },
  // section 459 of the Penal Code
  { re: new RegExp(String.raw`\bsections?\s+${NUM}\s+of\s+the\s+(?:California\s+)?(Penal|Vehicle|Evidence)\s+Code`, "gi"), kind: "statute", map: (m) => [{ jur: "CA", key: `${caCode(m[3])}-${m[1]}` }] },
  // PC 459, VC 23152(a), PC § 245
  { re: new RegExp(String.raw`\b(PC|VC|EC)\s*§?\s*${NUM}`, "g"), kind: "statute", map: (m) => [{ jur: "CA", key: `${caCode(m[1])}-${m[2]}` }] },
  // Bare § 459 / section 273.5(a)
  { re: new RegExp(String.raw`(?:§+\s*|\bsections?\s+)${NUM}`, "gi"), kind: "statute", bare: true, map: (m) => [{ key: m[1] }] },
  // Jury instructions
  { re: /\b(?:CALCRIM|CALJIC|CACI)\s*(?:No\.?\s*)?\d{1,4}(?:\.\d+)?/gi, kind: "jury" },
  // Case law: People v. Smith; 12 Cal.4th 34; 384 U.S. 436
  { re: /\b(?:People|State|United States|Commonwealth|In re|Ex parte|[A-Z][A-Za-z'’.-]+(?:\s(?:of\s)?[A-Z][A-Za-z'’.-]+){0,3})\s+v\.\s+[A-Z][A-Za-z'’.-]+(?:\s[A-Z][A-Za-z'’.-]+){0,3}/g, kind: "case" },
  { re: new RegExp(String.raw`\b\d{1,4}\s+${REPORTER}\s+\d{1,5}\b`, "g"), kind: "case" },
];

export function findCitations(text) {
  const s = String(text ?? "");
  const found = [];
  const covered = [];
  const overlaps = (a, b) => covered.some(([x, y]) => a < y && b > x);
  for (const p of PATTERNS) {
    p.re.lastIndex = 0;
    let m;
    while ((m = p.re.exec(s))) {
      const start = m.index;
      const end = start + m[0].length;
      if (overlaps(start, end)) continue;
      covered.push([start, end]);
      let raw = m[0];
      let from = start;
      // "See People v. Gauze": the lead-in word is not part of the citation.
      const lead = p.kind === "case" ? raw.match(/^(?:(?:See|Cf\.?|In|Under|Per|As|And|But|Like|Citing|Following)\s+)+(?=\S)/) : null;
      if (lead && !/^In re\b/.test(raw)) { raw = raw.slice(lead[0].length); from += lead[0].length; }
      found.push({ raw: raw.trim(), start: from, end, kind: p.kind, other: Boolean(p.other), bare: Boolean(p.bare), candidates: p.map ? p.map(m) : [] });
    }
  }
  return found.sort((a, b) => a.start - b.start);
}

const norm = (t) => String(t ?? "").toLowerCase().replace(/[\s.,;:()§'’"“”-]+/g, " ").trim();

// Does a stored library (or a live-verified section) hold this citation?
function statuteVerified(c, { codes, live = [] }) {
  if (c.other) return live.some((l) => norm(l.citation).includes(norm(c.raw)) || norm(c.raw).includes(norm(l.citation)));
  for (const cand of c.candidates) {
    if (c.bare) {
      for (const code of codes) {
        const lib = library(code);
        if (!lib) continue;
        for (const k of lib.sections.keys()) if (k.endsWith(`-${cand.key}`) || k.endsWith(`-${cand.key}~2`)) return true;
      }
    } else if (codes.includes(cand.jur) && library(cand.jur)?.sections.has(cand.key.replace(/^null-/, ""))) return true;
  }
  return false;
}

// sentences: [{ text, kind, passageIds }]. citedText(ids) returns the text of
// the passages a sentence cites (case or law). Returns the sentences with any
// unverifiable citation replaced, and the list of what was removed.
export function checkCitations(sentences, { jurisdiction, citedText, juryRefs = [], live = [] }) {
  const codes = [...new Set([jurisdiction, "US"].filter(Boolean))];
  const jury = new Set(juryRefs.map(norm));
  const removed = [];
  const out = sentences.map((s) => {
    const cites = findCitations(s.text);
    if (!cites.length) return s;
    const support = norm(citedText(s.passageIds ?? []));
    let text = s.text;
    const blocked = [];
    for (const c of [...cites].reverse()) {
      let ok = support.includes(norm(c.raw));
      if (!ok && c.kind === "statute") ok = statuteVerified(c, { codes, live });
      if (!ok && c.kind === "jury") ok = jury.has(norm(c.raw).replace(/\bno\b\s*/, "")) || jury.has(norm(c.raw));
      if (ok) continue;
      blocked.unshift(c.raw);
      text = `${text.slice(0, c.start)}[citation removed: not verified]${text.slice(c.end)}`;
    }
    if (!blocked.length) return s;
    removed.push(...blocked);
    return { ...s, text, blockedCitations: blocked };
  });
  return { sentences: out, removed };
}

// ---------------------------------------------------------------------------
// Which jurisdictions do the documents themselves point to?

const STATE_HINTS = JURISDICTIONS.filter((j) => j.code !== "US").map((j) => ({ code: j.code, re: new RegExp(String.raw`\b${j.name.replace(/ /g, "\\s+")}\s+(?:Penal|Vehicle|Criminal|Evidence|Revised|Compiled|General|Code|Statutes?|Stat\.|Law|Highway\s+Patrol|State\s+Police|Department\s+of\s+(?:Justice|Public\s+Safety|Motor\s+Vehicles))`, "i") }));
const ABBREV_HINTS = [
  ["CA", /\b(?:PC|VC)\s*§?\s*\d{2,5}\b|\bCal\.\s?(?:Pen|Veh|Evid)\.|\bCHP\b|\bCALCRIM\b/],
  ["TX", /\bTex\.\s?(?:Penal|Transp|Code)|\bTexas DPS\b/i],
  ["NY", /\bN\.Y\.\s?(?:Penal|Veh|C\.P\.L)|\bNYPD\b/],
  ["FL", /\bFla\.\s?Stat\./],
  ["IL", /\bILCS\b/],
];
export function documentJurisdictions(passages) {
  const counts = {};
  const example = {};
  for (const p of passages) {
    const hits = new Set();
    for (const h of STATE_HINTS) if (h.re.test(p.text)) hits.add(h.code);
    for (const [code, re] of ABBREV_HINTS) if (re.test(p.text)) hits.add(code);
    for (const c of hits) {
      counts[c] = (counts[c] ?? 0) + 1;
      example[c] ??= p.id;
    }
  }
  return Object.entries(counts).map(([code, n]) => ({ code, name: jurisdictionName(code), passages: n, example: example[code] })).sort((a, b) => b.passages - a.passages);
}

export function resetLawCache() {
  libs.clear();
  checklistCache.clear();
}
