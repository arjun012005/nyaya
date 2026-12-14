// Work product: drafts built from the reviewed case record.
//
// A section body is plain text. A citation to the record is the token
// [[SRC-xxxxxxxx.p004]] placed with the sentence it supports. A statute from
// the law library is cited the same way with its law passage ID
// ([[LAW-CA-PEN-459.p1]]) and is checked against the library, not the record. Placeholders mark
// what a person still has to supply: [AUTHORITY NEEDED: ...], [ATTORNEY TO
// COMPLETE: ...], [GAP: ...], [OPEN QUESTION: ...].
//
// Everything here is pure and deterministic so it can be unit tested and run
// in offline mode.
import crypto from "node:crypto";
import { search } from "./search.js";
import * as law from "./law.js";

export const CITE_RE = /\[\[([A-Za-z0-9][A-Za-z0-9._-]*)\]\]/g;
export const PLACEHOLDER_RE = /\[(AUTHORITY NEEDED|ATTORNEY TO COMPLETE|GAP|OPEN QUESTION)(?::[^\]]*)?\]/g;
// Patterns that look like legal authority (reporters, codes, sections, "X v. Y").
// Nyaya cannot verify these yet, so the cite check flags them for a human.
export const LEGAL_RE = /\b\d+\s+(?:U\.\s?S\.|S\.\s?Ct\.|L\.\s?Ed\.(?:\s?2d)?|F\.(?:\s?(?:2d|3d|4th))?|F\.\s?Supp\.(?:\s?(?:2d|3d))?|Cal\.(?:\s?App\.)?(?:\s?\d(?:d|th))?|P\.(?:\s?(?:2d|3d))?|N\.E\.(?:\s?(?:2d|3d))?|N\.W\.(?:\s?2d)?|S\.E\.(?:\s?2d)?|S\.W\.(?:\s?(?:2d|3d))?|So\.(?:\s?(?:2d|3d))?|A\.(?:\s?(?:2d|3d))?)\s*\d+|§|\bU\.S\.C\.|\bC\.F\.R\.|\b(?:Penal|Evidence|Civil|Labor|Government|Vehicle|Business and Professions)\s+Code\b|\b[A-Z][A-Za-z'.-]+\s+v\.\s+[A-Z]/;

export const LIMITS = { sections: 80, heading: 200, body: 100_000, title: 200 };

export const sectionId = () => `S-${crypto.randomBytes(3).toString("hex")}`;
export const cite = (ids) => ids.map((id) => `[[${id}]]`).join(" ");

const REVIEWED = new Set(["accepted", "edited"]);
const docName = (s) => (s?.name ?? "the record").replace(/\.(txt|eml|pdf|docx|md)$/i, "");
const CX_LABEL = {
  direct_conflict: "Direct conflict", changed_recollection: "Changed recollection", omission: "Omission", ambiguity: "Ambiguity",
  different_vantage_point: "Different vantage point", non_comparable_time: "Non-comparable time",
};

// ---------------------------------------------------------------------------
// Templates
//
// A template is a list of sections. Each section says how its first draft is
// filled:
//   fill "record"   — assembled from the reviewed case record by a builder
//                     (offline), or written by Claude from that material.
//   fill "attorney" — left as an [ATTORNEY TO COMPLETE] placeholder.
//   fill "fixed"    — office-approved wording, copied verbatim and locked.
// Built-in sections are written compactly as [heading, guide, builder]; a
// builder of "ph:..." means attorney, "auth:..." an authority placeholder.

export const BUILDERS = {
  facts: "All reviewed facts, by who asserts them",
  relevant_facts: "Reviewed facts most relevant to the instructions",
  chronology: "Timeline events, times as each source states them",
  disputed_times: "Disputed times and sequences",
  conflicts: "Conflicts between sources",
  issues: "Elements / issues with supporting material and gaps",
  contrary: "Contrary material and open conflicts",
  open: "Open questions, gaps and missing material",
  tables: "Reviewed answers from review tables",
  disclosure_items: "Items an attorney decided to disclose",
  disclosure_status: "Disclosure queue status (no determinations)",
  deadlines: "Upcoming dates and deadlines",
  auto: "Written by Claude from the instructions (offline: left for the attorney)",
};

export const CATEGORIES = ["Facts and chronology", "Charging and investigation", "Motions and briefs", "Letters and notices", "Client communication", "Depositions and discovery", "Other"];

const T = (title, category, description, sections, mode) => ({ title, category, description, sections, ...(mode ? { mode } : {}) });

export const DOC_TEMPLATES = {
  statement_of_facts: T("Statement of facts", "Facts and chronology", "Reviewed facts by source, the chronology, and accounts that conflict.", [
    ["Introduction", "One or two sentences on what this statement covers. No conclusions.", "text:This statement sets out the facts in {caption} as reviewed in the case record. Each fact is cited to its source. [ATTORNEY TO COMPLETE: purpose and audience.]"],
    ["Facts", "The reviewed facts, attributed to who asserts them, each cited.", "facts"],
    ["Chronology", "Events in order, with times exactly as each source states them.", "chronology"],
    ["Conflicting accounts", "Where sources differ, present both sides with citations. Do not resolve them.", "conflicts"],
  ]),
  chronology_memo: T("Chronology memo", "Facts and chronology", "Timeline of events with disputed times called out.", [
    ["Purpose", "What this chronology is for.", "text:This memo sets out the chronology of {caption} as stated in the case record. Times are given as each source states them; disputed times are not resolved. [ATTORNEY TO COMPLETE: purpose and audience.]"],
    ["Chronology", "Each event, its time as stated, and its source.", "chronology"],
    ["Disputed times and sequences", "Events where sources give different times or order.", "disputed_times"],
    ["Open questions", "What the record does not establish yet.", "open"],
  ]),
  // Prosecution
  charging_memo: T("Charging memo (facts and elements)", "Charging and investigation", "Fact and element analysis for the reviewing attorney. The charging decision is left to the attorney.", [
    ["Summary", "Neutral summary of the incident from the reviewed record.", "ph:neutral summary of {caption}."],
    ["Facts", "Reviewed facts, each cited.", "facts"],
    ["Elements and supporting material", "For each element: the material in the record that bears on it, and what is missing.", "issues"],
    ["Contrary material and conflicts", "Material that cuts against the theory, and open conflicts.", "contrary"],
    ["Disclosure considerations", "Items in the disclosure review queue and their status. No disclosure determinations.", "disclosure_status"],
    ["Charging decision", "Left for the responsible attorney.", "ph:charging decision and reasons. Nyaya does not recommend charges."],
  ], "prosecution"),
  pc_declaration: T("Probable cause declaration (facts)", "Charging and investigation", "Statement of facts for the declarant to review and swear. Each fact must be within the declarant's knowledge or attributed.", [
    ["Declarant", "Who is declaring and the basis of their knowledge.", "ph:declarant's name, agency, assignment, and training and experience relied on."],
    ["Statement of facts", "Reviewed facts in order, each attributed to its source.", "facts"],
    ["Sequence of events", "Events in order with times as stated.", "chronology"],
    ["Declarant review", "The declarant confirms personal knowledge or attributes each statement.", "ph:the declarant must confirm each statement is within their personal knowledge or identify who reported it."],
    ["Attestation", "Attestation language required in this jurisdiction.", "ph:attestation language required in this jurisdiction, date, place and signature."],
  ], "prosecution"),
  opposition_suppression: T("Opposition to motion to suppress", "Motions and briefs", "Statement of facts from the record, argument structure by issue, authority left for the attorney.", [
    ["Introduction", "What the motion seeks and the People's position in one paragraph.", "ph:introduction and the relief the People request."],
    ["Statement of facts", "Facts relevant to the stop, search or seizure, each cited.", "relevant_facts"],
    ["Sequence of events", "Timeline of the encounter with times as stated.", "chronology"],
    ["Argument", "One point per issue: the facts that bear on it and the authority needed.", "issues"],
    ["Facts the defense may rely on", "Contrary material and conflicts the court will hear about.", "contrary"],
    ["Conclusion", "Relief requested.", "ph:conclusion and relief requested."],
  ], "prosecution"),
  motion_in_limine: T("Motion in limine", "Motions and briefs", "Request to admit or exclude evidence, with the factual basis from the record.", [
    ["Relief requested", "The evidence and the ruling sought.", "ph:the evidence at issue and the ruling sought."],
    ["Factual background", "Facts about the evidence and how it was obtained.", "relevant_facts"],
    ["Argument", "Why the ruling is warranted.", "auth:rule of evidence and case law supporting the ruling sought"],
    ["Conclusion", "Relief requested.", "ph:conclusion."],
  ], "prosecution"),
  sentencing_memo: T("Sentencing memorandum", "Motions and briefs", "Offense conduct from the record; history, victim impact and position left for the attorney.", [
    ["Introduction", "Case posture.", "ph:case posture, conviction and sentencing date."],
    ["Offense conduct", "What happened, from reviewed facts.", "facts"],
    ["Victim impact", "Victim statement obtained through victim services.", "ph:victim impact information obtained through victim services."],
    ["Defendant's history", "Criminal history and background.", "ph:criminal history and background (not in the case record)."],
    ["Sentencing position", "The People's position.", "ph:sentencing position and reasons. Nyaya does not recommend a sentence."],
  ], "prosecution"),
  declination_memo: T("Declination memo", "Charging and investigation", "Record of facts, evidentiary gaps and the attorney's decision not to file.", [
    ["Summary", "Referral and what was reviewed.", "ph:summary of the referral and material reviewed."],
    ["Facts", "Reviewed facts.", "facts"],
    ["Elements and evidentiary gaps", "Each element and what is missing.", "issues"],
    ["Contrary material", "Material that cuts against filing.", "contrary"],
    ["Decision", "Left for the responsible attorney.", "ph:declination decision, reasons and any further investigation requested."],
  ], "prosecution"),
  victim_update: T("Victim status letter", "Letters and notices", "Plain-language update to a victim on the status of the case and upcoming dates.", [
    ["Greeting", "Recipient.", "ph:victim's name and address, and preferred language."],
    ["Where the case stands", "Current stage, in plain language.", "text:We are writing to update you on the case {caption}. The case is currently at this stage: {status}. [ATTORNEY TO COMPLETE: explain the stage in plain language.]"],
    ["Upcoming dates", "Hearings the victim may attend.", "deadlines"],
    ["Your rights and who to contact", "Victim rights and contact details.", "ph:victim rights notice required in this jurisdiction and the victim advocate's contact details."],
  ], "prosecution"),
  disclosure_letter: T("Disclosure cover letter", "Depositions and discovery", "Cover letter listing material an attorney has decided to disclose.", [
    ["Addressee", "Recipient and case caption.", "text:[ATTORNEY TO COMPLETE: recipient name and address]\n\nRe: {caption}\n\nDear [ATTORNEY TO COMPLETE: recipient]:"],
    ["Materials disclosed", "Only items an attorney has decided to disclose, with production IDs.", "disclosure_items"],
    ["Closing", "Signature block.", "text:Please contact this office with any questions about this production.\n\nSincerely,\n\n[ATTORNEY TO COMPLETE: name, title and contact details]"],
  ], "prosecution"),
  // Professional
  fact_memo: T("Fact memo", "Facts and chronology", "Facts and issue analysis for the matter team.", [
    ["Summary", "Neutral summary of the matter from the reviewed record.", "ph:neutral summary of {caption}."],
    ["Facts", "Reviewed facts, each cited.", "facts"],
    ["Issues and supporting material", "For each issue: the material that bears on it, and what is missing.", "issues"],
    ["Contrary material and conflicts", "Material that cuts against our position, and open conflicts.", "contrary"],
    ["Next steps", "Open questions and material to obtain.", "open"],
  ], "professional"),
  demand_letter: T("Demand letter", "Letters and notices", "Facts from the record, claims with authority placeholders, the demand left for the attorney.", [
    ["Addressee", "Recipient.", "text:[ATTORNEY TO COMPLETE: recipient name and address]\n\nRe: {caption}\n\nDear [ATTORNEY TO COMPLETE: recipient]:"],
    ["Facts", "The facts supporting the claim.", "relevant_facts"],
    ["Claims", "Legal basis for each claim.", "issues"],
    ["Demand", "What is demanded and by when.", "ph:the demand, amount and deadline for response."],
    ["Closing", "Signature block.", "text:Sincerely,\n\n[ATTORNEY TO COMPLETE: name, firm and contact details]"],
  ], "professional"),
  client_update: T("Client update email", "Client communication", "Plain-language update for the client on developments and next steps.", [
    ["Subject", "Email subject.", "text:Update on {caption}"],
    ["Recent developments", "What has happened, from the record.", "chronology"],
    ["Points of dispute", "Where the accounts conflict, in plain language.", "conflicts"],
    ["Upcoming dates", "Deadlines and hearings.", "deadlines"],
    ["Next steps", "What we need from the client and what we will do.", "open"],
  ], "professional"),
  deposition_outline: T("Deposition outline", "Depositions and discovery", "Topics from review tables, prior statements to confront, and open questions.", [
    ["Witness and goals", "Who is being deposed and what we need from them.", "ph:witness name, role, and goals for the deposition."],
    ["Topics from the record", "One topic per review-table question, with what each source says.", "tables"],
    ["Prior statements to confront", "Conflicts between this witness and other sources.", "conflicts"],
    ["Exhibits", "Documents to show the witness.", "ph:exhibits to mark and use."],
    ["Open questions", "What we still need to establish.", "open"],
  ], "professional"),
  mediation_brief: T("Mediation brief", "Motions and briefs", "Facts, liability issues and contested points; damages and settlement position left for the attorney.", [
    ["Introduction", "Parties and posture.", "ph:parties, posture and what the client seeks from mediation."],
    ["Facts", "Reviewed facts.", "facts"],
    ["Liability", "Each issue with supporting and contrary material.", "issues"],
    ["Contested points", "Where the accounts conflict.", "conflicts"],
    ["Damages", "Damages and their basis.", "ph:damages and supporting documentation (not in the case record)."],
    ["Settlement position", "Left for the attorney and client.", "ph:settlement position. Nyaya does not recommend settlement terms."],
  ], "professional"),
  blank: T("Blank document", "Other", "Empty sections to write from scratch.", [["Untitled section", "", "ph:write this section."]]),
};

// Skeletons for "describe what you need" drafts.
export const FORMATS = {
  memo: [["Summary", "Summary of the issue.", "ph:summary of the question and the answer."], ["Facts", "Relevant reviewed facts.", "relevant_facts"], ["Discussion", "Analysis tied to the facts.", "auto"], ["Open questions", "Gaps.", "open"]],
  letter: [["Addressee", "Recipient.", "ph:recipient name and address."], ["Body", "The letter.", "relevant_facts"], ["Closing", "Signature.", "ph:signature block."]],
  email: [["Subject", "Subject line.", "ph:subject line."], ["Message", "The email body.", "relevant_facts"], ["Next steps", "What happens next.", "open"]],
  brief: [["Introduction", "What is sought.", "ph:introduction and relief sought."], ["Statement of facts", "Relevant facts.", "relevant_facts"], ["Argument", "Argument by issue.", "issues"], ["Conclusion", "Relief.", "ph:conclusion."]],
  outline: [["Purpose", "What the outline is for.", "ph:purpose."], ["Topics", "Topics from review tables.", "tables"], ["Facts to cover", "Relevant facts.", "relevant_facts"], ["Open questions", "Gaps.", "open"]],
  declaration: [["Declarant", "Who declares and how they know.", "ph:declarant's name, role and basis of knowledge."], ["Statement", "Facts within the declarant's knowledge.", "relevant_facts"], ["Attestation", "Attestation language.", "ph:attestation language required in this jurisdiction."]],
};
export const TONES = { neutral: "Neutral and objective", formal: "Formal, for a court or agency", plain: "Plain English for a non-lawyer", persuasive: "Persuasive advocacy (facts stay cited; no conclusions on guilt, liability or credibility)" };
export const LENGTHS = { short: "Short (about one page)", medium: "Medium (two to three pages)", long: "Long (as needed)" };

export function normalizeSection(s) {
  if (Array.isArray(s)) {
    const [heading, guide = "", builder = "auto"] = s;
    if (builder.startsWith("ph:")) return { heading, guide, fill: "attorney", text: builder.slice(3) };
    if (builder.startsWith("auth:")) return { heading, guide, fill: "record", builder: "auth", text: builder.slice(5) };
    if (builder.startsWith("text:")) return { heading, guide, fill: "record", builder: "text", text: builder.slice(5) };
    return { heading, guide, fill: "record", builder };
  }
  const fill = ["record", "attorney", "fixed"].includes(s.fill) ? s.fill : "record";
  return { heading: String(s.heading ?? "").slice(0, LIMITS.heading), guide: String(s.guide ?? "").slice(0, 2000), fill, builder: fill === "record" ? (BUILDERS[s.builder] || ["text", "auth"].includes(s.builder) ? s.builder : "auto") : undefined, text: String(s.text ?? "").slice(0, LIMITS.body) };
}

export function templatesFor(mode) {
  return Object.entries(DOC_TEMPLATES)
    .filter(([, t]) => !t.mode || t.mode === mode)
    .map(([id, t]) => ({ id, title: t.title, category: t.category, description: t.description, mode: t.mode ?? null, sections: t.sections.map(([h]) => h) }));
}

export function specFor({ type, format, officeTemplate }) {
  if (officeTemplate) return { title: officeTemplate.title, sections: officeTemplate.sections.map(normalizeSection) };
  if (type === "custom") return { title: "Untitled draft", sections: (FORMATS[format] ?? FORMATS.memo).map(normalizeSection) };
  const t = DOC_TEMPLATES[type] ?? DOC_TEMPLATES.blank;
  return { title: t.title, sections: t.sections.map(normalizeSection) };
}

// ---------------------------------------------------------------------------
// Deterministic first draft from the reviewed record

const sentence = (text, ids = []) => {
  const t = String(text).trim().replace(/\s+/g, " ");
  const end = /[.!?]["')]?$/.test(t) ? "" : ".";
  return ids.length ? `${t}${end} ${cite(ids)}` : `${t}${end}`;
};

function sortEvents(events) {
  return events
    .filter((e) => e.state !== "rejected")
    .sort((a, b) => `${a.date || "9999"} ${a.time || "99"}`.localeCompare(`${b.date || "9999"} ${b.time || "99"}`));
}

function eventLine(e) {
  const when = [e.date, e.time].filter(Boolean).join(" ") || "Time not established";
  const stated = e.supports.filter((s) => s.claimedTime).map((s) => `“${s.claimedTime}”`);
  const statedTxt = stated.length ? ` Times as stated: ${[...new Set(stated)].join(", ")}.` : "";
  const disputed = e.state === "disputed" ? " Disputed: the sources do not agree on this event." : "";
  return `${when} — ${sentence(e.title).replace(/\.$/, "")}.${statedTxt}${disputed} ${cite(e.supports.map((s) => s.passageId))}`;
}

// The material a draft may draw on, prepared once per draft.
export function draftContext(rec, opts = {}) {
  const c = rec.case;
  const reviewed = rec.assertions.filter((a) => REVIEWED.has(a.status));
  const pending = rec.assertions.filter((a) => a.status === "unreviewed" || a.status === "flagged").length;
  const tables = (rec.tables ?? []).filter((t) => !opts.tables?.length || opts.tables.includes(t.id));
  return {
    rec, c, isPro: c.mode === "prosecution", reviewed, pending, tables,
    events: sortEvents(rec.events),
    conflicts: rec.contradictions.filter((x) => !["not_a_conflict", "not_material"].includes(x.disposition)),
    pById: Object.fromEntries(rec.passages.map((p) => [p.id, p])),
    sById: Object.fromEntries(rec.sources.map((s) => [s.id, s])),
    caption: [c.title, c.caseNumber].filter(Boolean).join(", "),
    query: String(opts.instructions ?? "").trim(),
  };
}

// Reviewed review-table cells, as cited statements.
export function tableItems(ctx) {
  const out = [];
  for (const t of ctx.tables) {
    for (const col of t.columns) {
      for (const [key, cell] of Object.entries(t.cells ?? {})) {
        const [row, colId] = key.split("::");
        if (colId !== col.id || !REVIEWED.has(cell.review) || cell.status !== "filled" || !cell.passageIds?.length) continue;
        out.push({ table: t.title, column: col.label, source: docName(ctx.sById[row]), text: cell.value, ids: cell.passageIds });
      }
    }
  }
  return out;
}

const fill = (tpl, ctx) => tpl.replace(/\{caption\}/g, ctx.caption).replace(/\{status\}/g, ctx.c.status || "open").replace(/\{jurisdiction\}/g, ctx.c.jurisdiction || "this jurisdiction");

const BUILD = {
  facts: (ctx) => {
    if (!ctx.reviewed.length) return `[ATTORNEY TO COMPLETE: no assertions have been accepted in the Assertion ledger yet${ctx.pending ? ` (${ctx.pending} await review)` : ""}.]`;
    const by = new Map();
    for (const a of ctx.reviewed) by.set(a.attributedTo || "Unattributed", [...(by.get(a.attributedTo || "Unattributed") ?? []), a]);
    const parts = [...by.values()].map((list) => list.map((a) => sentence(a.text, a.support)).join(" "));
    if (ctx.pending) parts.push(`[ATTORNEY TO COMPLETE: ${ctx.pending} assertion(s) still await review and are not included.]`);
    return parts.join("\n\n");
  },
  relevant_facts: (ctx, sec) => {
    const q = [ctx.query, sec?.guide].filter(Boolean).join(" ");
    if (!q || !ctx.reviewed.length) return BUILD.facts(ctx);
    const hits = search(ctx.reviewed.map((a) => ({ id: a.id, text: `${a.attributedTo} ${a.text}`, a })), q, 12).map((h) => h.passage.a);
    const list = hits.length ? hits : ctx.reviewed;
    const omitted = ctx.reviewed.length - list.length;
    const body = list.map((a) => sentence(a.text, a.support)).join(" ");
    return omitted > 0 ? `${body}\n\n[ATTORNEY TO COMPLETE: ${omitted} other reviewed fact(s) were judged less relevant to the instructions and left out; add any that matter.]` : body;
  },
  chronology: (ctx) => (ctx.events.length ? ctx.events.map(eventLine).join("\n\n") : "[GAP: no timeline events have been recorded for this case.]"),
  disputed_times: (ctx) => {
    const d = ctx.events.filter((e) => e.state === "disputed");
    const timeCx = ctx.conflicts.filter((x) => x.category === "non_comparable_time" || /time|minute|hour/i.test(x.description));
    const parts = [...d.map(eventLine), ...timeCx.map((x) => sentence(x.description, [x.a, x.b]))];
    return parts.length ? parts.join("\n\n") : "No disputed times are recorded.";
  },
  conflicts: (ctx) => (ctx.conflicts.length
    ? ctx.conflicts.map((x) => sentence(`${CX_LABEL[x.category] ?? "Discrepancy"}: ${x.description}${x.disposition !== "open" ? ` (Reviewer disposition: ${x.disposition.replace(/_/g, " ")}.)` : ""}`, [x.a, x.b])).join("\n\n")
    : "No open conflicts between sources are recorded."),
  issues: (ctx) => {
    const { rec, isPro } = ctx;
    if (!rec.issues.length) return `[ATTORNEY TO COMPLETE: no ${isPro ? "elements" : "issues"} have been set up in the ${isPro ? "Elements" : "Issues"} matrix.]`;
    return rec.issues.map((i) => {
      const label = i.label.replace(/^(Element \d+|Issue)\s*[-–—:]\s*/i, "");
      const lines = [`${label}. ${i.description ? `${i.description} ` : ""}[AUTHORITY NEEDED: ${i.authority || `governing law for "${label}"`}]`];
      const sup = i.links.filter((l) => l.relation === "supporting").map((l) => l.passageId);
      const con = i.links.filter((l) => l.relation === "contrary").map((l) => l.passageId);
      if (sup.length) lines.push(`Supporting: ${supportText(ctx, sup)}`);
      if (con.length) lines.push(`Contrary: ${supportText(ctx, con)}`);
      for (const m of i.missing) lines.push(`[GAP: ${m}]`);
      for (const q of i.questions) lines.push(`[OPEN QUESTION: ${q}]`);
      return lines.join("\n");
    }).join("\n\n");
  },
  contrary: (ctx) => {
    const parts = ctx.rec.issues
      .map((i) => ({ label: i.label.replace(/^(Element \d+|Issue)\s*[-–—:]\s*/i, ""), ids: i.links.filter((l) => l.relation === "contrary").map((l) => l.passageId) }))
      .filter((x) => x.ids.length)
      .map((x) => `${x.label}: ${supportText(ctx, x.ids)}`);
    return [...parts, BUILD.conflicts(ctx)].join("\n\n");
  },  open: (ctx) => {
    const qs = ctx.rec.issues.flatMap((i) => [...i.missing.map((m) => `[GAP: ${m}]`), ...i.questions.map((q) => `[OPEN QUESTION: ${q}]`)]);
    const missing = (ctx.c.expected || []).filter((x) => x.status === "missing").map((x) => `[GAP: expected material not received — ${x.label}]`);
    const all = [...qs, ...missing];
    return all.length ? all.join("\n") : "[ATTORNEY TO COMPLETE: list open questions.]";
  },
  tables: (ctx) => {
    const items = tableItems(ctx);
    if (!items.length) return ctx.tables.length ? "[GAP: no review-table answers have been accepted yet. Review cells in Review tables first.]" : "[GAP: this case has no review tables. Create one in Review tables, or choose tables when creating the draft.]";
    const byCol = new Map();
    for (const it of items) byCol.set(`${it.table} — ${it.column}`, [...(byCol.get(`${it.table} — ${it.column}`) ?? []), it]);
    return [...byCol.entries()].map(([col, list]) => `${col}:\n${list.map((it) => sentence(`${it.source}: ${it.text}`, it.ids)).join("\n")}`).join("\n\n");
  },
  disclosure_items: (ctx) => {
    const decided = ctx.rec.disclosures.filter((d) => d.status === "disclose");
    const waiting = ctx.rec.disclosures.filter((d) => ["pending_review", "needs_supervisor"].includes(d.status)).length;
    const intro = `Enclosed please find the following material${decided.length === 1 ? "" : "s"} in ${ctx.caption}:`;
    const lines = decided.map((d, n) => {
      const p = ctx.pById[d.passageId];
      return sentence(`${n + 1}. ${docName(p && ctx.sById[p.sourceId])}, page ${p?.page ?? "?"}, paragraph ${p?.para ?? "?"}${d.productionId ? ` (${d.productionId})` : ""}`, [d.passageId]);
    });
    if (!lines.length) lines.push("[ATTORNEY TO COMPLETE: no items have been decided for disclosure yet.]");
    else lines.unshift(intro);
    if (waiting) lines.push(`[ATTORNEY TO COMPLETE: ${waiting} item(s) still await an attorney decision and are not listed.]`);
    lines.push("[ATTORNEY TO COMPLETE: confirm this list matches the production before sending.]");
    return lines.join("\n\n");
  },
  disclosure_status: (ctx) => {
    const ds = ctx.rec.disclosures;
    if (!ds.length) return "No items are in the disclosure review queue.";
    const by = ds.reduce((m, d) => ({ ...m, [d.status]: (m[d.status] || 0) + 1 }), {});
    return `${ds.length} item(s) are in the disclosure review queue: ${Object.entries(by).map(([k, n]) => `${n} ${k.replace(/_/g, " ")}`).join(", ")}. Disclosure determinations are recorded by the responsible attorney in Disclosure review, not in this document.`;
  },
  deadlines: (ctx) => {
    const ds = (ctx.c.deadlines ?? []).filter((d) => d.date).sort((a, b) => String(a.date).localeCompare(String(b.date)));
    return ds.length ? ds.map((d) => `${d.date} — ${d.label ?? d.title ?? "Deadline"}.`).join("\n") : "[ATTORNEY TO COMPLETE: no upcoming dates are recorded for this case.]";
  },
  // Analysis or prose with no record builder: Claude writes it; offline it is
  // left for a person rather than padded with facts already listed elsewhere.
  auto: (ctx, sec) => `[ATTORNEY TO COMPLETE: ${fill(sec.guide || sec.heading, ctx).replace(/[[\]]/g, "")}]`,
  text: (ctx, sec) => fill(sec.text ?? "", ctx),
  auth: (ctx, sec) => `[AUTHORITY NEEDED: ${fill(sec.text || sec.heading, ctx)}]`,
};

// Sentences for a list of passages: a reviewed assertion that relies on any of
// them is used once, with all its passages cited; a passage with no reviewed
// assertion is quoted briefly with its source.
function supportText(ctx, passageIds) {
  const used = new Set();
  const out = [];
  for (const pid of [...new Set(passageIds)]) {
    if (used.has(pid)) continue;
    const a = ctx.reviewed.find((x) => x.support.includes(pid));
    if (a) {
      const ids = passageIds.filter((id) => a.support.includes(id));
      ids.forEach((id) => used.add(id));
      if (!out.some((o) => o.a === a.id)) out.push({ a: a.id, text: sentence(a.text, ids) });
      continue;
    }
    used.add(pid);
    const p = ctx.pById[pid];
    const src = docName(p && ctx.sById[p.sourceId]);
    const t = (p?.text ?? "").replace(/\s+/g, " ").trim();
    const excerpt = t.length > 160 ? `${t.slice(0, 157).replace(/\s+\S*$/, "")}…` : t;
    out.push({ text: `${src} (p. ${p?.page ?? "?"}) states: “${excerpt.endsWith("…") ? excerpt : `${excerpt.replace(/[.]$/, "")}.`}” ${cite([pid])}` });
  }
  return out.map((o) => o.text).join(" ");
}
export function buildSection(sec, ctx) {
  if (sec.fill === "fixed") return fill(sec.text ?? "", ctx);
  if (sec.fill === "attorney") return `[ATTORNEY TO COMPLETE: ${fill(sec.text || sec.guide || sec.heading, ctx).replace(/[[\]]/g, "")}]`;
  return (BUILD[sec.builder] ?? BUILD.auto)(ctx, sec);
}

// typeOrSpec: a built-in type id, or a spec from specFor().
export function buildDraft(typeOrSpec, rec, opts = {}) {
  const spec = typeof typeOrSpec === "string" ? specFor({ type: typeOrSpec }) : typeOrSpec;
  const ctx = draftContext(rec, opts);
  return {
    title: spec.title,
    sections: spec.sections.map((s) => ({
      id: sectionId(),
      heading: s.heading,
      body: buildSection(s, ctx),
      ...(s.guide ? { guide: s.guide } : {}),
      ...(s.fill === "fixed" ? { locked: true } : {}),
    })),
  };
}

// Headings in an uploaded template or precedent: markdown "#", numbered or
// lettered headings ("I.", "1.", "A."), ALL CAPS lines, or short title lines
// followed by text. Returns [{ heading, text }].
export function detectSections(raw) {
  const lines = String(raw ?? "").replace(/\r/g, "").split("\n");
  const isHeading = (l, next) => {
    const t = l.trim();
    if (!t || t.length > 90) return false;
    if (/^#{1,4}\s+\S/.test(t)) return true;
    if (/^(?:[IVXLC]+|\d{1,2}|[A-H])[.)]\s+[A-Z]/.test(t) && !/[.:;,]$/.test(t) && t.split(/\s+/).length <= 10) return true;
    if (/^[A-Z0-9][A-Z0-9 ,'&/()-]{3,}$/.test(t) && /[A-Z]{3}/.test(t)) return true;
    return /^[A-Z][^.!?]{2,60}:?$/.test(t) && t.split(/\s+/).length <= 7 && !!next?.trim() && next.trim().length > t.length;
  };
  const out = [];
  let cur = null;
  lines.forEach((l, i) => {
    if (isHeading(l, lines[i + 1])) {
      if (cur) out.push(cur);
      cur = { heading: l.trim().replace(/^#{1,4}\s+/, "").replace(/:$/, ""), text: "" };
    } else {
      cur ??= { heading: "Introduction", text: "" };
      cur.text += `${l}\n`;
    }
  });
  if (cur) out.push(cur);
  return out.map((s) => ({ heading: s.heading.slice(0, LIMITS.heading), text: s.text.replace(/\n{3,}/g, "\n\n").trim() })).filter((s) => s.heading || s.text);
}

// ---------------------------------------------------------------------------
// Sentences and citations

const ABBR = /\b(Mr|Mrs|Ms|Dr|Det|Sgt|Lt|Ofc|Capt|No|Nos|v|vs|p|pp|para|Inc|Co|Corp|Ltd|St|Ave|Blvd|Rd|approx|e\.g|i\.e|etc|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec|U\.S|Cal|Supp|Ct|App|Ed)\./g;

export function parseCitations(text) {
  return [...String(text).matchAll(CITE_RE)].map((m) => m[1]);
}

export function placeholders(text) {
  return [...String(text).matchAll(PLACEHOLDER_RE)].map((m) => m[0]);
}

// Splits a section body into sentences and attaches each citation token to the
// sentence it follows (or sits inside).
export function splitSentences(body) {
  const out = [];
  for (const para of String(body ?? "").split(/\n+/)) {
    if (!para.trim()) continue;
    const tokens = [];
    let masked = para.replace(CITE_RE, (m, id) => `\u0001${tokens.push(id) - 1}\u0002`);
    masked = masked.replace(PLACEHOLDER_RE, (m) => m.replace(/\./g, "\u0004"));
    masked = masked.replace(ABBR, (m) => m.replace(/\./g, "\u0003"));
    // A sentence ends at . ! ? followed by space and a capital, quote, bracket
    // or citation token ("at 9 p.m. on Friday" stays one sentence).
    const parts = masked.split(/(?<=[.!?]["'”’)]?)\s+(?=[A-Z0-9"“'‘(\[\u0001])/);
    for (const part of parts) {
      const lead = part.match(/^(?:\s*\u0001\d+\u0002)+/);
      if (lead && out.length && out.at(-1).para === para) {
        out.at(-1).ids.push(...[...lead[0].matchAll(/\u0001(\d+)\u0002/g)].map((m) => tokens[Number(m[1])]));
      }
      const rest = lead ? part.slice(lead[0].length) : part;
      if (!rest.trim()) continue;
      const ids = [...rest.matchAll(/\u0001(\d+)\u0002/g)].map((m) => tokens[Number(m[1])]);
      const text = rest.replace(/\u0001\d+\u0002/g, "").replace(/\u0003|\u0004/g, ".").replace(/\s+/g, " ").trim();
      if (!text && out.length && out.at(-1).para === para) {
        out.at(-1).ids.push(...ids);
        continue;
      }
      out.push({ text, ids, para });
    }
  }
  return out.map(({ text, ids }) => ({ text, ids: [...new Set(ids)] }));
}

// ---------------------------------------------------------------------------
// Record cite check

const SEVERITY = { bad: 0, warn: 1, info: 2 };

export function checkDocument(doc, rec) {
  const pById = Object.fromEntries(rec.passages.map((p) => [p.id, p]));
  const sById = Object.fromEntries(rec.sources.map((s) => [s.id, s]));
  const assertionsBy = new Map();
  for (const a of rec.assertions) for (const id of a.support) assertionsBy.set(id, [...(assertionsBy.get(id) ?? []), a]);
  const openCx = rec.contradictions.filter((x) => ["open", "material", "needs_investigation"].includes(x.disposition));
  const caseNames = [rec.case?.title].filter(Boolean);

  const issues = [];
  let checked = 0;
  let cited = 0;
  let placeholderCount = 0;
  for (const sec of doc.sections) {
    // Office-approved fixed wording (captions, attestations) is not a factual
    // claim about the case and is not cite-checked.
    if (sec.locked) continue;
    for (const s of splitSentences(sec.body)) {
      const ph = placeholders(s.text);
      placeholderCount += ph.length;
      const plain = s.text.replace(PLACEHOLDER_RE, "").trim();
      const add = (severity, code, message, passageIds = []) => issues.push({ sectionId: sec.id, heading: sec.heading, sentence: s.text, severity, code, message, passageIds });
      if (ph.length) add("info", "placeholder", `Needs completing: ${ph.join(" ")}`);
      const words = plain.split(/\s+/).filter((w) => /[a-z0-9]/i.test(w)).length;
      if (words < 4 && !s.ids.length) continue;
      checked++;
      let legalText = plain;
      for (const n of caseNames) legalText = legalText.split(n).join("");
      // Statutes cited from the law library: the passage must exist, and
      // every citation in the sentence must be one those passages support.
      const lawIds = s.ids.filter((id) => id.startsWith("LAW-"));
      const lawRefs = lawIds.map((id) => [id, law.lawPassage(id)]);
      for (const [id, p] of lawRefs) if (!p) add("bad", "unresolved_law", `Law citation ${id} is not in the law library.`, [id]);
      const known = lawRefs.filter(([, p]) => p);
      if (known.length) {
        const state = known[0][1].jurisdiction;
        const { removed } = law.checkCitations([{ text: legalText, passageIds: known.map(([id]) => id) }], { jurisdiction: state, citedText: () => known.map(([, p]) => p.text).join(" ") });
        if (removed.length) add("bad", "law_unverified", `Not supported by the cited law passages: ${removed.join(", ")}. Check it in your research service or remove it.`, known.map(([id]) => id));
      } else if (LEGAL_RE.test(legalText)) add("warn", "legal_unverified", "Looks like legal authority that is not cited to Nyaya's law library. Check it in your research service before filing, or cite the statute from the law library.");
      if (lawIds.length && lawIds.length === s.ids.length) { cited++; continue; }
      if (!s.ids.length) {
        if (!ph.length) add("warn", "uncited", "No citation to the case record. Add one, or make clear this is argument rather than fact.");
        continue;
      }
      cited++;
      for (const id of s.ids.filter((x) => !x.startsWith("LAW-"))) {
        const p = pById[id];
        if (!p) {
          add("bad", "unresolved", `Citation ${id} is not a passage in this case.`, [id]);
          continue;
        }
        const src = sById[p.sourceId];
        if (src && !["processed", "duplicate"].includes(src.status)) add("bad", "source_problem", `The cited source "${src.name}" is marked ${src.status}.`, [id]);
        const as = assertionsBy.get(id) ?? [];
        const ok = as.filter((a) => REVIEWED.has(a.status));
        if (!ok.length) {
          const rejected = as.filter((a) => a.status === "rejected");
          const flagged = as.filter((a) => a.status === "flagged");
          if (flagged.length) add("warn", "flagged_basis", `An assertion from this passage is flagged in the ledger: “${flagged[0].text}”.`, [id]);
          else if (rejected.length && rejected.length === as.length) add("bad", "rejected_basis", `The only assertion drawn from this passage was rejected in the ledger: “${rejected[0].text}”.`, [id]);
          else add("info", "unreviewed_basis", "No reviewed assertion relies on this passage yet.", [id]);
        }
        for (const x of openCx.filter((x) => x.a === id || x.b === id)) {
          const other = x.a === id ? x.b : x.a;
          if (s.ids.includes(other)) continue;
          add("warn", "open_conflict", `Another source conflicts with this passage (${x.disposition.replace(/_/g, " ")}): ${x.description}`, [id, other]);
        }
      }
    }
  }
  issues.sort((a, b) => SEVERITY[a.severity] - SEVERITY[b.severity]);
  const count = (sev) => issues.filter((i) => i.severity === sev).length;
  return { at: new Date().toISOString(), summary: { sentences: checked, cited, placeholders: placeholderCount, bad: count("bad"), warn: count("warn"), info: count("info") }, issues };
}

// ---------------------------------------------------------------------------
// AI rewrite validation: what did the proposal add, drop or invent?

export function validateRewrite(original, proposed, allowedIds) {
  const before = new Set(parseCitations(original));
  const afterAll = parseCitations(proposed);
  const invalid = [...new Set(afterAll.filter((id) => !allowedIds.has(id)))];
  let body = proposed;
  for (const id of invalid) body = body.split(`[[${id}]]`).join("");
  body = body.replace(/[ \t]{2,}/g, " ").replace(/ +([.,;])/g, "$1").trim();
  const after = new Set(parseCitations(body));
  const dropped = [...before].filter((id) => !after.has(id));
  const added = [...after].filter((id) => !before.has(id));
  const phBefore = placeholders(original).length;
  const phAfter = placeholders(body).length;
  const legalAdded = LEGAL_RE.test(body) && !LEGAL_RE.test(original);
  const warnings = [];
  if (invalid.length) warnings.push(`Removed ${invalid.length} citation(s) that are not passages in this case: ${invalid.join(", ")}.`);
  if (dropped.length) warnings.push(`The rewrite drops ${dropped.length} citation(s) from the original: ${dropped.join(", ")}. Check the facts they supported are still cited or removed on purpose.`);
  if (added.length) warnings.push(`The rewrite adds ${added.length} citation(s): ${added.join(", ")}. Check each one supports its sentence.`);
  if (phAfter < phBefore) warnings.push(`The rewrite removes ${phBefore - phAfter} placeholder(s) such as [AUTHORITY NEEDED]. Make sure nothing was filled in without a source.`);
  if (legalAdded) warnings.push("The rewrite appears to add legal authority. Nyaya cannot verify it; remove it or check it in your research service.");
  return { body, invalid, dropped, added, placeholdersRemoved: Math.max(0, phBefore - phAfter), legalAdded, warnings };
}

// ---------------------------------------------------------------------------
// Validation and authorship

// `existing` is the document's current sections. The server, not the client,
// decides which sections are locked (office-approved wording) and what each
// section's guidance says: locked sections cannot be edited or removed.
export function cleanSections(sections, existing = []) {
  const bad = (m) => Object.assign(new Error(m), { status: 400 });
  if (!Array.isArray(sections) || !sections.length) throw bad("A document needs at least one section.");
  if (sections.length > LIMITS.sections) throw bad(`A document can have at most ${LIMITS.sections} sections.`);
  const prev = new Map(existing.map((s) => [s.id, s]));
  const seen = new Set();
  const out = sections.map((s) => {
    let id = typeof s.id === "string" && /^S-[a-z0-9]{1,12}$/i.test(s.id) && !seen.has(s.id) ? s.id : sectionId();
    while (seen.has(id)) id = sectionId();
    seen.add(id);
    const heading = String(s.heading ?? "").slice(0, LIMITS.heading);
    const body = String(s.body ?? "").replace(/\r\n/g, "\n");
    if (body.length > LIMITS.body) throw bad(`Section "${heading}" is longer than ${LIMITS.body} characters.`);
    const old = prev.get(id);
    if (old?.locked && (old.heading !== heading || old.body !== body)) throw bad(`"${old.heading}" is office-approved wording and is locked. It cannot be edited here.`);
    return { id, heading, body, ...(old?.guide ? { guide: old.guide } : {}), ...(old?.locked ? { locked: true } : {}) };
  });
  for (const old of existing) if (old.locked && !seen.has(old.id)) throw bad(`"${old.heading}" is office-approved wording and is locked. It cannot be removed.`);
  return out;
}

export const sameContent = (a, b) => JSON.stringify(a.map(({ id, heading, body }) => [id, heading, body])) === JSON.stringify(b.map(({ id, heading, body }) => [id, heading, body]));

// Who last changed each section, from the revision history.
export function sectionAuthorship(revisions) {
  const meta = {};
  let prev = new Map();
  for (const r of [...revisions].sort((a, b) => a.number - b.number)) {
    const cur = new Map(r.sections.map((s) => [s.id, s]));
    for (const s of r.sections) {
      const p = prev.get(s.id);
      if (!p || p.heading !== s.heading || p.body !== s.body) meta[s.id] = { by: r.by, role: r.role, at: r.at, number: r.number, kind: r.kind };
    }
    prev = cur;
  }
  return meta;
}
