import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import express from "express";
import multer from "multer";
import * as store from "./store.js";
import { ingestFile } from "./ingest.js";
import { seed } from "./seed.js";
import * as ai from "./ai.js";
import { renderReport, toCsv } from "./export.js";
import { TEMPLATES, cellKey, needsFill, rowsFor, slug } from "./tables.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8787);

store.load();
if (store.isEmpty() || process.argv.includes("--reseed") || process.argv.includes("--reseed-only")) {
  const dbFile = path.join(store.DATA_DIR, "db.json");
  if (!store.isEmpty() && fs.existsSync(dbFile)) {
    fs.copyFileSync(dbFile, path.join(store.DATA_DIR, "db.backup.json"));
    console.log("Saved previous data to data/db.backup.json");
  }
  await seed();
  console.log("Seeded demo cases.");
  if (process.argv.includes("--reseed-only")) process.exit(0);
}

const app = express();
app.use(express.json({ limit: "2mb" }));
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024, files: 50 } });

// "Acting as" identity. This is a prototype stand-in for real authentication;
// it attributes audit entries but does not enforce access control.
function actor(req) {
  const name = decodeURIComponent(req.get("x-nyaya-user") || "Unknown user");
  const role = decodeURIComponent(req.get("x-nyaya-role") || "Unknown role");
  return { name, role };
}

const wrap = (fn) => (req, res) =>
  Promise.resolve()
    .then(() => fn(req, res))
    .catch((err) => {
    if (!err.status || err.status >= 500) console.error(err);
    res.status(err.status || 500).json({ error: err.message || String(err) });
  });

function need(collection, id) {
  const rec = store.get(collection, id);
  if (!rec) throw Object.assign(new Error(`${collection} ${id} not found`), { status: 404 });
  return rec;
}

function bad(msg) {
  return Object.assign(new Error(msg), { status: 400 });
}

function caseData(caseId) {
  return {
    sources: store.all("sources", { caseId }),
    passages: store.all("passages", { caseId }),
  };
}

// ---------------------------------------------------------------------------
app.get("/api/status", (req, res) => res.json({ ai: ai.aiStatus(), version: "0.1.0" }));

app.get("/api/cases", (req, res) => {
  res.json(
    store.all("cases").map((c) => ({
      ...c,
      counts: {
        sources: store.all("sources", { caseId: c.id }).length,
        failed: store.all("sources", { caseId: c.id }).filter((s) => !["processed", "duplicate"].includes(s.status)).length,
        unreviewed: store.all("assertions", { caseId: c.id }).filter((a) => a.status === "unreviewed").length,
        openContradictions: store.all("contradictions", { caseId: c.id }).filter((x) => x.disposition === "open").length,
        pendingDisclosures: store.all("disclosures", { caseId: c.id }).filter((d) => d.status === "pending_review").length,
      },
    })),
  );
});

app.post("/api/cases", wrap((req, res) => {
  const { mode, title, caseNumber = "", jurisdiction = "", matterType = "" } = req.body;
  if (!["prosecution", "professional"].includes(mode)) throw bad("mode must be prosecution or professional");
  if (!title?.trim()) throw bad("title is required");
  const c = store.insert("cases", { mode, title: title.trim(), caseNumber, jurisdiction, matterType, status: "Open", createdAt: new Date().toISOString(), team: [], deadlines: [], expected: [] });
  store.audit(c.id, actor(req), "case.created", c.id, { title: c.title });
  res.json(c);
}));

app.get("/api/cases/:id", wrap((req, res) => {
  const c = need("cases", req.params.id);
  const caseId = c.id;
  res.json({
    case: c,
    ...caseData(caseId),
    assertions: store.all("assertions", { caseId }),
    events: store.all("events", { caseId }),
    issues: store.all("issues", { caseId }),
    contradictions: store.all("contradictions", { caseId }),
    disclosures: store.all("disclosures", { caseId }),
    qa: store.all("qa", { caseId }).slice(-30),
    tables: store.all("tables", { caseId }),
    templates: Object.entries(TEMPLATES).filter(([, t]) => !t.mode || t.mode === c.mode).map(([id, t]) => ({ id, title: t.title, columns: t.columns })),
  });
}));

app.patch("/api/cases/:id", wrap((req, res) => {
  const c = need("cases", req.params.id);
  const allowed = ["title", "caseNumber", "jurisdiction", "matterType", "status", "expected", "deadlines", "team"];
  const patch = Object.fromEntries(Object.entries(req.body).filter(([k]) => allowed.includes(k)));
  const before = Object.fromEntries(Object.keys(patch).map((k) => [k, c[k]]));
  store.update("cases", c.id, patch);
  store.audit(c.id, actor(req), "case.updated", c.id, { before, after: patch });
  res.json(c);
}));

// Investigation board: card positions, sticky notes and hand-drawn threads.
// Positions are layout only and are not audited; notes and threads are work
// product, so additions and removals are.
app.put("/api/cases/:id/board", wrap((req, res) => {
  const c = need("cases", req.params.id);
  const prev = c.board ?? { positions: {}, notes: [], links: [] };
  const { positions = prev.positions, notes = prev.notes, links = prev.links } = req.body ?? {};
  if (typeof positions !== "object" || !Array.isArray(notes) || !Array.isArray(links)) throw bad("Invalid board payload");
  const clean = {
    positions: Object.fromEntries(Object.entries(positions).filter(([, p]) => Number.isFinite(p?.x) && Number.isFinite(p?.y)).map(([k, p]) => [k, { x: Math.round(p.x), y: Math.round(p.y) }])),
    notes: notes.map((n) => ({ id: String(n.id), text: String(n.text ?? "").slice(0, 2000), color: String(n.color ?? "yellow"), by: n.by ?? actor(req).name })),
    links: links.filter((l) => l.from && l.to && l.from !== l.to).map((l) => ({ id: String(l.id), from: String(l.from), to: String(l.to), label: String(l.label ?? "").slice(0, 200), by: l.by ?? actor(req).name })),
  };
  const ids = (xs) => new Set(xs.map((x) => x.id));
  const diff = (a, b) => [...ids(a)].filter((id) => !ids(b).has(id));
  const changes = {
    notesAdded: diff(clean.notes, prev.notes), notesRemoved: diff(prev.notes, clean.notes),
    linksAdded: clean.links.filter((l) => !ids(prev.links).has(l.id)).map((l) => `${l.from} → ${l.to}${l.label ? ` (${l.label})` : ""}`),
    linksRemoved: diff(prev.links, clean.links),
  };
  store.update("cases", c.id, { board: clean });
  if (Object.values(changes).some((x) => x.length)) store.audit(c.id, actor(req), "board.updated", c.id, Object.fromEntries(Object.entries(changes).filter(([, v]) => v.length)));
  res.json(clean);
}));

app.get("/api/cases/:id/audit", wrap((req, res) => {
  need("cases", req.params.id);
  res.json(store.all("audit", { caseId: req.params.id }).slice().reverse());
}));

// ---------------------------------------------------------------------------
// Sources

app.post("/api/cases/:id/sources", upload.array("files"), wrap(async (req, res) => {
  const c = need("cases", req.params.id);
  if (!req.files?.length) throw bad("No files received");
  const out = [];
  for (const f of req.files) {
    const originalName = Buffer.from(f.originalname, "latin1").toString("utf8");
    out.push(await ingestFile({ caseId: c.id, originalName, buffer: f.buffer, mime: f.mimetype, meta: { kind: req.body.kind, custodian: req.body.custodian, origin: req.body.origin || "Upload" }, actor: actor(req) }));
  }
  res.json(out);
}));

app.get("/api/sources/:id/original", wrap((req, res) => {
  const s = need("sources", req.params.id);
  store.audit(s.caseId, actor(req), "source.original_viewed", s.id, { name: s.name });
  res.download(path.join(store.FILES_DIR, s.storedAs), s.name);
}));

app.post("/api/sources/:id/analyze", wrap(async (req, res) => {
  const s = need("sources", req.params.id);
  if (s.status !== "processed") throw bad(`Source is "${s.status}" and has no indexed text to analyse.`);
  const c = need("cases", s.caseId);
  const { sources, passages } = caseData(c.id);
  const result = await ai.extractFromSource({ caseRec: c, sources, source: s, passages });
  const existingText = new Set(store.all("assertions", { caseId: c.id }).map((a) => a.text.toLowerCase()));
  const method = result.mode === "claude" ? "ai" : "heuristic";
  let nA = 0;
  let nE = 0;
  for (const a of result.assertions) {
    if (existingText.has(a.text.toLowerCase())) continue;
    store.insert("assertions", { caseId: c.id, text: a.text, attributedTo: a.attributed_to, kind: a.kind, method, model: result.model, confidence: a.confidence, support: a.passage_ids, conflicts: [], status: "unreviewed", history: [], createdAt: new Date().toISOString(), fromSource: s.id }, { persist: false });
    nA++;
  }
  for (const e of result.events) {
    store.insert("events", { caseId: c.id, title: e.title, date: e.date, time: e.time, supports: e.passage_ids.map((id) => ({ passageId: id, claimedTime: e.time_text })), state: "unreviewed", location: e.location, actors: e.actors, note: "", method, model: result.model }, { persist: false });
    nE++;
  }
  store.audit(c.id, actor(req), "source.analyzed", s.id, { mode: result.mode, model: result.model, assertions: nA, events: nE }, { persist: false });
  store.save();
  res.json({ mode: result.mode, model: result.model, assertions: nA, events: nE });
}));

// ---------------------------------------------------------------------------
// Ask Nyaya, contradiction scan, adversarial review

app.post("/api/cases/:id/ask", wrap(async (req, res) => {
  const c = need("cases", req.params.id);
  const question = String(req.body.question || "").trim();
  if (!question) throw bad("question is required");
  const { sources, passages } = caseData(c.id);
  const answer = await ai.answerQuestion({ caseRec: c, sources, passages, question });
  const rec = store.insert("qa", { caseId: c.id, question, ...answer, askedBy: actor(req).name, at: new Date().toISOString() });
  store.audit(c.id, actor(req), "nyaya.asked", rec.id, { question, mode: answer.mode, model: answer.model, abstained: answer.abstained });
  res.json(rec);
}));

app.post("/api/cases/:id/contradictions/scan", wrap(async (req, res) => {
  const c = need("cases", req.params.id);
  const { sources, passages } = caseData(c.id);
  const result = await ai.findContradictions({ caseRec: c, sources, passages, events: store.all("events", { caseId: c.id }) });
  const existing = store.all("contradictions", { caseId: c.id });
  const key = (a, b) => [a, b].sort().join("|");
  const seen = new Set(existing.map((x) => key(x.a, x.b)));
  let added = 0;
  for (const x of result.contradictions) {
    if (seen.has(key(x.passage_a, x.passage_b))) continue;
    seen.add(key(x.passage_a, x.passage_b));
    store.insert("contradictions", { caseId: c.id, a: x.passage_a, b: x.passage_b, category: x.category, description: x.description, disposition: "open", rationale: "", reviewer: null, reviewedAt: null, method: result.mode === "claude" ? "ai" : "heuristic", model: result.model }, { persist: false });
    added++;
  }
  store.audit(c.id, actor(req), "contradictions.scanned", c.id, { mode: result.mode, model: result.model, found: result.contradictions.length, added }, { persist: false });
  store.save();
  res.json({ mode: result.mode, model: result.model, found: result.contradictions.length, added, note: result.note ?? null });
}));

app.post("/api/cases/:id/challenge", wrap(async (req, res) => {
  const c = need("cases", req.params.id);
  const { sources, passages } = caseData(c.id);
  const result = await ai.adversarialReview({ caseRec: c, sources, passages, theory: String(req.body.theory || "") });
  store.audit(c.id, actor(req), "nyaya.challenge", c.id, { mode: result.mode, model: result.model, items: result.items.length });
  res.json(result);
}));

// ---------------------------------------------------------------------------
// Assertion ledger

app.post("/api/cases/:id/assertions", wrap((req, res) => {
  const c = need("cases", req.params.id);
  const { text, attributedTo = "", support = [], kind = "fact" } = req.body;
  if (!text?.trim()) throw bad("text is required");
  const valid = support.filter((id) => store.get("passages", id)?.caseId === c.id);
  if (!valid.length) throw bad("An assertion must cite at least one passage from this case.");
  const a = store.insert("assertions", { caseId: c.id, text: text.trim(), attributedTo, kind, method: "manual", model: null, confidence: 1, support: valid, conflicts: [], status: "unreviewed", history: [], createdAt: new Date().toISOString(), createdBy: actor(req).name });
  store.audit(c.id, actor(req), "assertion.created", a.id, { text: a.text, support: valid });
  res.json(a);
}));

const ASSERTION_ACTIONS = { accept: "accepted", reject: "rejected", flag: "flagged", edit: "edited", reopen: "unreviewed" };

app.patch("/api/assertions/:id", wrap((req, res) => {
  const a = need("assertions", req.params.id);
  const { action, text, note = "" } = req.body;
  const status = ASSERTION_ACTIONS[action];
  if (!status) throw bad(`action must be one of ${Object.keys(ASSERTION_ACTIONS).join(", ")}`);
  if ((action === "reject" || action === "flag") && !note.trim()) throw bad("A reason is required to reject or flag.");
  const who = actor(req);
  const before = { status: a.status, text: a.text };
  const patch = { status };
  if (action === "edit") {
    if (!text?.trim()) throw bad("Edited text is required.");
    patch.text = text.trim();
  }
  a.history.push({ at: new Date().toISOString(), by: who.name, role: who.role, action: status, note, before: action === "edit" ? before.text : undefined });
  store.update("assertions", a.id, patch);
  store.audit(a.caseId, who, `assertion.${status}`, a.id, { before, after: { status, text: patch.text ?? a.text }, note });
  res.json(a);
}));

// ---------------------------------------------------------------------------
// Timeline

app.post("/api/cases/:id/events", wrap((req, res) => {
  const c = need("cases", req.params.id);
  const { title, date = "", time = "", passageId, claimedTime = "", note = "" } = req.body;
  if (!title?.trim()) throw bad("title is required");
  if (!passageId || store.get("passages", passageId)?.caseId !== c.id) throw bad("An event must cite a passage from this case.");
  const e = store.insert("events", { caseId: c.id, title: title.trim(), date, time, supports: [{ passageId, claimedTime }], state: "unreviewed", location: "", actors: [], note, method: "manual" });
  store.audit(c.id, actor(req), "event.created", e.id, { title: e.title });
  res.json(e);
}));

app.patch("/api/events/:id", wrap((req, res) => {
  const e = need("events", req.params.id);
  const allowed = ["state", "note", "title", "date", "time"];
  const patch = Object.fromEntries(Object.entries(req.body).filter(([k]) => allowed.includes(k)));
  if (patch.state && !["unreviewed", "confirmed", "disputed", "rejected"].includes(patch.state)) throw bad("invalid state");
  if (req.body.addSupport) {
    const { passageId, claimedTime = "" } = req.body.addSupport;
    if (store.get("passages", passageId)?.caseId !== e.caseId) throw bad("Passage not in this case.");
    patch.supports = [...e.supports, { passageId, claimedTime }];
  }
  const before = Object.fromEntries(Object.keys(patch).map((k) => [k, e[k]]));
  store.update("events", e.id, patch);
  store.audit(e.caseId, actor(req), "event.updated", e.id, { before, after: patch });
  res.json(e);
}));

// ---------------------------------------------------------------------------
// Issues / elements matrix

app.post("/api/cases/:id/issues", wrap((req, res) => {
  const c = need("cases", req.params.id);
  const { label, description = "", authority = "", kind = c.mode === "prosecution" ? "element" : "issue" } = req.body;
  if (!label?.trim()) throw bad("label is required");
  const i = store.insert("issues", { caseId: c.id, label: label.trim(), kind, description, authority, links: [], missing: [], questions: [] });
  store.audit(c.id, actor(req), "issue.created", i.id, { label: i.label });
  res.json(i);
}));

app.patch("/api/issues/:id", wrap((req, res) => {
  const i = need("issues", req.params.id);
  const patch = {};
  if (req.body.addLink) {
    const { passageId, relation } = req.body.addLink;
    if (!["supporting", "contrary"].includes(relation)) throw bad("relation must be supporting or contrary");
    if (store.get("passages", passageId)?.caseId !== i.caseId) throw bad("Passage not in this case.");
    if (!i.links.some((l) => l.passageId === passageId && l.relation === relation)) patch.links = [...i.links, { passageId, relation }];
  }
  if (req.body.removeLink) patch.links = i.links.filter((l) => !(l.passageId === req.body.removeLink.passageId && l.relation === req.body.removeLink.relation));
  if (req.body.addMissing) patch.missing = [...i.missing, String(req.body.addMissing)];
  if (req.body.addQuestion) patch.questions = [...i.questions, String(req.body.addQuestion)];
  if (req.body.removeMissing != null) patch.missing = i.missing.filter((_, idx) => idx !== req.body.removeMissing);
  if (req.body.removeQuestion != null) patch.questions = i.questions.filter((_, idx) => idx !== req.body.removeQuestion);
  for (const k of ["label", "description", "authority"]) if (req.body[k] != null) patch[k] = req.body[k];
  const before = Object.fromEntries(Object.keys(patch).map((k) => [k, i[k]]));
  store.update("issues", i.id, patch);
  store.audit(i.caseId, actor(req), "issue.updated", i.id, { before, after: patch });
  res.json(i);
}));

// ---------------------------------------------------------------------------
// Contradictions

app.patch("/api/contradictions/:id", wrap((req, res) => {
  const x = need("contradictions", req.params.id);
  const { disposition, rationale = "" } = req.body;
  if (!["open", "material", "not_material", "needs_investigation", "not_a_conflict"].includes(disposition)) throw bad("invalid disposition");
  if (disposition !== "open" && !rationale.trim()) throw bad("A rationale is required for a disposition.");
  const who = actor(req);
  const before = { disposition: x.disposition, rationale: x.rationale };
  store.update("contradictions", x.id, { disposition, rationale, reviewer: who.name, reviewedAt: new Date().toISOString() });
  store.audit(x.caseId, who, "contradiction.reviewed", x.id, { before, after: { disposition, rationale } });
  res.json(x);
}));

// ---------------------------------------------------------------------------
// Disclosure review queue (prosecution). Nyaya never decides; a named
// attorney records the decision and rationale.

const DECIDER = /attorney|dda|prosecutor|supervis|counsel|partner|associate/i;

app.post("/api/cases/:id/disclosures", wrap((req, res) => {
  const c = need("cases", req.params.id);
  const { passageId, concern, note = "" } = req.body;
  if (store.get("passages", passageId)?.caseId !== c.id) throw bad("Passage not in this case.");
  const who = actor(req);
  const d = store.insert("disclosures", { caseId: c.id, passageId, concern, note, status: "pending_review", flaggedBy: who.name, flaggedAt: new Date().toISOString(), decidedBy: null, decidedAt: null, rationale: "", productionId: null });
  store.audit(c.id, who, "disclosure.flagged", d.id, { passageId, concern, note });
  res.json(d);
}));

app.patch("/api/disclosures/:id", wrap((req, res) => {
  const d = need("disclosures", req.params.id);
  const { status, rationale = "", productionId = null } = req.body;
  if (!["pending_review", "disclose", "do_not_disclose", "needs_supervisor"].includes(status)) throw bad("invalid status");
  const who = actor(req);
  if (["disclose", "do_not_disclose"].includes(status)) {
    if (!DECIDER.test(who.role)) throw Object.assign(new Error(`Disclosure decisions must be recorded by an attorney. Current role: ${who.role}.`), { status: 403 });
    if (!rationale.trim()) throw bad("A rationale is required for a disclosure decision.");
  }
  const before = { status: d.status, rationale: d.rationale, productionId: d.productionId };
  store.update("disclosures", d.id, { status, rationale, productionId, decidedBy: status === "pending_review" ? null : who.name, decidedAt: status === "pending_review" ? null : new Date().toISOString() });
  store.audit(d.caseId, who, "disclosure.decided", d.id, { before, after: { status, rationale, productionId } });
  res.json(d);
}));

// Manual contradiction, e.g. flagged from two cells of a review table.
app.post("/api/cases/:id/contradictions", wrap((req, res) => {
  const c = need("cases", req.params.id);
  const { a, b, category = "direct_conflict", description = "" } = req.body;
  for (const id of [a, b]) if (store.get("passages", id)?.caseId !== c.id) throw bad("Both passages must belong to this case.");
  if (a === b) throw bad("Pick two different passages.");
  if (!ai.CX_CATEGORIES.includes(category)) throw bad("invalid category");
  if (!description.trim()) throw bad("Describe how the two passages differ.");
  const key = [a, b].sort().join("|");
  if (store.all("contradictions", { caseId: c.id }).some((x) => [x.a, x.b].sort().join("|") === key)) throw bad("These two passages are already paired in Contradictions.");
  const x = store.insert("contradictions", { caseId: c.id, a, b, category, description: description.trim(), disposition: "open", rationale: "", reviewer: null, reviewedAt: null, method: "manual", model: null, createdBy: actor(req).name });
  store.audit(c.id, actor(req), "contradiction.created", x.id, { a, b, category, description: x.description });
  res.json(x);
}));

// ---------------------------------------------------------------------------
// Review tables

function cleanColumns(cols, existing = []) {
  const taken = new Set(existing.map((c) => c.id));
  return (cols || []).map((col) => {
    const lbl = String(col.label ?? "").trim().slice(0, 60);
    const question = String(col.question ?? "").trim().slice(0, 500);
    if (!lbl || !question) throw bad("Each column needs a label and a question.");
    let id = col.id && !taken.has(col.id) ? slug(col.id) : slug(lbl);
    while (taken.has(id)) id += "_";
    taken.add(id);
    return { id, label: lbl, question, kind: col.kind === "time" ? "time" : "text" };
  });
}

app.post("/api/cases/:id/tables", wrap((req, res) => {
  const c = need("cases", req.params.id);
  const tpl = TEMPLATES[req.body.template] ?? TEMPLATES.blank;
  const title = String(req.body.title || tpl.title).trim().slice(0, 120);
  const columns = cleanColumns(req.body.columns ?? tpl.columns);
  const rows = Array.isArray(req.body.rows) ? req.body.rows.filter((id) => store.get("sources", id)?.caseId === c.id) : "all";
  const t = store.insert("tables", { caseId: c.id, title, columns, rows, cells: {}, createdBy: actor(req).name, createdAt: new Date().toISOString() });
  store.audit(c.id, actor(req), "table.created", t.id, { title, columns: columns.map((x) => x.label), rows: rows === "all" ? "all processed sources" : rows.length });
  res.json(t);
}));

app.patch("/api/tables/:id", wrap((req, res) => {
  const t = need("tables", req.params.id);
  const before = { title: t.title, columns: t.columns.map((x) => x.label), rows: t.rows };
  const patch = {};
  if (req.body.title != null) patch.title = String(req.body.title).trim().slice(0, 120) || t.title;
  if (req.body.addColumn) patch.columns = [...t.columns, ...cleanColumns([req.body.addColumn], t.columns)];
  if (req.body.updateColumn) {
    const { id, label: lbl, question } = req.body.updateColumn;
    patch.columns = t.columns.map((col) => (col.id === id ? { ...col, label: String(lbl ?? col.label).trim() || col.label, question: String(question ?? col.question).trim() || col.question } : col));
  }
  if (req.body.removeColumn) patch.columns = t.columns.filter((col) => col.id !== req.body.removeColumn);
  if (req.body.rows === "all" || Array.isArray(req.body.rows)) patch.rows = req.body.rows === "all" ? "all" : req.body.rows.filter((id) => store.get("sources", id)?.caseId === t.caseId);
  store.update("tables", t.id, patch);
  store.audit(t.caseId, actor(req), "table.updated", t.id, { before, after: { title: t.title, columns: t.columns.map((x) => x.label), rows: t.rows } });
  res.json(t);
}));

app.delete("/api/tables/:id", wrap((req, res) => {
  const t = need("tables", req.params.id);
  store.remove("tables", (x) => x.id === t.id);
  store.audit(t.caseId, actor(req), "table.deleted", t.id, { title: t.title, cells: Object.keys(t.cells).length });
  res.json({ ok: true });
}));

// Fill only cells that are empty or stale. Reviewed cells are never
// overwritten silently: if their source changed they are marked stale for a
// human to re-check instead.
app.post("/api/tables/:id/fill", wrap(async (req, res) => {
  const t = need("tables", req.params.id);
  const c = need("cases", t.caseId);
  const { sources, passages } = caseData(c.id);
  const todo = [];
  for (const s of rowsFor(t)) {
    const cols = t.columns.filter((col) => {
      const why = needsFill(t, s, col);
      if (!why) return false;
      const cell = t.cells[cellKey(s.id, col.id)];
      if (cell && ["accepted", "edited"].includes(cell.review)) {
        if (!cell.stale) cell.stale = why;
        return false;
      }
      return true;
    });
    if (cols.length) todo.push({ source: s, cols });
  }
  const tally = { rows: todo.length, filled: 0, notStated: 0, unsupported: 0, reused: 0 };
  tally.reused = rowsFor(t).length * t.columns.length - todo.reduce((n, r) => n + r.cols.length, 0);
  let mode = ai.aiStatus().mode;
  let model = null;
  const at = new Date().toISOString();
  const queue = [...todo];
  const errors = [];
  const worker = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      try {
        const r = await ai.fillReviewRow({ caseRec: c, sources, source: job.source, passages, columns: job.cols });
        mode = r.mode;
        model = r.model ?? model;
        for (const cell of r.cells) {
          const col = job.cols.find((x) => x.id === cell.columnId);
          t.cells[cellKey(job.source.id, cell.columnId)] = { value: cell.value, passageIds: cell.passageIds, status: cell.status, method: r.mode === "claude" ? "ai" : "heuristic", model: r.model, review: "unreviewed", sourceSha: job.source.sha256, question: col.question, at };
          tally[cell.status === "filled" ? "filled" : cell.status === "not_stated" ? "notStated" : "unsupported"]++;
        }
      } catch (err) {
        errors.push(`${job.source.name}: ${err.message}`);
      }
    }
  };
  await Promise.all(Array.from({ length: mode === "claude" ? 4 : 1 }, worker));
  store.update("tables", t.id, { cells: t.cells });
  store.audit(c.id, actor(req), "table.filled", t.id, { mode, model, ...tally, errors: errors.length });
  res.json({ mode, model, ...tally, errors });
}));

const CELL_ACTIONS = { accept: "accepted", edit: "edited", reject: "rejected", reopen: "unreviewed" };

app.patch("/api/tables/:id/cell", wrap((req, res) => {
  const t = need("tables", req.params.id);
  const { row, col, action, value, note = "" } = req.body;
  const key = cellKey(row, col);
  const cell = t.cells[key];
  if (!cell) throw bad("That cell has not been filled yet.");
  const review = CELL_ACTIONS[action];
  if (!review) throw bad(`action must be one of ${Object.keys(CELL_ACTIONS).join(", ")}`);
  if (action === "reject" && !note.trim()) throw bad("A reason is required to reject a cell.");
  if (action === "edit" && !String(value ?? "").trim()) throw bad("Edited text is required.");
  const who = actor(req);
  const before = { value: cell.value, review: cell.review };
  cell.history = [...(cell.history ?? []), { at: new Date().toISOString(), by: who.name, role: who.role, action: review, note, before: action === "edit" ? cell.value : undefined }];
  cell.review = review;
  if (action === "edit") {
    cell.value = String(value).trim();
    if (cell.status === "not_stated") cell.status = cell.passageIds.length ? "filled" : "unsupported";
  }
  if (action === "accept" || action === "edit") {
    const s = store.get("sources", row);
    cell.sourceSha = s?.sha256 ?? cell.sourceSha;
    cell.question = t.columns.find((x) => x.id === col)?.question ?? cell.question;
    delete cell.stale;
  }
  store.update("tables", t.id, { cells: t.cells });
  store.audit(t.caseId, who, `table.cell_${review}`, t.id, { row, column: col, before, after: { value: cell.value, review }, note });
  res.json(cell);
}));

// ---------------------------------------------------------------------------
// Exports

app.get("/api/cases/:id/export/report", wrap((req, res) => {
  const c = need("cases", req.params.id);
  const bundle = { case: c, ...caseData(c.id), assertions: store.all("assertions", { caseId: c.id }), events: store.all("events", { caseId: c.id }), issues: store.all("issues", { caseId: c.id }), contradictions: store.all("contradictions", { caseId: c.id }), disclosures: store.all("disclosures", { caseId: c.id }) };
  store.audit(c.id, actor(req), "export.report", c.id, {});
  res.type("html").send(renderReport(bundle));
}));

app.get("/api/cases/:id/export/:kind.csv", wrap((req, res) => {
  const c = need("cases", req.params.id);
  const { sources, passages } = caseData(c.id);
  const pById = Object.fromEntries(passages.map((p) => [p.id, p]));
  const sById = Object.fromEntries(sources.map((s) => [s.id, s]));
  const cite = (id) => {
    const p = pById[id];
    if (!p) return id;
    return `${sById[p.sourceId]?.name} p.${p.page} ¶${p.para}${p.timecode ? ` @${p.timecode}` : ""} [${id}]`;
  };
  let rows;
  if (req.params.kind === "manifest") {
    rows = [["source_id", "name", "kind", "status", "sha256", "bytes", "pages", "passages", "custodian", "origin", "ingested_at", "ingested_by", "duplicate_of", "error"],
      ...sources.map((s) => [s.id, s.name, s.kind, s.status, s.sha256, s.size, s.pageCount, s.passageCount, s.custodian, s.origin, s.ingestedAt, s.ingestedBy, s.duplicateOf ?? "", s.error ?? ""])];
  } else if (req.params.kind === "ledger") {
    rows = [["assertion_id", "text", "attributed_to", "kind", "status", "method", "model", "confidence", "supporting_sources", "conflicting_sources", "last_review"],
      ...store.all("assertions", { caseId: c.id }).map((a) => {
        const last = a.history.at(-1);
        return [a.id, a.text, a.attributedTo, a.kind, a.status, a.method, a.model ?? "", a.confidence, a.support.map(cite).join(" | "), a.conflicts.map(cite).join(" | "), last ? `${last.action} by ${last.by} ${last.at} ${last.note ?? ""}` : ""];
      })];
  } else throw Object.assign(new Error("Unknown export"), { status: 404 });
  store.audit(c.id, actor(req), `export.${req.params.kind}`, c.id, {});
  res.type("text/csv").attachment(`${c.caseNumber || c.id}-${req.params.kind}.csv`).send(toCsv(rows));
}));

app.post("/api/admin/reseed", wrap(async (req, res) => {
  await seed();
  res.json({ ok: true });
}));

// ---------------------------------------------------------------------------
const dist = path.resolve(here, "..", "web", "dist");
if (fs.existsSync(dist)) {
  app.use(express.static(dist));
  app.get(/^(?!\/api).*/, (req, res) => res.sendFile(path.join(dist, "index.html")));
}

app.listen(PORT, () => {
  const s = ai.aiStatus();
  console.log(`Nyaya API on http://localhost:${PORT}  (AI: ${s.mode}${s.model ? ` / ${s.model}` : ""})`);
});
