// Nyaya reasoning layer.
// - "claude" mode: Claude Opus 5.5 with structured JSON output. Every passage ID
//   Claude cites is validated against the case record; anything that cannot be
//   tied to a real passage is labelled unsupported, never shown as fact.
// - "offline" mode: deterministic retrieval and heuristics, no network calls.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { search } from "./search.js";

export const MODEL = process.env.NYAYA_MODEL || "claude-opus-5-5";

function credentialsPresent() {
  if (process.env.NYAYA_OFFLINE === "1") return false;
  if (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_PROFILE) return true;
  return fs.existsSync(path.join(os.homedir(), ".config", "anthropic"));
}

let client = null;
export function aiStatus() {
  if (!credentialsPresent()) return { mode: "offline", model: null, reason: "No Anthropic credentials found (set ANTHROPIC_API_KEY to enable Claude)." };
  try {
    client ??= new Anthropic();
    return { mode: "claude", model: MODEL };
  } catch (err) {
    return { mode: "offline", model: null, reason: err.message };
  }
}

// ---------------------------------------------------------------------------
// Shared prompt pieces

const GUARDRAILS = `You are Nyaya, the analysis assistant inside Nyaya, a case and evidence intelligence workspace used by attorneys, prosecutors, investigators and paralegals.

Non-negotiable rules:
1. Use ONLY the case passages provided inside <case_record>. Do not use outside knowledge about the people, events or case.
2. Every factual sentence must cite one or more passage IDs exactly as given (for example "SRC-1a2b3c4d.p004"). Never invent an ID.
3. Distinguish kinds of statements: "fact" = directly stated in a cited passage (attribute it: "Officer Reyes reports..."), "inference" = your reasoning from cited passages, "gap" = something the record does not establish.
4. If the record does not answer the question, say so (abstain) and list what material would be needed. Do not guess.
5. Do not cite case law, statutes or other legal authority unless its text appears in the record. Legal research verification is not available in this workspace.
6. Never assess guilt, liability or credibility as a conclusion, never recommend charging, plea or settlement decisions, and never make final disclosure (Brady/Giglio) determinations. Those decisions belong to the responsible professional. You may point out material a human should review.
7. Preserve uncertainty: when sources disagree, present both with their citations instead of resolving the conflict.`;

function renderRecord(caseRec, sources, passages) {
  const byId = Object.fromEntries(sources.map((s) => [s.id, s]));
  const lines = passages.map((p) => {
    const s = byId[p.sourceId];
    const attrs = [`id="${p.id}"`, `source="${s?.name ?? p.sourceId}"`, `page="${p.page}"`];
    if (p.timecode) attrs.push(`timecode="${p.timecode}"`);
    if (p.speaker) attrs.push(`speaker="${p.speaker}"`);
    return `<passage ${attrs.join(" ")}>${p.text}</passage>`;
  });
  return `<case_record title="${caseRec.title}" type="${caseRec.mode}" jurisdiction="${caseRec.jurisdiction}">\n${lines.join("\n")}\n</case_record>`;
}

async function callClaude({ system, record, task, schema, effort = "medium" }) {
  if (!client) throw new Error("Claude is not configured.");
  let response;
  try {
    response = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      cache_control: { type: "ephemeral" },
      system,
      output_config: { effort, format: { type: "json_schema", schema } },
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: record, cache_control: { type: "ephemeral" } },
            { type: "text", text: task },
          ],
        },
      ],
    });
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) throw new Error("Claude rejected the credentials (check ANTHROPIC_API_KEY).");
    if (err instanceof Anthropic.RateLimitError) throw new Error("Claude rate limit reached. Try again shortly.");
    if (err instanceof Anthropic.BadRequestError) throw new Error(`Claude request was invalid: ${err.message}`);
    if (err instanceof Anthropic.APIError) throw new Error(`Claude API error ${err.status ?? ""}: ${err.message}`);
    throw err;
  }
  if (response.stop_reason === "refusal") throw new Error(`Claude declined this request${response.stop_details?.explanation ? `: ${response.stop_details.explanation}` : "."}`);
  if (response.stop_reason === "max_tokens") throw new Error("Claude's answer was cut off (max_tokens). Try a narrower request.");
  const text = response.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  return { data: JSON.parse(text), model: response.model, usage: response.usage };
}

function selectContext(passages, query, limit = 400) {
  if (passages.length <= limit) return passages;
  const hits = search(passages, query, limit).map((h) => h.passage.id);
  const keep = new Set(hits);
  return passages.filter((p) => keep.has(p.id));
}

function validIds(ids, allowed) {
  return [...new Set((ids || []).filter((id) => allowed.has(id)))];
}

// ---------------------------------------------------------------------------
// Time helpers (shared by offline heuristics and event normalisation)

const TIME_RE = /\b(?:(?:about|approximately|around|roughly|at)\s+)?((?:[01]?\d|2[0-3]):[0-5]\d(?:\s?[ap]\.?m\.?)?|(?:[01]\d|2[0-3])[0-5]\d\s?hours|(?:1[0-2]|0?[1-9])\s?[ap]\.?m\.?)/gi;
const DATE_RE = /\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.? \d{1,2}(?:st|nd|rd|th)?,? \d{4}\b|\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/gi;

export function timeToMinutes(t) {
  if (!t) return null;
  const s = t.toLowerCase().replace(/\./g, "").trim();
  let m = s.match(/^(\d{1,2}):(\d{2})\s?(am|pm)?$/);
  if (m) {
    let h = Number(m[1]);
    if (m[3] === "pm" && h < 12) h += 12;
    if (m[3] === "am" && h === 12) h = 0;
    return h * 60 + Number(m[2]);
  }
  m = s.match(/^(\d{2})(\d{2})\s?hours$/);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  m = s.match(/^(\d{1,2})\s?(am|pm)$/);
  if (m) {
    let h = Number(m[1]) % 12;
    if (m[2] === "pm") h += 12;
    return h * 60;
  }
  return null;
}

function sentences(text) {
  return text.match(/[^.!?]+[.!?]+["']?|[^.!?]+$/g)?.map((s) => s.trim()).filter(Boolean) ?? [];
}

// ---------------------------------------------------------------------------
// 1. Source-grounded Q&A

const QA_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["abstained", "sentences", "gaps"],
  properties: {
    abstained: { type: "boolean", description: "true if the record does not answer the question" },
    sentences: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["text", "kind", "passage_ids"],
        properties: {
          text: { type: "string" },
          kind: { type: "string", enum: ["fact", "inference", "gap"] },
          passage_ids: { type: "array", items: { type: "string" } },
        },
      },
    },
    gaps: { type: "array", items: { type: "string" }, description: "Material that is missing or would be needed to answer fully" },
  },
};

export async function answerQuestion({ caseRec, sources, passages, question }) {
  const status = aiStatus();
  if (status.mode === "claude") {
    const ctx = selectContext(passages, question);
    const allowed = new Set(ctx.map((p) => p.id));
    const { data, model } = await callClaude({
      system: GUARDRAILS,
      record: renderRecord(caseRec, sources, ctx),
      task: `Question from the case team:\n${question}\n\nAnswer in short sentences. Each sentence is one claim with its own citations.`,
      schema: QA_SCHEMA,
    });
    const out = data.sentences.map((s) => {
      const ids = validIds(s.passage_ids, allowed);
      const unsupported = s.kind !== "gap" && ids.length === 0;
      return { text: s.text, kind: unsupported ? "unsupported" : s.kind, passageIds: ids, droppedIds: (s.passage_ids || []).filter((i) => !allowed.has(i)) };
    });
    return { mode: "claude", model, abstained: data.abstained, sentences: out, gaps: data.gaps, contextSize: ctx.length };
  }

  const hits = search(passages, question, 5);
  if (!hits.length) {
    return { mode: "offline", model: null, abstained: true, sentences: [], gaps: ["No passages in the record match this question's terms."], contextSize: 0 };
  }
  return {
    mode: "offline",
    model: null,
    abstained: false,
    sentences: hits.map((h) => ({ text: h.passage.text, kind: "excerpt", passageIds: [h.passage.id], score: Number(h.score.toFixed(2)) })),
    gaps: ["Offline mode returns the most relevant source passages verbatim. It does not interpret them. Add an Anthropic API key for analysed answers."],
    contextSize: hits.length,
  };
}

// ---------------------------------------------------------------------------
// 2. Assertion + event extraction from one source

const EXTRACT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["assertions", "events"],
  properties: {
    assertions: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["text", "attributed_to", "kind", "passage_ids", "confidence"],
        properties: {
          text: { type: "string", description: "One atomic proposition, attributed (e.g. 'Witness Park states she saw...')" },
          attributed_to: { type: "string" },
          kind: { type: "string", enum: ["fact", "inference"] },
          passage_ids: { type: "array", items: { type: "string" } },
          confidence: { type: "number", description: "0-1 confidence that the passage states this" },
        },
      },
    },
    events: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["title", "date", "time", "time_text", "location", "actors", "passage_ids"],
        properties: {
          title: { type: "string" },
          date: { type: "string", description: "YYYY-MM-DD or empty if not stated" },
          time: { type: "string", description: "24h HH:MM or empty if not stated" },
          time_text: { type: "string", description: "The time exactly as the source words it" },
          location: { type: "string" },
          actors: { type: "array", items: { type: "string" } },
          passage_ids: { type: "array", items: { type: "string" } },
        },
      },
    },
  },
};

export async function extractFromSource({ caseRec, sources, source, passages }) {
  const own = passages.filter((p) => p.sourceId === source.id);
  const status = aiStatus();
  if (status.mode === "claude") {
    const allowed = new Set(own.map((p) => p.id));
    const { data, model } = await callClaude({
      system: GUARDRAILS,
      record: renderRecord(caseRec, sources, own),
      task: `Extract from the source "${source.name}":\n- assertions: the material factual propositions it contains, each attributed to who asserts it, as separate atomic claims.\n- events: things that happened at a stated or inferable time, with the time exactly as worded.\nCite only passage IDs from this source. Do not merge or resolve claims from other sources.`,
      schema: EXTRACT_SCHEMA,
      effort: "high",
    });
    return {
      mode: "claude",
      model,
      assertions: data.assertions
        .map((a) => ({ ...a, passage_ids: validIds(a.passage_ids, allowed) }))
        .filter((a) => a.passage_ids.length),
      events: data.events
        .map((e) => ({ ...e, passage_ids: validIds(e.passage_ids, allowed) }))
        .filter((e) => e.passage_ids.length),
    };
  }

  // Offline heuristic: sentences that carry a time or date become candidates.
  const assertions = [];
  const events = [];
  for (const p of own) {
    for (const s of sentences(p.text)) {
      const times = [...s.matchAll(TIME_RE)].map((m) => m[1]);
      const dates = s.match(DATE_RE) || [];
      if (!times.length && !dates.length) continue;
      const who = p.speaker || source.custodian || source.name;
      assertions.push({ text: s, attributed_to: who, kind: "fact", passage_ids: [p.id], confidence: 0.4 });
      const mins = timeToMinutes(times[0]);
      events.push({
        title: s.length > 110 ? s.slice(0, 107) + "…" : s,
        date: "",
        time: mins == null ? "" : `${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`,
        time_text: times[0] || dates[0] || "",
        location: "",
        actors: [who],
        passage_ids: [p.id],
      });
    }
  }
  return { mode: "offline", model: null, assertions, events };
}

// ---------------------------------------------------------------------------
// 3. Cross-source contradiction / corroboration candidates

export const CX_CATEGORIES = ["direct_conflict", "changed_recollection", "omission", "ambiguity", "different_vantage_point", "non_comparable_time"];

const CX_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["contradictions"],
  properties: {
    contradictions: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["passage_a", "passage_b", "category", "description"],
        properties: {
          passage_a: { type: "string" },
          passage_b: { type: "string" },
          category: { type: "string", enum: CX_CATEGORIES },
          description: { type: "string", description: "Neutral description of how the two passages differ. No conclusion about who is right." },
        },
      },
    },
  },
};

export async function findContradictions({ caseRec, sources, passages, events = [] }) {
  const status = aiStatus();
  if (status.mode === "claude") {
    const ctx = selectContext(passages, "time saw arrived left said statement");
    const allowed = new Set(ctx.map((p) => p.id));
    const { data, model } = await callClaude({
      system: GUARDRAILS,
      record: renderRecord(caseRec, sources, ctx),
      task: `Compare passages from DIFFERENT sources and list candidate discrepancies a reviewer should look at: differing times, descriptions, sequences, quantities, identities, or a fact present in one account and absent in another. Classify each carefully - do not call something a direct_conflict when it may be ambiguity, a different vantage point, or a non-comparable time. Only include pairs where both passages genuinely address the same point.`,
      schema: CX_SCHEMA,
      effort: "high",
    });
    const items = data.contradictions.filter((c) => allowed.has(c.passage_a) && allowed.has(c.passage_b) && c.passage_a !== c.passage_b);
    return { mode: "claude", model, contradictions: items };
  }

  // Offline: only compare times a reviewer has already tied to the SAME event.
  // Matching arbitrary passages by keywords produced mostly noise, so
  // cross-source detection is left to Claude.
  const pById = Object.fromEntries(passages.map((p) => [p.id, p]));
  const out = [];
  for (const e of events.filter((x) => x.state !== "rejected")) {
    const timed = e.supports
      .map((s) => ({ ...s, mins: timeToMinutes([...(s.claimedTime || "").matchAll(TIME_RE)][0]?.[1]) }))
      .filter((s) => s.mins != null && pById[s.passageId]);
    for (let i = 0; i < timed.length; i++) {
      for (let j = i + 1; j < timed.length; j++) {
        const a = timed[i];
        const b = timed[j];
        const diff = Math.abs(a.mins - b.mins);
        if (diff < 3 || pById[a.passageId].sourceId === pById[b.passageId].sourceId) continue;
        out.push({ passage_a: a.passageId, passage_b: b.passageId, category: "non_comparable_time", description: `Event "${e.title}": sources state "${a.claimedTime}" and "${b.claimedTime}" (${diff} minutes apart). Confirm whether clocks or estimates are comparable.` });
      }
    }
  }
  return { mode: "offline", model: null, contradictions: out, note: "Offline mode only compares differing times within the same timeline event. Add an Anthropic API key for cross-source contradiction detection." };
}

// ---------------------------------------------------------------------------
// 4. Review tables: answer each column's question for ONE source (one row).
// A row is processed once; the caller only asks for cells that are empty or
// stale, so adding a source or a column never re-extracts the rest.

const ROW_SCHEMA = (columnIds) => ({
  type: "object",
  additionalProperties: false,
  required: ["answers"],
  properties: {
    answers: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["column_id", "not_stated", "answer", "passage_ids"],
        properties: {
          column_id: { type: "string", enum: columnIds },
          not_stated: { type: "boolean", description: "true if this source does not address the question" },
          answer: { type: "string", description: "Short answer (under 40 words) drawn only from this source; times and quotes exactly as worded. Empty when not_stated." },
          passage_ids: { type: "array", items: { type: "string" } },
        },
      },
    },
  },
});

// Words that describe the question rather than its subject; they would make
// keyword retrieval match almost any passage.
const QUESTION_NOISE = /\b(what|which|when|where|who|how|does|did|this|source|state[sd]?|give|gives|describe[sd]?|mention(?:ed|s)?|any|each|and|for|as|worded|exactly|quote|say|says|said|about|according|person|speaker)\b/gi;

function bestSentence(text, query) {
  const q = new Set(query.toLowerCase().match(/[a-z0-9]+/g) || []);
  let best = null;
  for (const s of sentences(text)) {
    const words = s.toLowerCase().match(/[a-z0-9]+/g) || [];
    const score = words.filter((w) => q.has(w)).length;
    if (!best || score > best.score) best = { s, score };
  }
  return best?.s ?? text;
}

export async function fillReviewRow({ caseRec, sources, source, passages, columns }) {
  const own = passages.filter((p) => p.sourceId === source.id);
  const status = aiStatus();
  if (status.mode === "claude") {
    const ctx = selectContext(own, columns.map((c) => `${c.label} ${c.question}`).join(" "), 300);
    const allowed = new Set(ctx.map((p) => p.id));
    const list = columns.map((c) => `- column_id "${c.id}" (${c.label}): ${c.question}`).join("\n");
    const { data, model } = await callClaude({
      system: GUARDRAILS,
      record: renderRecord(caseRec, sources, ctx),
      task: `You are filling one row of a review table. The row is the source "${source.name}". Answer each column's question using ONLY this source:\n${list}\n\nReturn exactly one answer per column_id. Keep each answer short and specific, keep times, dates and quotations exactly as the source words them, and cite the passage IDs that state it. If the source does not address a question, set not_stated to true and leave the answer empty. Do not reconcile this source with any other account.`,
      schema: ROW_SCHEMA(columns.map((c) => c.id)),
      effort: "medium",
    });
    return {
      mode: "claude",
      model,
      cells: columns.map((col) => {
        const a = data.answers.find((x) => x.column_id === col.id);
        if (!a || a.not_stated || !a.answer.trim()) return { columnId: col.id, status: "not_stated", value: "", passageIds: [] };
        const ids = validIds(a.passage_ids, allowed);
        return { columnId: col.id, status: ids.length ? "filled" : "unsupported", value: a.answer.trim(), passageIds: ids };
      }),
    };
  }

  // Offline: the best-matching sentence from this source, quoted verbatim.
  // "time" columns collect the sentences that carry a time or date instead.
  return {
    mode: "offline",
    model: null,
    cells: columns.map((col) => {
      if (col.kind === "time") {
        const hits = [];
        for (const p of own) {
          for (const s of sentences(p.text)) {
            if ((s.match(TIME_RE) || s.match(DATE_RE)) && hits.length < 4) hits.push({ s, p: p.id });
          }
        }
        if (!hits.length) return { columnId: col.id, status: "not_stated", value: "", passageIds: [] };
        const tidy = (s) => s.split(/\s+/).filter((w) => !/[<>@]/.test(w)).join(" ");
        return { columnId: col.id, status: "filled", value: hits.map((h) => tidy(h.s)).join(" … "), passageIds: [...new Set(hits.map((h) => h.p))] };
      }
      const query = `${col.label} ${col.question}`.replace(QUESTION_NOISE, " ");
      const [hit] = search(own, query, 1);
      if (!hit || hit.score < 1) return { columnId: col.id, status: "not_stated", value: "", passageIds: [] };
      // Transcripts and depositions: a question and its answer are separate
      // passages, so return the pair rather than half of it.
      const i = own.indexOf(hit.passage);
      const isQ = (p) => /^Q[.:]/.test(p?.text ?? "");
      const isA = (p) => /^A[.:]/.test(p?.text ?? "");
      if (isQ(hit.passage) && isA(own[i + 1])) return { columnId: col.id, status: "filled", value: `${hit.passage.text} ${own[i + 1].text}`, passageIds: [hit.passage.id, own[i + 1].id] };
      if (isA(hit.passage) && isQ(own[i - 1])) return { columnId: col.id, status: "filled", value: `${own[i - 1].text} ${hit.passage.text}`, passageIds: [own[i - 1].id, hit.passage.id] };
      return { columnId: col.id, status: "filled", value: bestSentence(hit.passage.text, query), passageIds: [hit.passage.id] };
    }),
  };
}

// ---------------------------------------------------------------------------
// 5. Adversarial case review (structured challenge, never a verdict)

const REVIEW_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["items"],
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["category", "text", "passage_ids"],
        properties: {
          category: { type: "string", enum: ["alternative_explanation", "facts_that_do_not_fit", "untested_assumption", "missing_evidence", "next_question"] },
          text: { type: "string" },
          passage_ids: { type: "array", items: { type: "string" } },
        },
      },
    },
  },
};

const OFFLINE_REVIEW = [
  ["alternative_explanation", "What innocent or alternative explanation fits the same source material? Write it down before testing the working theory."],
  ["facts_that_do_not_fit", "List every accepted assertion that the working theory does not explain. Check the Contradictions tab for open items."],
  ["untested_assumption", "Which identifications, times or sequences rest on a single source? Mark them in the Assertion ledger."],
  ["missing_evidence", "Compare the evidence manifest against what is normally expected for this case type (e.g. dispatch logs, CAD records, video retention requests, HR files)."],
  ["next_question", "What one interview or record request would most change the picture if it came back differently?"],
];

export async function adversarialReview({ caseRec, sources, passages, theory }) {
  const status = aiStatus();
  if (status.mode === "claude") {
    const allowed = new Set(passages.map((p) => p.id));
    const { data, model } = await callClaude({
      system: GUARDRAILS,
      record: renderRecord(caseRec, sources, selectContext(passages, theory || caseRec.title)),
      task: `Challenge the case team's working theory, as a careful opposing reviewer would. Working theory: ${theory || "(not stated - infer the theory the record appears to be built around)"}\n\nList alternative explanations, facts that do not fit, untested assumptions, missing evidence, and next questions. Cite passages where relevant. Do not rate the strength of the case, do not assess guilt or liability, and do not recommend charges, pleas or settlement.`,
      schema: REVIEW_SCHEMA,
      effort: "high",
    });
    return { mode: "claude", model, items: data.items.map((i) => ({ ...i, passage_ids: validIds(i.passage_ids, allowed) })) };
  }
  return { mode: "offline", model: null, items: OFFLINE_REVIEW.map(([category, text]) => ({ category, text, passage_ids: [] })) };
}
