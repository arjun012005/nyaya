import "./env.js"; // must stay first: loads .env before anything reads process.env
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";
import express from "express";
import multer from "multer";
import * as store from "./store.js";
import { ingestFile, sha256 } from "./ingest.js";
import { seed } from "./seed.js";
import * as ai from "./ai.js";
import { renderReport, toCsv } from "./export.js";
import { TEMPLATES, cellKey, needsFill, rowsFor } from "./tables.js";
import * as actions from "./actions.js";
import * as progress from "./progress.js";
import * as pricing from "./pricing.js";
import { bad, cleanColumns } from "./actions.js";
import * as chat from "./chat.js";
import * as delta from "./delta.js";
import * as auth from "./auth.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8787);

store.load();
auth.ensureUsers();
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
app.disable("x-powered-by");
app.use(express.json({ limit: "2mb" }));

// Uploads are streamed to a private temp folder rather than held in memory,
// then read one file at a time. A request over MAX_REQUEST is refused before
// any of it is stored.
const UPLOAD_TMP = fs.mkdtempSync(path.join(os.tmpdir(), "nyaya-uploads-"));
const MAX_FILE = 50 * 1024 * 1024;
const MAX_REQUEST = 200 * 1024 * 1024;
const upload = multer({ storage: multer.diskStorage({ destination: UPLOAD_TMP }), limits: { fileSize: MAX_FILE, files: 50 } });
const sizeGuard = (req, res, next) => (Number(req.get("content-length")) > MAX_REQUEST ? res.status(413).json({ error: "Upload too large (200 MB per request)." }) : next());
function readUpload(f) {
  try {
    return fs.readFileSync(f.path);
  } finally {
    fs.rm(f.path, { force: true }, () => {});
  }
}
const discardUploads = (req) => [...(req.files ?? []), ...(req.file ? [req.file] : [])].forEach((f) => f.path && fs.rm(f.path, { force: true }, () => {}));

// The signed-in user (server-side record). Identity and role are never taken
// from request headers.
function actor(req) {
  return { name: req.user.name, role: req.user.role };
}

// Errors the server did not deliberately raise (status < 500 or expose) are
// reported without internal details.
const wrap = (fn) => (req, res) =>
  Promise.resolve()
    .then(() => fn(req, res))
    .catch((err) => {
      discardUploads(req);
      const status = err.status || 500;
      if (status >= 500) console.error(err);
      res.status(status).json({ error: status < 500 || err.expose ? err.message : "Something went wrong on the server. The details were logged." });
    });

// --------------------------------------------------------------------------
// Request forgery guard, sign-in and case access. Order matters: forgery
// checks first, then sign-in routes, then everything else needs a session.

app.use("/api", auth.csrfGuard);

app.post("/api/auth/login", wrap((req, res) => {
  const { username, password } = req.body ?? {};
  if (typeof username !== "string" || typeof password !== "string") throw bad("username and password are required");
  const { token, user } = auth.login(username, password);
  store.audit(null, user, "auth.signed_in", user.id, {});
  res.set("Set-Cookie", auth.cookieHeader(token));
  res.json(auth.publicUser(user));
}));

app.post("/api/auth/logout", wrap((req, res) => {
  const u = auth.sessionUser(req);
  auth.logout(auth.tokenFrom(req));
  if (u) store.audit(null, u, "auth.signed_out", u.id, {});
  res.set("Set-Cookie", auth.cookieHeader("", 0));
  res.json({ ok: true });
}));

app.use("/api", (req, res, next) => {
  if (req.path === "/status") return next();
  req.user = auth.sessionUser(req);
  if (!req.user) return res.status(401).json({ error: "Sign in to continue." });
  return next();
});

app.get("/api/auth/me", (req, res) => res.json(auth.publicUser(req.user)));

// Case-level access: a user only reaches cases whose team they are on. A
// case they cannot see answers exactly like one that does not exist.
app.use("/api", (req, res, next) => {
  const caseId = auth.caseIdForPath(req.path.split("/").filter(Boolean));
  if (!caseId || caseId === "__missing__") return next();
  const c = store.get("cases", caseId);
  if (c && !auth.canAccess(req.user, c)) return res.status(404).json({ error: "Not found" });
  return next();
});

// Live progress for slow (Claude) requests: see progress.js.
app.use("/api", progress.middleware);
app.get("/api/jobs/:id", (req, res) => {
  const job = progress.get(req.params.id, req.user);
  if (!job) return res.status(404).json({ error: "Not found" });
  res.json({ ...job, elapsedMs: Date.now() - job.startedAt });
});

// Administrators can add accounts (no UI yet; see README).
app.post("/api/admin/users", wrap((req, res) => {
  if (!req.user.admin) throw Object.assign(new Error("Only an administrator can add users."), { status: 403 });
  const u = auth.createUser(req.body ?? {});
  store.audit(null, req.user, "user.created", u.id, { name: u.name, role: u.role, admin: u.admin });
  res.json(auth.publicUser(u));
}));

app.get("/api/admin/users", wrap((req, res) => {
  if (!req.user.admin) throw Object.assign(new Error("Only an administrator can list users."), { status: 403 });
  res.json(store.all("users").map(auth.publicUser));
}));

function need(collection, id) {
  const rec = store.get(collection, id);
  if (!rec) throw Object.assign(new Error(`${collection} ${id} not found`), { status: 404 });
  return rec;
}

// Work product a person or Nyaya works with: removed items are kept in the
// store (and listed separately for restoring) but are not part of the case.
function live(collection, caseId) {
  return store.all(collection, { caseId }).filter(actions.isLive);
}
function removedItems(caseId) {
  return Object.fromEntries(Object.keys(actions.REMOVABLE).map((col) => [col, store.all(col, { caseId }).filter((x) => !actions.isLive(x))]));
}

function caseData(caseId) {
  return {
    sources: store.all("sources", { caseId }),
    passages: store.all("passages", { caseId }),
  };
}

// What Nyaya's analysis may read: withdrawn sources are kept in the record
// but are no longer evidence it reasons over.
function liveData(caseId) {
  const sources = store.all("sources", { caseId }).filter((s) => s.status !== "retracted");
  const live = new Set(sources.map((s) => s.id));
  return { sources, passages: store.all("passages", { caseId }).filter((p) => live.has(p.sourceId)) };
}

// Cost ledger: every Claude call made while handling a request is recorded
// against the case and the feature that triggered it. Pass a `spend` object
// (newSpend()) to also total what this request cost, for its response.
const newSpend = () => ({ calls: 0, usd: 0, unpriced: 0 });
const spendOut = (s) => (s.calls ? { calls: s.calls, usd: s.unpriced ? null : Math.round(s.usd * 1e6) / 1e6 } : null);
function metered(caseId, feature, who, fn, spend = null) {
  return ai.meter.run({
    record: ({ model, usage }) => {
      const row = store.insert("ledger", {
        caseId, at: new Date().toISOString(), feature, model, by: who.name,
        input: usage?.input_tokens ?? 0, output: usage?.output_tokens ?? 0,
        cacheRead: usage?.cache_read_input_tokens ?? 0, cacheWrite: usage?.cache_creation_input_tokens ?? 0,
      });
      if (spend) {
        const usd = pricing.rowCost(row);
        spend.calls++;
        if (usd == null) spend.unpriced++;
        else spend.usd += usd;
      }
    },
  }, fn);
}

// ---------------------------------------------------------------------------
app.get("/api/status", (req, res) => res.json({ ai: ai.aiStatus(), version: "0.1.0" }));

app.get("/api/cases", (req, res) => {
  res.json(
    store.all("cases").filter((c) => auth.canAccess(req.user, c)).map((c) => ({
      ...c,
      counts: {
        sources: store.all("sources", { caseId: c.id }).length,
        failed: store.all("sources", { caseId: c.id }).filter((s) => !["processed", "duplicate", "retracted"].includes(s.status)).length,
        unreviewed: live("assertions", c.id).filter((a) => a.status === "unreviewed").length,
        openContradictions: live("contradictions", c.id).filter((x) => x.disposition === "open").length,
        pendingDisclosures: store.all("disclosures", { caseId: c.id }).filter((d) => d.status === "pending_review").length,
      },
    })),
  );
});

app.post("/api/cases", wrap((req, res) => {
  const { mode, title, caseNumber = "", jurisdiction = "", matterType = "" } = req.body ?? {};
  if (!["prosecution", "professional"].includes(mode)) throw bad("mode must be prosecution or professional");
  if (typeof title !== "string" || !title.trim()) throw bad("title is required");
  for (const [k, v] of Object.entries({ caseNumber, jurisdiction, matterType })) if (typeof v !== "string") throw bad(`${k} must be text`);
  const who = actor(req);
  const c = store.insert("cases", { mode, title: title.trim().slice(0, 200), caseNumber: caseNumber.slice(0, 80), jurisdiction: jurisdiction.slice(0, 120), matterType: matterType.slice(0, 120), status: "Open", createdAt: new Date().toISOString(), createdBy: who.name, team: [{ name: who.name, role: who.role }], deadlines: [], expected: [] });
  store.audit(c.id, actor(req), "case.created", c.id, { title: c.title });
  res.json(c);
}));

app.get("/api/cases/:id", wrap((req, res) => {
  const c = need("cases", req.params.id);
  const caseId = c.id;
  res.json({
    case: c,
    ...caseData(caseId),
    assertions: live("assertions", caseId),
    events: live("events", caseId),
    issues: store.all("issues", { caseId }),
    contradictions: live("contradictions", caseId),
    removed: removedItems(caseId),
    disclosures: store.all("disclosures", { caseId }),
    qa: store.all("qa", { caseId }).slice(-30),
    tables: store.all("tables", { caseId }),
    templates: Object.entries(TEMPLATES).filter(([, t]) => !t.mode || t.mode === c.mode).map(([id, t]) => ({ id, title: t.title, columns: t.columns })),
  });
}));

app.patch("/api/cases/:id", wrap((req, res) => {
  const c = need("cases", req.params.id);
  const allowed = ["title", "caseNumber", "jurisdiction", "matterType", "status", "expected", "deadlines", "team"];
  const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
  const patch = Object.fromEntries(Object.entries(body).filter(([k]) => allowed.includes(k)));
  for (const k of ["title", "caseNumber", "jurisdiction", "matterType", "status"]) if (k in patch && typeof patch[k] !== "string") throw bad(`${k} must be text`);
  for (const k of ["expected", "deadlines", "team"]) if (k in patch && !Array.isArray(patch[k])) throw bad(`${k} must be a list`);
  if ("team" in patch) {
    if (!req.user.admin && !auth.DECIDER.test(req.user.role)) throw Object.assign(new Error("Only an attorney or administrator can change who is on the case."), { status: 403 });
    patch.team = patch.team.filter((t) => typeof t?.name === "string" && typeof t?.role === "string").map((t) => ({ name: t.name.trim(), role: t.role.trim() }));
  }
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

// One item's history, oldest first, like `git log` for a single file: how it
// was added (from the item itself when no audit entry records it) and every
// later audited change to it.
const HISTORY_COLLECTIONS = ["events", "assertions", "contradictions", "disclosures"];
app.get("/api/cases/:id/history/:collection/:itemId", wrap((req, res) => {
  const c = need("cases", req.params.id);
  if (!HISTORY_COLLECTIONS.includes(req.params.collection)) throw bad("Unknown item type.");
  const item = store.get(req.params.collection, req.params.itemId);
  if (!item || item.caseId !== c.id) throw Object.assign(new Error("Not found"), { status: 404 });
  const entries = store.all("audit", { caseId: c.id }).filter((r) => r.target === item.id || r.detail?.result?.id === item.id);
  const recorded = entries.some((r) => /\.created$/.test(r.action) || r.action === "disclosure.flagged");
  if (!recorded) {
    const at = item.createdAt ?? item.flaggedAt ?? null;
    const nyaya = item.method === "ai" ? `Nyaya (${item.model ?? "Claude"})` : item.method === "heuristic" ? "Nyaya (offline rules)" : null;
    entries.unshift({ id: `created:${item.id}`, at, actor: nyaya ?? item.createdBy ?? item.flaggedBy ?? (item.method === "demo" ? "Demo data" : "Unknown"), role: nyaya ? "AI" : "", action: "item.added", target: item.id, detail: { ...(nyaya && item.createdBy ? { runBy: item.createdBy } : {}), ...(item.fromSource ? { fromSource: store.get("sources", item.fromSource)?.name ?? item.fromSource } : {}) }, synthesized: true });
  }
  res.json(entries.sort((a, b) => String(a.at ?? "").localeCompare(String(b.at ?? ""))));
}));

app.get("/api/cases/:id/audit", wrap((req, res) => {
  need("cases", req.params.id);
  // Newest first. Sorted by time (stable, so same-moment entries keep newest-first order).
  res.json(store.all("audit", { caseId: req.params.id }).slice().reverse().sort((a, b) => String(b.at).localeCompare(String(a.at))));
}));

// ---------------------------------------------------------------------------
// Sources

app.post("/api/cases/:id/sources", sizeGuard, upload.array("files"), wrap(async (req, res) => {
  const c = need("cases", req.params.id);
  if (!req.files?.length) throw bad("No files received");
  const out = [];
  for (const f of req.files) {
    const originalName = Buffer.from(f.originalname, "latin1").toString("utf8");
    out.push(await ingestFile({ caseId: c.id, originalName, buffer: readUpload(f), mime: f.mimetype, meta: { kind: req.body.kind, custodian: req.body.custodian, origin: req.body.origin || "Upload" }, actor: actor(req) }));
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
  const { sources, passages } = liveData(c.id);
  const spend = newSpend();
  const result = await metered(c.id, "extraction", actor(req), () => ai.extractFromSource({ caseRec: c, sources, source: s, passages }), spend);
  const existingText = new Set(store.all("assertions", { caseId: c.id }).map((a) => a.text.toLowerCase()));
  const method = result.mode === "claude" ? "ai" : "heuristic";
  let nA = 0;
  let nE = 0;
  for (const a of result.assertions) {
    if (existingText.has(a.text.toLowerCase())) continue;
    store.insert("assertions", { caseId: c.id, text: a.text, attributedTo: a.attributed_to, kind: a.kind, method, model: result.model, confidence: a.confidence, support: a.passage_ids, conflicts: [], status: "unreviewed", history: [], createdAt: new Date().toISOString(), createdBy: actor(req).name, fromSource: s.id }, { persist: false });
    nA++;
  }
  for (const e of result.events) {
    store.insert("events", { caseId: c.id, title: e.title, date: e.date, time: e.time, supports: e.passage_ids.map((id) => ({ passageId: id, claimedTime: e.time_text })), state: "unreviewed", location: e.location, actors: e.actors, note: "", method, model: result.model, createdAt: new Date().toISOString(), createdBy: actor(req).name, fromSource: s.id }, { persist: false });
    nE++;
  }
  store.audit(c.id, actor(req), "source.analyzed", s.id, { mode: result.mode, model: result.model, assertions: nA, events: nE }, { persist: false });
  store.save();
  res.json({ mode: result.mode, model: result.model, assertions: nA, events: nE, cost: spendOut(spend) });
}));

// ---------------------------------------------------------------------------
// Delta-lite: withdraw, reinstate or replace a source. Nothing is deleted;
// work product citing the source is flagged for re-checking.

app.get("/api/sources/:id/impact", wrap((req, res) => {
  const s = need("sources", req.params.id);
  res.json(delta.impactSummary(delta.impactOf(s)));
}));

app.post("/api/sources/:id/retract", wrap((req, res) => {
  const s = need("sources", req.params.id);
  if (s.status === "retracted") throw bad("This source is already withdrawn.");
  const reason = String(req.body?.reason ?? "").trim();
  if (!reason) throw bad("A reason is required to withdraw a source.");
  const impact = delta.retractSource(s, actor(req), reason.slice(0, 1000));
  res.json({ source: s, flagged: delta.impactSummary(impact) });
}));

app.post("/api/sources/:id/reinstate", wrap((req, res) => {
  const s = need("sources", req.params.id);
  const impact = delta.reinstateSource(s, actor(req));
  res.json({ source: s, cleared: delta.impactSummary(impact) });
}));

app.post("/api/sources/:id/replace", sizeGuard, upload.single("file"), wrap(async (req, res) => {
  const old = need("sources", req.params.id);
  if (old.status === "retracted") throw bad("This source is already withdrawn. Reinstate it first, or upload the new file as a new source.");
  if (!req.file) throw bad("No file received");
  const reason = String(req.body?.reason ?? "").trim() || "Replaced with a newer version";
  const who = actor(req);
  const originalName = Buffer.from(req.file.originalname, "latin1").toString("utf8");
  const buffer = readUpload(req.file);
  const hash = sha256(buffer);
  if (hash === old.sha256) throw bad("The new file is identical to the current version. Nothing was replaced.");
  const twin = store.all("sources", { caseId: old.caseId }).find((s) => s.sha256 === hash && !["duplicate", "retracted"].includes(s.status));
  if (twin) throw bad(`The new file is identical to ${twin.name}, which is already in the case.`);
  const next = await ingestFile({ caseId: old.caseId, originalName, buffer, mime: req.file.mimetype, meta: { kind: old.kind, custodian: old.custodian, origin: req.body?.origin || "Replacement upload" }, actor: who });
  store.update("sources", next.id, { version: (old.version ?? 1) + 1, supersedes: old.id });
  const impact = delta.retractSource(old, who, reason.slice(0, 1000), next);
  res.json({ source: next, replaced: old, flagged: delta.impactSummary(impact) });
}));

app.post("/api/stale/:collection/:id/clear", wrap((req, res) => {
  res.json(delta.clearStale(req.params.collection, req.params.id, actor(req), String(req.body?.note ?? "").slice(0, 500)));
}));

// AI spend per case. Token counts are exact (from the API's usage field);
// dollars are estimates from list prices (pricing.js). A call whose model has
// no known price is counted as unpriced rather than guessed.

app.get("/api/cases/:id/ledger", wrap((req, res) => {
  const c = need("cases", req.params.id);
  const rows = store.all("ledger", { caseId: c.id });
  const sum = (xs) => xs.reduce((a, r) => {
    const usd = pricing.rowCost(r);
    return { calls: a.calls + 1, input: a.input + r.input, output: a.output + r.output, cacheRead: a.cacheRead + r.cacheRead, cacheWrite: a.cacheWrite + r.cacheWrite, cost: a.cost + (usd ?? 0), unpriced: a.unpriced + (usd == null ? 1 : 0) };
  }, { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, unpriced: 0 });
  const features = [...new Set(rows.map((r) => r.feature))];
  const total = sum(rows);
  const models = [...new Set(rows.map((r) => r.model).filter(Boolean))];
  res.json({
    priced: total.calls > total.unpriced, priceSource: pricing.priceSource(),
    prices: Object.fromEntries(models.map((m) => [m, pricing.priceFor(m)])),
    total, byFeature: Object.fromEntries(features.map((f) => [f, sum(rows.filter((r) => r.feature === f))])),
    recent: rows.slice(-20).reverse().map((r) => ({ ...r, cost: pricing.rowCost(r) })),
  });
}));

// ---------------------------------------------------------------------------
// Ask Nyaya, contradiction scan, adversarial review

app.post("/api/cases/:id/ask", wrap(async (req, res) => {
  const c = need("cases", req.params.id);
  const question = String(req.body.question || "").trim();
  if (!question) throw bad("question is required");
  const { sources, passages } = liveData(c.id);
  const answer = await metered(c.id, "ask", actor(req), () => ai.answerQuestion({ caseRec: c, sources, passages, question }));
  const rec = store.insert("qa", { caseId: c.id, question, ...answer, askedBy: actor(req).name, at: new Date().toISOString() });
  store.audit(c.id, actor(req), "nyaya.asked", rec.id, { question, mode: answer.mode, model: answer.model, abstained: answer.abstained });
  res.json(rec);
}));

app.post("/api/cases/:id/contradictions/scan", wrap(async (req, res) => {
  const c = need("cases", req.params.id);
  const { sources, passages } = liveData(c.id);
  // Incremental by default: only sources added or changed since the last
  // scan are compared (against related passages from the rest of the case).
  // Offline mode costs nothing, so it always rescans everything.
  const processed = sources.filter((s) => s.status === "processed");
  const scanned = c.cxScan?.sources ?? {};
  const changed = processed.filter((s) => scanned[s.id] !== s.sha256).map((s) => s.id);
  const incremental = ai.aiStatus().mode === "claude" && !req.body?.full && Boolean(c.cxScan);
  if (incremental && !changed.length) {
    return res.json({ mode: "claude", model: null, found: 0, added: 0, scope: "none", upToDate: true, note: "No sources were added or changed since the last scan, so nothing was sent to the model. Use a full rescan to compare everything again." });
  }
  const spend = newSpend();
  const result = await metered(c.id, "contradictions", actor(req), () => ai.findContradictions({ caseRec: c, sources, passages, events: live("events", c.id), focusSourceIds: incremental ? changed : null }), spend);
  store.update("cases", c.id, { cxScan: { at: new Date().toISOString(), sources: Object.fromEntries(processed.map((s) => [s.id, s.sha256])) } });
  const existing = store.all("contradictions", { caseId: c.id });
  const key = (a, b) => [a, b].sort().join("|");
  const seen = new Set(existing.map((x) => key(x.a, x.b)));
  let added = 0;
  for (const x of result.contradictions) {
    if (seen.has(key(x.passage_a, x.passage_b))) continue;
    seen.add(key(x.passage_a, x.passage_b));
    store.insert("contradictions", { caseId: c.id, a: x.passage_a, b: x.passage_b, category: x.category, description: x.description, disposition: "open", rationale: "", reviewer: null, reviewedAt: null, method: result.mode === "claude" ? "ai" : "heuristic", model: result.model, createdAt: new Date().toISOString(), createdBy: actor(req).name }, { persist: false });
    added++;
  }
  const scope = incremental ? "incremental" : "full";
  store.audit(c.id, actor(req), "contradictions.scanned", c.id, { mode: result.mode, model: result.model, found: result.contradictions.length, added, scope, sourcesChecked: incremental ? changed.length : processed.length }, { persist: false });
  store.save();
  res.json({ mode: result.mode, model: result.model, found: result.contradictions.length, added, scope, sourcesChecked: incremental ? changed.length : processed.length, note: result.note ?? null, cost: spendOut(spend) });
}));

app.post("/api/cases/:id/challenge", wrap(async (req, res) => {
  const c = need("cases", req.params.id);
  const { sources, passages } = liveData(c.id);
  const spend = newSpend();
  const result = await metered(c.id, "challenge", actor(req), () => ai.adversarialReview({ caseRec: c, sources, passages, theory: String(req.body.theory || "") }), spend);
  store.audit(c.id, actor(req), "nyaya.challenge", c.id, { mode: result.mode, model: result.model, items: result.items.length });
  res.json({ ...result, cost: spendOut(spend) });
}));

// ---------------------------------------------------------------------------
// Ask Nyaya threads. Threads are never hard-deleted (they are part of the
// case's work history); they can be archived.

const threadView = (t) => {
  const msgs = store.all("messages", { threadId: t.id });
  const lastUser = [...msgs].reverse().find((m) => m.role === "user");
  return { ...t, count: msgs.filter((m) => m.role === "user").length, preview: lastUser?.text?.slice(0, 120) ?? "", pending: msgs.reduce((n, m) => n + (m.proposals ?? []).filter((p) => p.status === "pending").length, 0) };
};

app.get("/api/cases/:id/threads", wrap((req, res) => {
  const c = need("cases", req.params.id);
  chat.migrateQa(c);
  const showArchived = req.query.archived === "1";
  const list = store.all("threads", { caseId: c.id }).filter((t) => showArchived || !t.archived);
  res.json(list.map(threadView).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))));
}));

app.post("/api/cases/:id/threads", wrap((req, res) => {
  const c = need("cases", req.params.id);
  const who = actor(req);
  const now = new Date().toISOString();
  const title = String(req.body?.title ?? "").trim().slice(0, 120) || "New chat";
  const t = store.insert("threads", { caseId: c.id, title, createdBy: who.name, createdAt: now, updatedAt: now, archived: false });
  store.audit(c.id, who, "thread.created", t.id, { title });
  res.json(threadView(t));
}));

app.get("/api/threads/:id", wrap((req, res) => {
  const t = need("threads", req.params.id);
  const messages = store.all("messages", { threadId: t.id }).map((m) => ({ ...m, stale: chat.staleness(m) }));
  res.json({ thread: threadView(t), messages });
}));

app.patch("/api/threads/:id", wrap((req, res) => {
  const t = need("threads", req.params.id);
  const patch = {};
  if (req.body?.title != null) patch.title = String(req.body.title).trim().slice(0, 120) || t.title;
  if (req.body?.archived != null) patch.archived = Boolean(req.body.archived);
  const before = { title: t.title, archived: t.archived };
  store.update("threads", t.id, patch);
  store.audit(t.caseId, actor(req), "thread.updated", t.id, { before, after: { title: t.title, archived: t.archived } });
  res.json(threadView(t));
}));

app.post("/api/threads/:id/messages", wrap(async (req, res) => {
  const t = need("threads", req.params.id);
  if (t.archived) throw bad("This thread is archived. Restore it to continue.");
  const text = String(req.body?.text ?? "").trim();
  if (!text) throw bad("text is required");
  if (text.length > 8000) throw bad("Message is too long (8,000 characters max).");
  const out = await metered(t.caseId, "chat", actor(req), () => chat.sendMessage({ thread: t, text, who: actor(req) }));
  res.json({ ...out, thread: threadView(out.thread) });
}));

app.post("/api/messages/:id/proposals/:pid", wrap((req, res) => {
  const m = need("messages", req.params.id);
  const { action, edits, note } = req.body ?? {};
  const p = chat.decideProposal({ message: m, proposalId: req.params.pid, action, edits, note, who: actor(req) });
  res.json(p);
}));

// ---------------------------------------------------------------------------
// Assertion ledger

app.post("/api/cases/:id/assertions", wrap((req, res) => {
  const c = need("cases", req.params.id);
  res.json(actions.createAssertion(c, actor(req), req.body ?? {}));
}));

app.patch("/api/assertions/:id", wrap((req, res) => {
  const a = need("assertions", req.params.id);
  const { action, text, note = "" } = req.body ?? {};
  res.json(actions.reviewAssertion(need("cases", a.caseId), actor(req), { assertionId: a.id, action, text, note }));
}));

// Remove (recoverably, with a reason) or restore an event, assertion or
// contradiction; merge a duplicate event into another.
app.post("/api/cases/:id/items/:collection/:itemId/remove", wrap((req, res) => {
  const c = need("cases", req.params.id);
  res.json(actions.removeItem(c, actor(req), { collection: req.params.collection, id: req.params.itemId, reason: req.body?.reason }));
}));

app.post("/api/cases/:id/items/:collection/:itemId/restore", wrap((req, res) => {
  const c = need("cases", req.params.id);
  res.json(actions.restoreItem(c, actor(req), { collection: req.params.collection, id: req.params.itemId }));
}));

app.post("/api/cases/:id/events/merge", wrap((req, res) => {
  const c = need("cases", req.params.id);
  const { keepId, mergeId, reason } = req.body ?? {};
  res.json(actions.mergeEvents(c, actor(req), { keepId, mergeId, reason }));
}));

// ---------------------------------------------------------------------------
// Timeline

app.post("/api/cases/:id/events", wrap((req, res) => {
  const c = need("cases", req.params.id);
  const { title, date, time, passageId, claimedTime, note } = req.body ?? {};
  res.json(actions.createEvent(c, actor(req), { title, date, time, passageId, claimedTime, note }));
}));

app.patch("/api/events/:id", wrap((req, res) => {
  const e = need("events", req.params.id);
  if (e.removed) throw bad("That event was removed. Restore it first.");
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

const DECIDER = auth.DECIDER;

app.post("/api/cases/:id/disclosures", wrap((req, res) => {
  const c = need("cases", req.params.id);
  const { passageId, concern, note } = req.body ?? {};
  res.json(actions.flagDisclosure(c, actor(req), { passageId, concern, note }));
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
  const { a, b, category, description } = req.body ?? {};
  res.json(actions.createContradiction(c, actor(req), { a, b, category, description }));
}));

// ---------------------------------------------------------------------------
// Review tables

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
  const { sources, passages } = liveData(c.id);
  const who = actor(req);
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
  const spend = newSpend();
  let rowsDone = 0;
  progress.report({ phase: "rows", label: `Filling ${todo.length} row${todo.length === 1 ? "" : "s"}`, done: 0, total: todo.length, unit: "rows" });
  const worker = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      progress.report({ detail: job.source.name });
      try {
        const r = await metered(c.id, "review_tables", who, () => ai.fillReviewRow({ caseRec: c, sources, source: job.source, passages, columns: job.cols }), spend);
        mode = r.mode;
        model = r.model ?? model;
        for (const cell of r.cells) {
          const col = job.cols.find((x) => x.id === cell.columnId);
          t.cells[cellKey(job.source.id, cell.columnId)] = { value: cell.value, passageIds: cell.passageIds, status: cell.status, method: r.mode === "claude" ? "ai" : "heuristic", model: r.model, review: "unreviewed", sourceSha: job.source.sha256, question: col.question, at, by: who.name };
          tally[cell.status === "filled" ? "filled" : cell.status === "not_stated" ? "notStated" : "unsupported"]++;
        }
      } catch (err) {
        errors.push(`${job.source.name}: ${err.message}`);
      }
      rowsDone++;
      progress.report({ done: rowsDone, label: `Filled ${rowsDone} of ${todo.length} row${todo.length === 1 ? "" : "s"}` });
    }
  };
  await Promise.all(Array.from({ length: mode === "claude" ? 4 : 1 }, worker));
  store.update("tables", t.id, { cells: t.cells });
  store.audit(c.id, actor(req), "table.filled", t.id, { mode, model, ...tally, errors: errors.length });
  res.json({ mode, model, ...tally, errors, cost: spendOut(spend) });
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
  const bundle = { case: c, ...caseData(c.id), assertions: live("assertions", c.id), events: live("events", c.id), issues: store.all("issues", { caseId: c.id }), contradictions: live("contradictions", c.id), disclosures: store.all("disclosures", { caseId: c.id }) };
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
      ...live("assertions", c.id).map((a) => {
        const last = a.history.at(-1);
        return [a.id, a.text, a.attributedTo, a.kind, a.status, a.method, a.model ?? "", a.confidence, a.support.map(cite).join(" | "), a.conflicts.map(cite).join(" | "), last ? `${last.action} by ${last.by} ${last.at} ${last.note ?? ""}` : ""];
      })];
  } else throw Object.assign(new Error("Unknown export"), { status: 404 });
  store.audit(c.id, actor(req), `export.${req.params.kind}`, c.id, {});
  res.type("text/csv").attachment(`${c.caseNumber || c.id}-${req.params.kind}.csv`).send(toCsv(rows));
}));

// Demo reset. Administrators only, with an explicit confirmation. The
// current data is copied to a timestamped backup first, and the reset is
// recorded in admin-log.jsonl, which the reset does not touch.
app.post("/api/admin/reseed", wrap(async (req, res) => {
  if (!req.user.admin) throw Object.assign(new Error("Only an administrator can reset the demo data."), { status: 403 });
  if (req.body?.confirm !== "RESET") throw bad('Send {"confirm":"RESET"} to reset the demo data.');
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backup = path.join(store.DATA_DIR, `db.backup-${stamp}.json`);
  fs.copyFileSync(path.join(store.DATA_DIR, "db.json"), backup);
  fs.appendFileSync(path.join(store.DATA_DIR, "admin-log.jsonl"), JSON.stringify({ at: new Date().toISOString(), action: "demo.reset", by: req.user.name, role: req.user.role, backup: path.basename(backup) }) + "\n");
  await seed();
  res.json({ ok: true, backup: path.basename(backup) });
}));

// ---------------------------------------------------------------------------
const dist = path.resolve(here, "..", "web", "dist");
if (fs.existsSync(dist)) {
  app.use(express.static(dist));
  app.get(/^(?!\/api).*/, (req, res) => res.sendFile(path.join(dist, "index.html")));
}

app.use("/api", (req, res) => res.status(404).json({ error: "Not found" }));

// Body-parser and upload errors, and anything else that escaped a handler.
// Never sends a stack trace or a file path.
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  discardUploads(req);
  let status = err.status ?? err.statusCode ?? 500;
  let message = "Something went wrong on the server. The details were logged.";
  if (err.type === "entity.parse.failed") message = "Malformed JSON body.";
  else if (err.type === "entity.too.large") message = "Request body too large.";
  else if (err instanceof multer.MulterError) {
    status = err.code === "LIMIT_FILE_SIZE" ? 413 : 400;
    message = err.code === "LIMIT_FILE_SIZE" ? "File too large (50 MB per file)." : err.code === "LIMIT_FILE_COUNT" ? "Too many files (50 per upload)." : `Upload rejected: ${err.message}`;
  } else if (status < 500) message = err.expose ? err.message : "Bad request.";
  if (status >= 500) console.error(err);
  res.status(status).json({ error: message });
});

app.listen(PORT, () => {
  const s = ai.aiStatus();
  console.log(`Nyaya API on http://localhost:${PORT}  (AI: ${s.mode}${s.model ? ` / ${s.model}` : ""})`);
});
