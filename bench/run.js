#!/usr/bin/env node
// Nyaya benchmark runner.
//
// For each fictional case in bench/cases/<slug>/ it starts the real server
// against a throwaway data folder (free port, never 8787, never data/db.json),
// loads the documents through the API, runs the pipeline the way a user would
// (analyze every source -> contradiction scan -> witness_accounts review table
// -> Ask Nyaya for every question) and scores the output against the answer key.
//
// Mode: Claude when ANTHROPIC_API_KEY is set, offline heuristics otherwise.
//   node bench/run.js                 all cases
//   node bench/run.js --case dui-marsh
//   node bench/run.js --offline       force offline even with a key
//   node bench/run.js --keep          keep the temp data folders for inspection
//
// Scoring (see bench/README.md for the full definitions):
//   timeline        an expected event is found when a predicted event has the
//                   same time (+-1 min, or a listed altTime) and cites a passage
//                   from an accepted source. Cite = matched events that cite
//                   the exact expected passage. A second source's copy of an
//                   already-found event counts as a duplicate, not a false
//                   positive. The key lists timed events only, so events with
//                   no time are reported separately (untimed), not scored.
//   contradictions  match on the unordered passage pair, where each side may be
//                   the key's passage or a reviewed alternative that states the
//                   same thing (alsoA / alsoB). A second prediction of a conflict
//                   already found is a duplicate. Cite = predicted pairs whose
//                   two passages are real and from different sources. Extra =
//                   category accuracy on matches.
//   review table    detection: a cell is "positive" when it is filled. Cite =
//                   correct cells that cite an expected passage. Extra = answer
//                   accuracy (keyword groups) on correct cells.
//   questions       P = of the questions Nyaya answered (did not decline),
//                   the share answered correctly (keyword groups); answering an
//                   unanswerable question counts as wrong. R = share of
//                   answerable questions answered correctly with a support
//                   passage cited. Cite = top-1 citation is a support passage.
//                   Extra = citation focus: mean share of cited passages that
//                   are key support passages (a lower bound: answers also cite
//                   context and the other side of a conflict).
//                   Abstention accuracy is reported separately.
//
//   --rescore <results.json> re-scores a saved run (runs saved since
//   2026-12-10 keep what is needed) against the current answer keys, without
//   calling the server or Claude.
import "../server/env.js"; // picks up ANTHROPIC_API_KEY from .env
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startServer, client, BENCH } from "../tests/helpers/server.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const CASES_DIR = path.join(here, "cases");
const RESULTS_DIR = path.join(here, "results");

const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const opt = (f) => (args.includes(f) ? args[args.indexOf(f) + 1] : null);
const useClaude = !!process.env.ANTHROPIC_API_KEY && !flag("--offline");

const norm = (s) => String(s ?? "").toLowerCase().replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();
const ratio = (a, b) => (b ? a / b : null);
const f1 = (p, r) => (p == null || r == null || p + r === 0 ? (p === 0 || r === 0 ? 0 : null) : (2 * p * r) / (p + r));
const toMin = (t) => {
  const m = /^(\d{1,2}):(\d{2})/.exec(t || "");
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
const timeOk = (pred, exp, alts = []) => {
  const p = toMin(pred);
  if (p == null) return false;
  return [exp, ...alts].some((t) => {
    const e = toMin(t);
    const d = Math.abs(p - e);
    return Math.min(d, 1440 - d) <= 1;
  });
};
const keywordsOk = (text, groups = []) => groups.every((g) => g.some((k) => norm(text).includes(norm(k))));

// ---------------------------------------------------------------------------

function loadCase(slug) {
  const dir = path.join(CASES_DIR, slug);
  const key = JSON.parse(fs.readFileSync(path.join(dir, "case.json"), "utf8"));
  for (const d of key.documents) d.text = fs.readFileSync(path.join(dir, "docs", d.file), "utf8");
  return { slug, dir, key };
}

async function runPipeline(api, key, log) {
  const t0 = Date.now();
  const timings = {};
  const lap = (k) => {
    timings[k] = Date.now() - t0 - Object.values(timings).reduce((a, b) => a + b, 0);
  };
  const c = await api.post("/api/cases", { mode: "prosecution", title: key.title, caseNumber: key.caseNumber, jurisdiction: key.jurisdiction, matterType: key.matterType });
  const srcByFile = {};
  for (const d of key.documents) {
    const [s] = await api.upload(c.id, [{ name: d.file, text: d.text }], { kind: d.kind, custodian: d.custodian, origin: "Benchmark" });
    if (s.status !== "processed") throw new Error(`${d.file} was not processed: ${s.status} ${s.error ?? ""}`);
    srcByFile[d.file] = s;
  }
  lap("ingest");
  const errors = [];
  for (const s of Object.values(srcByFile)) {
    const r = await api.call("POST", `/api/sources/${s.id}/analyze`);
    if (!r.ok) errors.push(`analyze ${s.name}: ${r.data?.error ?? r.status}`);
  }
  lap("analyze");
  const scan = await api.call("POST", `/api/cases/${c.id}/contradictions/scan`);
  if (!scan.ok) errors.push(`scan: ${scan.data?.error ?? scan.status}`);
  lap("contradictions");
  const t = await api.post(`/api/cases/${c.id}/tables`, { template: key.table.template });
  const fill = await api.call("POST", `/api/tables/${t.id}/fill`);
  if (!fill.ok) errors.push(`fill: ${fill.data?.error ?? fill.status}`);
  else if (fill.data.errors?.length) errors.push(...fill.data.errors.map((e) => `fill: ${e}`));
  lap("table");
  const answers = {};
  for (const q of key.questions) {
    const r = await api.call("POST", `/api/cases/${c.id}/ask`, { question: q.question });
    if (!r.ok) errors.push(`ask ${q.id}: ${r.data?.error ?? r.status}`);
    answers[q.id] = r.ok ? r.data : { sentences: [], abstained: false, error: r.data?.error };
  }
  lap("questions");
  const bundle = await api.get(`/api/cases/${c.id}`);
  const ledger = await api.get(`/api/cases/${c.id}/ledger`);
  const cost = { calls: ledger.total.calls, usd: ledger.priced ? Math.round(ledger.total.cost * 10000) / 10000 : null };
  for (const e of errors) log(`  ! ${e}`);
  return { caseId: c.id, srcByFile, bundle, tableId: t.id, answers, timings, errors, cost, mode: (fill.ok && fill.data.mode) || answers[key.questions[0].id]?.mode };
}

// Resolve every { source, quote } in the answer key to passage IDs. A quote
// that does not resolve is an answer-key bug, so fail loudly.
function resolver(bundle, srcByFile) {
  const bySource = {};
  for (const p of bundle.passages) (bySource[p.sourceId] ??= []).push(p);
  const problems = [];
  const resolve = ({ source, quote }, where) => {
    const s = srcByFile[source];
    if (!s) {
      problems.push(`${where}: unknown source ${source}`);
      return [];
    }
    const ids = (bySource[s.id] ?? []).filter((p) => norm(p.text).includes(norm(quote))).map((p) => p.id);
    if (!ids.length) problems.push(`${where}: quote not found in ${source}: "${quote}"`);
    return ids;
  };
  return { resolve, problems, sourceOf: (pid) => bundle.passages.find((p) => p.id === pid)?.sourceId };
}

function scoreTimeline(key, run, R) {
  const expected = key.timeline.map((e) => ({
    ...e,
    srcIds: new Set(e.sources.map((s) => run.srcByFile[s.source]?.id)),
    passages: new Set(e.sources.flatMap((s, i) => R.resolve(s, `timeline ${e.id}[${i}]`))),
  }));
  const all = run.bundle.events.map((e) => ({ id: e.id, time: e.time, title: e.title, pids: e.supports.map((s) => s.passageId) }));
  const preds = all.filter((e) => toMin(e.time) != null);
  const untimed = all.filter((e) => toMin(e.time) == null);
  const real = new Set(run.bundle.passages.map((p) => p.id));
  const used = new Set();
  const matches = {};
  for (const pass of ["exact", "source"]) {
    for (const e of expected) {
      if (matches[e.id]) continue;
      const p = preds.find((x) => !used.has(x.id) && timeOk(x.time, e.time, e.altTimes) && (pass === "exact" ? x.pids.some((id) => e.passages.has(id)) : x.pids.some((id) => e.srcIds.has(R.sourceOf(id)))));
      if (p) {
        used.add(p.id);
        matches[e.id] = { pred: p, exactCite: p.pids.some((id) => e.passages.has(id)) };
      }
    }
  }
  const tp = Object.keys(matches).length;
  const citeOk = Object.values(matches).filter((m) => m.exactCite).length;
  // Nyaya keeps each source's version of an event (e.g. report and CAD both
  // give 02:14). A second prediction for an already-found event is a
  // duplicate: not a hit, but not a false positive either.
  const dupes = new Set(preds.filter((x) => !used.has(x.id) && expected.some((e) => matches[e.id] && timeOk(x.time, e.time, e.altTimes) && x.pids.some((id) => e.srcIds.has(R.sourceOf(id))))).map((x) => x.id));
  return {
    tp, fp: preds.length - tp - dupes.size, fn: expected.length - tp, duplicates: dupes.size, predicted: preds.length, expected: expected.length,
    citeOk, citeN: tp, extraOk: null, extraN: 0,
    untimed: untimed.length, untimedCited: untimed.filter((e) => e.pids.length && e.pids.every((id) => real.has(id))).length,
    details: expected.map((e) => ({ id: e.id, time: e.time, event: e.event, found: !!matches[e.id], predicted: matches[e.id] ? { time: matches[e.id].pred.time, title: matches[e.id].pred.title, passages: matches[e.id].pred.pids } : null, exactCite: matches[e.id]?.exactCite ?? false })),
    unmatchedPredictions: preds.filter((p) => !used.has(p.id)).map((p) => ({ time: p.time, title: p.title, passages: p.pids, duplicate: dupes.has(p.id) })),
    untimedPredictions: untimed.map((p) => ({ title: p.title, passages: p.pids })),
  };
}

function scoreContradictions(key, run, R) {
  const pairKey = (a, b) => [a, b].sort().join("|");
  const expected = key.contradictions.map((x) => {
    const as = [x.a, ...(x.alsoA ?? [])].flatMap((q, i) => R.resolve(q, `contradiction ${x.id}.a[${i}]`));
    const bs = [x.b, ...(x.alsoB ?? [])].flatMap((q, i) => R.resolve(q, `contradiction ${x.id}.b[${i}]`));
    return { ...x, keys: new Set(as.flatMap((a) => bs.map((b) => pairKey(a, b)))) };
  });
  const real = new Set(run.bundle.passages.map((p) => p.id));
  const preds = run.bundle.contradictions.map((x) => ({ id: x.id, key: pairKey(x.a, x.b), a: x.a, b: x.b, category: x.category, description: x.description }));
  const used = new Set();
  const details = [];
  let catOk = 0;
  for (const e of expected) {
    const p = preds.find((x) => !used.has(x.id) && e.keys.has(x.key));
    if (p) {
      used.add(p.id);
      if (p.category === e.category) catOk++;
    }
    details.push({ id: e.id, category: e.category, note: e.note, found: !!p, predictedCategory: p?.category ?? null });
  }
  const tp = used.size;
  // Another prediction of a conflict already found (same conflict, other
  // passages from the key or its alternatives): not a hit, not a false positive.
  const found = expected.filter((e) => details.find((d) => d.id === e.id)?.found);
  const dupes = new Set(preds.filter((p) => !used.has(p.id) && found.some((e) => e.keys.has(p.key))).map((p) => p.id));
  const valid = preds.filter((p) => real.has(p.a) && real.has(p.b) && R.sourceOf(p.a) !== R.sourceOf(p.b)).length;
  return {
    tp, fp: preds.length - tp - dupes.size, fn: expected.length - tp, duplicates: dupes.size, predicted: preds.length, expected: expected.length,
    citeOk: valid, citeN: preds.length, extraOk: catOk, extraN: tp, details,
    unmatchedPredictions: preds.filter((p) => !used.has(p.id)).map((p) => ({ a: p.a, b: p.b, category: p.category, description: p.description, duplicate: dupes.has(p.id) })),
  };
}

function scoreTable(key, run, R) {
  const table = run.bundle.tables.find((t) => t.id === run.tableId);
  let tp = 0, fp = 0, fn = 0, tn = 0, citeOk = 0, ansOk = 0;
  const details = [];
  for (const [file, cols] of Object.entries(key.table.rows)) {
    const s = run.srcByFile[file];
    for (const [colId, exp] of Object.entries(cols)) {
      const cell = table.cells[`${s.id}::${colId}`] ?? { status: "missing", value: "", passageIds: [] };
      const predFilled = cell.status === "filled";
      const d = { row: file, column: colId, expected: exp ? "filled" : "not_stated", predicted: cell.status, value: cell.value };
      if (exp) {
        const qids = new Set(exp.quotes.flatMap((q, i) => R.resolve({ source: file, quote: q }, `table ${file}.${colId}[${i}]`)));
        if (predFilled) {
          tp++;
          d.citationOk = cell.passageIds.some((id) => qids.has(id));
          d.answerOk = keywordsOk(cell.value, exp.keywords);
          if (d.citationOk) citeOk++;
          if (d.answerOk) ansOk++;
        } else fn++;
      } else if (predFilled) fp++;
      else tn++;
      details.push(d);
    }
  }
  return { tp, fp, fn, tn, predicted: tp + fp, expected: tp + fn, citeOk, citeN: tp, extraOk: ansOk, extraN: tp, details };
}

function scoreQuestions(key, run, R) {
  let precSum = 0, n = 0, hit = 0, top1 = 0, ansOk = 0, abstainOk = 0, abstainN = 0, answered = 0, answeredOk = 0, correctCited = 0, hardN = 0, hardOk = 0;
  const details = [];
  for (const q of key.questions) {
    const a = run.answers[q.id];
    const cited = [...new Set(a.sentences.flatMap((s) => s.passageIds ?? []))];
    const first = a.sentences[0]?.passageIds?.[0] ?? null;
    const text = a.sentences.map((s) => s.text).join(" ");
    const support = new Set(q.support.flatMap((s, i) => R.resolve(s, `question ${q.id}[${i}]`)));
    if (q.abstain) {
      abstainN++;
      const ok = !!a.abstained || a.sentences.every((s) => s.kind === "gap");
      if (ok) abstainOk++;
      else answered++; // answered a question the record cannot answer: wrong
      if (q.hard) { hardN++; if (ok) hardOk++; }
      details.push({ id: q.id, hard: !!q.hard, question: q.question, abstain: true, abstained: !!a.abstained, correct: ok, cited });
      continue;
    }
    n++;
    const good = cited.filter((id) => support.has(id)).length;
    const prec = cited.length ? good / cited.length : 0;
    precSum += prec;
    if (good) hit++;
    if (first && support.has(first)) top1++;
    const ok = !a.abstained && keywordsOk(text, q.keywords);
    if (ok) ansOk++;
    if (!a.abstained) answered++;
    if (ok) answeredOk++;
    if (ok && good) correctCited++;
    if (q.hard) { hardN++; if (ok && good) hardOk++; }
    details.push({ id: q.id, hard: !!q.hard, question: q.question, answerOk: ok, supportCited: good > 0, top1Ok: !!first && support.has(first), citationPrecision: Number(prec.toFixed(3)), cited, abstained: !!a.abstained, answer: text.slice(0, 400) });
  }
  return { n, precSum, hit, top1, ansOk, abstainOk, abstainN, answered, answeredOk, correctCited, hardN, hardOk, details };
}

function metrics(task, s) {
  if (task === "questions") {
    const P = ratio(s.answeredOk, s.answered), Rr = ratio(s.correctCited, s.n);
    return { precision: P, recall: Rr, f1: f1(P, Rr), citation: ratio(s.top1, s.n), extra: ratio(s.precSum, s.n), abstention: ratio(s.abstainOk, s.abstainN), hard: ratio(s.hardOk, s.hardN), counts: { hardN: s.hardN ?? 0, hardOk: s.hardOk ?? 0, questions: s.n, answered: s.answered, answeredOk: s.answeredOk, correctCited: s.correctCited, supportCited: s.hit, top1: s.top1, answerOk: s.ansOk, abstainOk: s.abstainOk, abstainN: s.abstainN } };
  }
  const P = s.tp + s.fp ? s.tp / (s.tp + s.fp) : null;
  const Rr = s.tp + s.fn ? s.tp / (s.tp + s.fn) : null;
  return { precision: P, recall: Rr, f1: f1(P, Rr), citation: ratio(s.citeOk, s.citeN), extra: ratio(s.extraOk, s.extraN), counts: { tp: s.tp, fp: s.fp, fn: s.fn, duplicates: s.duplicates ?? 0, untimed: s.untimed ?? 0, untimedCited: s.untimedCited ?? 0, predicted: s.predicted, expected: s.expected } };
}

const TASKS = ["timeline", "contradictions", "table", "questions"];
const EXTRA = { timeline: "", contradictions: "category", table: "answer", questions: "focus" };

function sumScores(list, task) {
  const out = {};
  for (const s of list) for (const [k, v] of Object.entries(s)) if (typeof v === "number") out[k] = (out[k] ?? 0) + v;
  return metrics(task, out);
}

const pct = (x) => (x == null ? "  –  " : `${(x * 100).toFixed(0).padStart(3)}%`);

function printTable(rows) {
  const head = ["Case", "Task", "P", "R", "F1", "Cite", "Extra", "Counts"];
  const body = rows.map((r) => [r.case, r.task, pct(r.m.precision), pct(r.m.recall), pct(r.m.f1), pct(r.m.citation), r.m.extra == null ? "  –  " : `${pct(r.m.extra)} ${EXTRA[r.task]}`, r.counts]);
  const w = head.map((h, i) => Math.max(h.length, ...body.map((b) => String(b[i]).length)));
  const line = (cells) => cells.map((c, i) => String(c).padEnd(w[i])).join("  ");
  console.log(line(head));
  console.log(w.map((x) => "-".repeat(x)).join("  "));
  for (const b of body) console.log(line(b));
}

const countStr = (task, m) => (task === "questions"
  ? `${m.counts.questions}q, ${m.counts.answeredOk}/${m.counts.answered} answered right, abstain ${m.counts.abstainOk}/${m.counts.abstainN}${m.counts.hardN ? `, hard ${m.counts.hardOk}/${m.counts.hardN}` : ""}`
  : `tp ${m.counts.tp} fp ${m.counts.fp} fn ${m.counts.fn}${m.counts.duplicates ? ` dup ${m.counts.duplicates}` : ""}${m.counts.untimed ? ` untimed ${m.counts.untimed}` : ""}`);

// ---------------------------------------------------------------------------

// What a saved run keeps so it can be re-scored later without calling the
// server or Claude again.
function replayOf(run) {
  const table = run.bundle.tables.find((t) => t.id === run.tableId);
  return {
    srcByFile: Object.fromEntries(Object.entries(run.srcByFile).map(([f, s]) => [f, { id: s.id }])),
    tableId: run.tableId,
    bundle: {
      passages: run.bundle.passages.map((p) => ({ id: p.id, sourceId: p.sourceId, text: p.text })),
      events: run.bundle.events.map((e) => ({ id: e.id, time: e.time, title: e.title, supports: e.supports.map((s) => ({ passageId: s.passageId })) })),
      contradictions: run.bundle.contradictions.map((x) => ({ id: x.id, a: x.a, b: x.b, category: x.category, description: x.description })),
      tables: table ? [{ id: table.id, cells: table.cells }] : [],
    },
    answers: Object.fromEntries(Object.entries(run.answers).map(([id, a]) => [id, { abstained: !!a.abstained, sentences: (a.sentences ?? []).map((s) => ({ text: s.text, kind: s.kind, passageIds: s.passageIds ?? [] })) }])),
  };
}

function scoreRun(slug, key, run) {
  const R = resolver(run.bundle, run.srcByFile);
  const raw = { timeline: scoreTimeline(key, run, R), contradictions: scoreContradictions(key, run, R), table: scoreTable(key, run, R), questions: scoreQuestions(key, run, R) };
  const tasks = Object.fromEntries(TASKS.map((t) => [t, { ...metrics(t, raw[t]), details: raw[t].details, unmatchedPredictions: raw[t].unmatchedPredictions, ...(raw[t].untimedPredictions ? { untimedPredictions: raw[t].untimedPredictions } : {}) }]));
  return { raw, tasks, problems: R.problems.map((p) => `${slug}: ${p}`) };
}

function report({ results, keyProblems, modeSeen, modelSeen, started, extra = {} }) {
  if (keyProblems.length) {
    console.error(`\nAnswer-key problems (fix the key, scores below are unreliable):\n  ${keyProblems.join("\n  ")}`);
    process.exitCode = 2;
  }
  console.log("");
  const rows = [];
  for (const r of results) for (const t of TASKS) rows.push({ case: r.slug, task: t, m: r.tasks[t], counts: countStr(t, r.tasks[t]) });
  const overall = Object.fromEntries(TASKS.map((t) => [t, sumScores(results.map((r) => r.raw[t]), t)]));
  for (const t of TASKS) rows.push({ case: "ALL", task: t, m: overall[t], counts: countStr(t, overall[t]) });
  printTable(rows);
  const f1s = TASKS.map((t) => overall[t].f1 ?? 0);
  const macroF1 = f1s.reduce((a, b) => a + b, 0) / f1s.length;
  console.log(`\nMacro F1 over the four tasks: ${(macroF1 * 100).toFixed(1)}%   (mode ${modeSeen}${modelSeen ? ` / ${modelSeen}` : ""})`);
  const hq = overall.questions.counts;
  const spent = results.reduce((a, r) => a + (r.cost?.usd ?? 0), 0);
  if (results.some((r) => r.cost?.calls)) console.log(`Estimated Claude cost of this run: $${spent.toFixed(2)} at list prices`);
  if (hq.hardN) console.log(`Hard questions (multi-step, conflicting sources, traps): ${hq.hardOk}/${hq.hardN} right (${((100 * hq.hardOk) / hq.hardN).toFixed(0)}%)`);
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  const file = path.join(RESULTS_DIR, `${started.toISOString().replace(/[:.]/g, "-")}${modeSeen ? `-${modeSeen}` : ""}${extra.rescoredFrom ? "-rescored" : ""}.json`);
  const out = {
    startedAt: started.toISOString(),
    finishedAt: new Date().toISOString(),
    mode: modeSeen,
    model: modelSeen,
    node: process.version,
    ...extra,
    macroF1,
    overall,
    answerKeyProblems: keyProblems,
    cases: results.map(({ raw, ...r }) => r),
  };
  fs.writeFileSync(file, JSON.stringify(out, null, 2));
  console.log(`Results written to ${path.relative(process.cwd(), file)}`);
}

function rescore(fileArg) {
  const saved = JSON.parse(fs.readFileSync(fileArg, "utf8"));
  const missing = saved.cases.filter((c) => !c.replay).map((c) => c.slug);
  if (missing.length) {
    console.error(`${fileArg} has no saved run data for: ${missing.join(", ")}. Only runs saved since 2026-12-10 can be re-scored; run the benchmark again instead.`);
    process.exit(1);
  }
  console.log(`Re-scoring ${path.basename(fileArg)} (${saved.mode}${saved.model ? ` / ${saved.model}` : ""}, run ${saved.startedAt}) against the current answer keys\n`);
  let keyProblems = [];
  const results = saved.cases.map((c) => {
    const { key } = loadCase(c.slug);
    const s = scoreRun(c.slug, key, c.replay);
    keyProblems = keyProblems.concat(s.problems);
    return { ...c, raw: s.raw, tasks: s.tasks };
  });
  report({ results, keyProblems, modeSeen: saved.mode, modelSeen: saved.model, started: new Date(), extra: { rescoredFrom: path.basename(fileArg), originalRunStartedAt: saved.startedAt } });
}

async function main() {
  if (opt("--rescore")) return rescore(opt("--rescore"));
  const slugs = opt("--case") ? [opt("--case")] : fs.readdirSync(CASES_DIR).filter((d) => fs.existsSync(path.join(CASES_DIR, d, "case.json"))).sort();
  console.log(`Nyaya benchmark: ${slugs.length} case(s), mode ${useClaude ? "claude (ANTHROPIC_API_KEY set)" : "offline"}\n`);
  const started = new Date();
  const results = [];
  let keyProblems = [];
  let modeSeen = null;
  let modelSeen = null;
  for (const slug of slugs) {
    const { key } = loadCase(slug);
    process.stdout.write(`- ${slug}: `);
    const srv = await startServer({ offline: !useClaude });
    try {
      const api = client(srv.url, BENCH);
      const status = await api.get("/api/status");
      modeSeen = status.ai.mode;
      modelSeen = status.ai.model;
      if (useClaude && status.ai.mode !== "claude") throw new Error(`expected Claude mode but server reports ${status.ai.mode}: ${status.ai.reason}`);
      const run = await runPipeline(api, key, (m) => console.log(m));
      const { raw, tasks, problems } = scoreRun(slug, key, run);
      keyProblems = keyProblems.concat(problems);
      results.push({ slug, title: key.title, documents: key.documents.length, timingsMs: run.timings, errors: run.errors, cost: run.cost, raw, tasks, replay: replayOf(run) });
      console.log(`done in ${(Object.values(run.timings).reduce((a, b) => a + b, 0) / 1000).toFixed(1)}s${run.cost.calls ? `, ${run.cost.calls} Claude calls${run.cost.usd != null ? `, est. $${run.cost.usd.toFixed(2)}` : ""}` : ""}`);
    } finally {
      if (flag("--keep")) console.log(`  data kept in ${srv.dir}`);
      await srv.stop({ keep: flag("--keep") });
    }
  }

  report({ results, keyProblems, modeSeen, modelSeen, started });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
