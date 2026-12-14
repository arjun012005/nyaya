import "./env.js"; // must stay first: loads .env before anything reads process.env
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";
import express from "express";
import multer from "multer";
import * as store from "./store.js";
import { ingestFile, extractText, sha256, conversionFor, attachText } from "./ingest.js";
import { transcribe, transcribeStatus } from "./transcribe.js";
import { seed } from "./seed.js";
import * as ai from "./ai.js";
import { renderReport, toCsv } from "./export.js";
import { TEMPLATES, cellKey, needsFill, rowsFor, slug } from "./tables.js";
import crypto from "node:crypto";
import * as drafts from "./drafts.js";
import { layoutFor, renderDocx } from "./docx.js";
import { search } from "./search.js";
import * as auth from "./auth.js";
import * as mfa from "./mfa.js";
import * as compliance from "./compliance.js";
import * as scan from "./scan.js";
import * as sso from "./sso.js";
import https from "node:https";
import http from "node:http";
import { bootstrapUsers, ensureTenancy } from "./seed.js";
import { CASE_CONTENT, removeDemoOffices } from "./offices.js";
import * as actions from "./actions.js";
import * as progress from "./progress.js";
import * as pricing from "./pricing.js";
import { bad, cleanColumns } from "./actions.js";
import * as chat from "./chat.js";
import * as delta from "./delta.js";
import * as law from "./law.js";
import * as office from "./office.js";
import * as suppression from "./suppression.js";
import * as rejected from "./rejected.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8787);

// Under the CJIS profile the server does not start while a mandatory control
// is missing (see server/compliance.js).
{
  const problems = compliance.startupProblems();
  if (problems.length) {
    console.error(`Nyaya will not start: the CJIS profile (NYAYA_COMPLIANCE=cjis) needs:\n${problems.map((x) => `  - ${x}`).join("\n")}\nSee docs/compliance-implementation-plan.md.`);
    process.exit(1);
  }
}

store.load();
if (store.isEmpty() || process.argv.includes("--reseed") || process.argv.includes("--reseed-only")) {
  if (!store.isEmpty()) {
    store.backup(path.join(store.DATA_DIR, "nyaya.backup.db"));
    console.log("Saved previous data to data/nyaya.backup.db");
  }
  await seed();
  console.log("Seeded demo cases.");
  if (process.argv.includes("--reseed-only")) process.exit(0);
}

// Data from before sign-in existed gets the demo offices and accounts.
if (ensureTenancy()) console.log("Added demo offices and accounts to existing data (see README: Demo accounts).");
bootstrapUsers();
compliance.start();
// Messages from before scans and recordings could be given text.
{
  let n = 0;
  for (const s of store.all("sources").filter((x) => /not available in this build/.test(x.error ?? ""))) {
    const kind = conversionFor(s);
    s.error = kind === "transcribe" ? "Audio/video: no text yet. Transcribe it with your office's transcription service, or attach a typed transcript. The original is preserved."
      : kind === "ocr" ? (s.status === "empty" ? "No extractable text: probably a scanned PDF. Have Claude read it, or attach a typed transcript." : "Image: no text yet. Have Claude read it, or attach a typed transcript. The original is preserved.")
      : s.error;
    n += 1;
  }
  if (n) store.save();
}
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { store.flush(); process.exit(0); });

const app = express();
app.disable("x-powered-by");
app.use("/api", compliance.rateLimit);
app.use(express.json({ limit: "2mb" }));
// Behind a TLS-terminating proxy, NYAYA_TRUST_PROXY (e.g. "1" or "loopback")
// lets req.secure and req.ip reflect the proxy's X-Forwarded-* headers.
if (process.env.NYAYA_TRUST_PROXY) app.set("trust proxy", /^\d+$/.test(process.env.NYAYA_TRUST_PROXY) ? Number(process.env.NYAYA_TRUST_PROXY) : process.env.NYAYA_TRUST_PROXY);

// Browser hardening. Everything the app loads (scripts, styles, fonts) is
// served from its own origin (the build inlines small fonts as data: URLs);
// Word previews add inline styles and blob images. Case data is never cached by the browser or a proxy.
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
// Files people uploaded or exported: never run as a page, even if opened directly.
const SANDBOX = "default-src 'none'; sandbox; frame-ancestors 'none'";
app.use((req, res, next) => {
  res.set({
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": CSP,
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
  });
  if (req.secure) res.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  if (req.path.startsWith("/api/")) res.set({ "Cache-Control": "no-store", Pragma: "no-cache" });
  next();
});
app.use(auth.sessionMiddleware);
app.use("/api", auth.csrfGuard);
// Everything under /api needs a signed-in user, except status and sign-in.
const OPEN = new Set(["/status", "/auth/login", "/auth/mfa", "/auth/demo", "/auth/sso/start", "/auth/sso/callback"]);
app.use("/api", (req, res, next) => {
  if (OPEN.has(req.path) || req.user) return next();
  res.status(401).json({ error: "Sign in first." });
});
// Until a temporary password is replaced and (where the office requires it)
// two-step sign-in is set up, a session reaches only these.
const GATE_OPEN = new Set(["/status", "/auth/me", "/auth/logout", "/auth/password", "/auth/mfa/setup", "/auth/mfa/enable"]);
app.use("/api", (req, res, next) => {
  const gate = req.user ? auth.gateFor(req.user, req.authSession) : null;
  if (!gate || GATE_OPEN.has(req.path)) return next();
  res.status(403).json({ error: gate === "password" ? "Choose your own password first." : "Set up two-step sign-in first.", gate });
});
const MAX_FILE = 50 * 1024 * 1024;
const MAX_REQUEST = 200 * 1024 * 1024;
const parseUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE, files: 50 } });
// Every uploaded file is scanned for viruses before any handler sees it
// (server/scan.js). A threat refuses the whole upload; so does a scanner that
// cannot be reached (fail closed). Without a configured scanner this passes.
async function scanUploads(req, res, next) {
  const files = [...(req.files ?? []), ...(req.file ? [req.file] : [])];
  if (!files.length || !scan.scanner()) return next();
  for (const f of files) {
    let r;
    try {
      r = await scan.scanBuffer(readUpload(f), f.originalname);
    } catch (err) {
      console.error("virus scan failed:", err.message);
      return res.status(503).json({ error: `Uploads are paused because ${err.message}. Try again later, or tell your administrator.` });
    }
    if (!r.clean) {
      const name = String(f.originalname ?? "file").slice(0, 120);
      store.audit(officeLog(), actor(req), "upload.blocked", name, { threat: r.threat, size: f.size, path: req.path });
      compliance.alert(officeLog(), "Malware blocked", `${req.user?.name ?? "Someone"} uploaded "${name}"; the virus scanner found ${r.threat}. It was not stored.`, { threat: r.threat });
      return res.status(422).json({ error: `"${name}" was not uploaded: the virus scanner found ${r.threat}. Nothing in this upload was stored.` });
    }
    f.scanned = true;
  }
  next();
}
const upload = {
  array: (...a) => [parseUpload.array(...a), scanUploads],
  single: (...a) => [parseUpload.single(...a), scanUploads],
};
// A request over MAX_REQUEST is refused before any of it is read.
const sizeGuard = (req, res, next) => (Number(req.get("content-length")) > MAX_REQUEST ? res.status(413).json({ error: "Upload too large (200 MB per request)." }) : next());
const readUpload = (f) => f.buffer ?? fs.readFileSync(f.path);
const discardUploads = () => {};

// The signed-in user, as recorded in audit entries and on records.
function actor(req) {
  const u = req.user;
  return u ? { id: u.id, name: u.name, role: u.role } : { name: "system", role: "system" };
}
// Office-wide records (templates, precedents) of the signed-in user's office.
const mine = (col) => store.all(col).filter((x) => x.officeId === auth.current()?.officeId);
const mineGet = (col, id) => mine(col).find((x) => x.id === id) ?? null;
const officeLog = () => `office:${auth.current()?.officeId}`;
const requireAdmin = (req) => { if (!req.user?.admin) throw Object.assign(new Error("Only an office administrator can do this."), { status: 403 }); };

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

// Live progress for slow (Claude) requests: see progress.js.
app.use("/api", progress.middleware);
app.get("/api/jobs/:id", (req, res) => {
  const job = progress.get(req.params.id, req.user);
  if (!job) return res.status(404).json({ error: "Not found" });
  res.json({ ...job, elapsedMs: Date.now() - job.startedAt });
});

// Bar licences: the states a lawyer may practise in. A person records their
// own; an administrator can correct anyone's in their office
// (PATCH /api/admin/users/:id with licenses).
function setLicenses(target, list, who) {
  const licenses = auth.cleanLicenses(list);
  const before = target.licenses ?? [];
  store.update("users", target.id, { licenses });
  store.audit(officeLog(), who, "user.licenses", target.id, { name: target.name, before, after: licenses });
  return auth.publicUser(store.get("users", target.id));
}
app.patch("/api/me", wrap((req, res) => {
  if (!("licenses" in (req.body ?? {}))) throw bad("Nothing to change (send licenses).");
  res.json(setLicenses(req.user, req.body.licenses, actor(req)));
}));

// Law settings of the signed-in person's office: the home state every new
// case starts with, and whether attorneys may ask Nyaya for possible charges.
// Changed through PATCH /api/admin/office (homeState, possibleCharges).
app.get("/api/office", (req, res) => {
  res.json({ office: office.getOffice(req.user.officeId), jurisdictions: law.JURISDICTIONS.map((j) => ({ code: j.code, name: j.name, law: office.lawSource(j.code).mode })) });
});

// Law text for a citation chip (law is public; any signed-in user may read it).
// Find law to link to an element: a citation ("Penal Code 459") or words.
app.get("/api/cases/:id/law-search", wrap((req, res) => {
  const c = need("cases", req.params.id);
  const q = String(req.query.q ?? "").trim().slice(0, 200);
  if (!q) return res.json([]);
  res.json(law.resolveCitation(q, [...new Set([c.lawState || "CA", "US"])].filter((j) => law.library(j))));
}));

app.get("/api/law/:id", wrap((req, res) => {
  const ref = law.lawRefs([req.params.id])[req.params.id] ?? store.all("lawCache").flatMap((x) => x.passages ?? []).find((p) => p.id === req.params.id);
  if (!ref) throw Object.assign(new Error("No such law passage."), { status: 404 });
  res.json({ id: req.params.id, ...ref });
}));

function need(collection, id) {
  const rec = store.get(collection, id);
  if (!rec) throw Object.assign(new Error(`${collection} ${id} not found`), { status: 404 });
  auth.checkRecord(collection, rec);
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

// The statute text behind an element of a charge: set when an attorney adds a
// charge's elements to the matrix, or linked by hand. Elements added before
// links were kept get theirs from the checklist the analysis used.
function issueLaw(i) {
  if (Array.isArray(i.lawIds)) return i;
  if (i.origin?.via !== "possible_charges") return { ...i, lawIds: [] };
  const state = store.get("chargeAnalyses", i.origin.analysisId)?.state ?? "CA";
  const el = law.checklists(state)?.offenses.find((o) => o.id === i.origin.offenseId)?.elements.find((e) => e.id === i.origin.elementId);
  return { ...i, lawIds: (el?.law ?? []).filter((id) => law.lawPassage(id)) };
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
// System use notification shown before sign-in (CJIS Security Policy
// "system use notification"; NIST SP 800-53 AC-8). An agency can replace
// the wording with its approved text in NYAYA_SIGNIN_NOTICE.
const SIGNIN_NOTICE = process.env.NYAYA_SIGNIN_NOTICE || "This is a restricted system for authorized users only. All activity is monitored, recorded and subject to audit. Unauthorized access, use or disclosure of information in this system is prohibited and may result in criminal, civil or administrative penalties. By signing in, you acknowledge and consent to these conditions.";
// Before sign-in only the notice is shown; configuration details need a session.
app.get("/api/status", (req, res) => res.json(req.user
  ? { ai: { ...ai.aiStatus(), only: process.env.NYAYA_CLAUDE_FEATURES || null }, aiFor: ai.aiFor(), transcription: transcribeStatus(), version: "0.1.0", notice: SIGNIN_NOTICE, idleMinutes: auth.IDLE_MS / 60e3, sso: sso.config() ? { name: sso.config().name } : null }
  : { notice: SIGNIN_NOTICE, ai: { mode: "offline" }, sso: sso.config() ? { name: sso.config().name } : null }));

app.get("/api/cases", (req, res) => {
  res.json(
    store.all("cases").filter((c) => auth.caseAccess(req.user, c)).map((c) => ({
      access: auth.caseAccess(req.user, c),
      ...c,
      counts: {
        sources: store.all("sources", { caseId: c.id }).length,
        failed: store.all("sources", { caseId: c.id }).filter((s) => !["processed", "duplicate", "retracted"].includes(s.status)).length,
        unreviewed: live("assertions", c.id).filter((a) => a.status === "unreviewed").length,
        openContradictions: live("contradictions", c.id).filter((x) => x.disposition === "open" && !x.minor).length,
        pendingDisclosures: store.all("disclosures", { caseId: c.id }).filter((d) => d.status === "pending_review").length,
      },
    })),
  );
});

app.post("/api/cases", wrap((req, res) => {
  const { mode, title, caseNumber = "", jurisdiction = "", matterType = "", lawState = office.getOffice(req.user.officeId).homeState } = req.body ?? {};
  if (!law.isJurisdiction(lawState)) throw bad("lawState must be a state code such as CA, or US for federal");
  if (!["prosecution", "professional"].includes(mode)) throw bad("mode must be prosecution or professional");
  if (typeof title !== "string" || !title.trim()) throw bad("title is required");
  for (const [k, v] of Object.entries({ caseNumber, jurisdiction, matterType })) if (typeof v !== "string") throw bad(`${k} must be text`);
  const c = store.insert("cases", { mode, title: title.trim().slice(0, 200), caseNumber: caseNumber.slice(0, 80), jurisdiction: jurisdiction.slice(0, 120), matterType: matterType.slice(0, 120), lawState, status: "Open", createdAt: new Date().toISOString(), createdBy: req.user.name, team: [{ name: req.user.name, role: req.user.role }], deadlines: [], expected: [], officeId: req.user.officeId, members: [{ userId: req.user.id, access: "edit" }] });
  store.audit(c.id, actor(req), "case.created", c.id, { title: c.title });
  res.json(c);
}));

app.get("/api/cases/:id", wrap((req, res) => {
  const c = need("cases", req.params.id);
  const caseId = c.id;
  res.json({
    case: c,
    ...caseData(caseId),
    sources: store.all("sources", { caseId }).map((s) => ({ ...s, conversion: conversionFor(s) })),
    assertions: live("assertions", caseId),
    events: live("events", caseId),
    issues: store.all("issues", { caseId }).map(issueLaw),
    contradictions: live("contradictions", caseId),
    removed: removedItems(caseId),
    disclosures: store.all("disclosures", { caseId }),
    qa: store.all("qa", { caseId }).slice(-30),
    office: office.getOffice(c.officeId),
    law: office.caseLawStatus(c, liveData(caseId).passages),
    tables: store.all("tables", { caseId }).filter((t) => !t.archived),
    archivedTables: store.all("tables", { caseId }).filter((t) => t.archived),
    templates: Object.entries(TEMPLATES).filter(([, t]) => !t.mode || t.mode === c.mode).map(([id, t]) => ({ id, title: t.title, columns: t.columns })),
  });
}));

app.patch("/api/cases/:id", wrap((req, res) => {
  const c = need("cases", req.params.id);
  const allowed = ["title", "caseNumber", "jurisdiction", "matterType", "status", "expected", "deadlines", "team", "lawState"];
  const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
  const patch = Object.fromEntries(Object.entries(body).filter(([k]) => allowed.includes(k)));
  for (const k of ["title", "caseNumber", "jurisdiction", "matterType", "status"]) if (k in patch && typeof patch[k] !== "string") throw bad(`${k} must be text`);
  for (const k of ["expected", "deadlines", "team"]) if (k in patch && !Array.isArray(patch[k])) throw bad(`${k} must be a list`);
  if ("lawState" in patch) {
    if (!req.user.admin && !auth.isLawyer(req.user)) throw Object.assign(new Error("Only an attorney or administrator can change which state's law applies."), { status: 403 });
    if (patch.lawState !== null && !law.isJurisdiction(patch.lawState)) throw bad("lawState must be a state code such as CA, or US for federal");
  }
  if ("team" in patch) {
    if (!req.user.admin && !auth.DECIDER.test(req.user.role)) throw Object.assign(new Error("Only an attorney or administrator can change who is on the case."), { status: 403 });
    patch.team = patch.team.filter((t) => typeof t?.name === "string" && typeof t?.role === "string").map((t) => ({ name: t.name.trim(), role: t.role.trim() }));
  }
  const before = Object.fromEntries(Object.keys(patch).map((k) => [k, c[k]]));
  // Retention runs from the date a case is closed.
  if (patch.status != null) patch.closedAt = CLOSED.test(patch.status) ? (CLOSED.test(c.status ?? "") ? c.closedAt : new Date().toISOString()) : null;
  store.update("cases", c.id, patch);
  store.audit(c.id, actor(req), "case.updated", c.id, { before, after: patch });
  res.json(c);
}));

app.get("/api/cases/:id/law", wrap((req, res) => {
  const c = need("cases", req.params.id);
  res.json(office.caseLawStatus(c, liveData(c.id).passages));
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
  const prevNote = Object.fromEntries(prev.notes.map((n) => [n.id, n]));
  const changes = {
    notesAdded: clean.notes.filter((n) => !prevNote[n.id]).map((n) => n.text.slice(0, 300)),
    notesRemoved: prev.notes.filter((n) => !ids(clean.notes).has(n.id)).map((n) => n.text.slice(0, 300)),
    notesEdited: clean.notes.filter((n) => prevNote[n.id] && prevNote[n.id].text !== n.text).map((n) => ({ before: prevNote[n.id].text.slice(0, 300), after: n.text.slice(0, 300) })),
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
// Audit integrity and checkpoints

// Where in the log a problem is, without revealing another office's cases.
function visibleWhere(at) {
  if (!at) return null;
  const c = store.get("cases", at.caseId);
  const mineToo = auth.caseAccess(auth.current(), c) || at.caseId === officeLog();
  return mineToo ? at : { index: at.index, at: at.at, action: "(entry outside your office)", caseId: "(hidden)" };
}

app.get("/api/audit/verify", wrap((req, res) => {
  const r = store.verifyAudit();
  const anchors = anchorCheck();
  const out = { ...r, at: visibleWhere(r.at), anchors };
  if (r.ok && !anchors.ok) Object.assign(out, { ok: false, problem: anchors.problem });
  store.audit(officeLog(), actor(req), "audit.verified", "audit", { ok: out.ok, entries: r.entries, problem: out.problem ?? null });
  res.json(out);
}));

// A checkpoint is the entry count and the newest fingerprint at one moment.
// Kept outside Nyaya (printed, emailed, on other storage), it later proves
// the log up to that point was not rewritten, even by someone with full
// access to the server.
function checkpoint() {
  const r = store.verifyAudit();
  return { kind: "nyaya-audit-checkpoint", entries: r.entries, head: r.head ?? store.verifyAudit().head, at: new Date().toISOString(), intact: r.ok };
}

app.get("/api/audit/checkpoint", wrap((req, res) => {
  const cp = checkpoint();
  store.audit(officeLog(), actor(req), "audit.checkpoint_downloaded", "audit", { entries: cp.entries, head: cp.head });
  res.attachment(`nyaya-audit-checkpoint-${cp.at.slice(0, 10)}.json`).json(cp);
}));

app.post("/api/audit/compare", wrap((req, res) => {
  const { entries, head } = req.body ?? {};
  if (!Number.isInteger(Number(entries)) || !/^[0-9a-f]{64}$/.test(String(head))) throw bad("That is not a Nyaya audit checkpoint.");
  const r = store.matchCheckpoint({ entries, head });
  store.audit(officeLog(), actor(req), "audit.checkpoint_compared", "audit", { entries: Number(entries), ok: r.ok });
  res.json(r);
}));

// Automatic anchoring: with NYAYA_ANCHOR_DIR set (ideally storage the Nyaya
// server cannot rewrite, such as a write-once bucket or another machine's
// share), a checkpoint is appended there every hour and at start-up, and
// every integrity check compares the log against all of them.
const ANCHOR_DIR = process.env.NYAYA_ANCHOR_DIR ? path.resolve(process.env.NYAYA_ANCHOR_DIR) : null;
const ANCHOR_FILE = ANCHOR_DIR && path.join(ANCHOR_DIR, "nyaya-audit-anchors.jsonl");
function writeAnchor() {
  if (!ANCHOR_FILE) return;
  try {
    fs.mkdirSync(ANCHOR_DIR, { recursive: true });
    const cp = checkpoint();
    if (cp.entries) fs.appendFileSync(ANCHOR_FILE, `${JSON.stringify(cp)}\n`);
  } catch (e) { console.error(`Could not write audit anchor: ${e.message}`); }
}
function anchorCheck() {
  if (!ANCHOR_FILE) return { ok: true, configured: false };
  let lines = [];
  try { lines = fs.readFileSync(ANCHOR_FILE, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return { ok: true, configured: true, checked: 0 }; }
  for (const cp of lines) {
    const r = store.matchCheckpoint(cp);
    if (!r.ok) return { ok: false, configured: true, checked: lines.length, problem: `An automatic checkpoint from ${cp.at} no longer matches. ${r.problem}` };
  }
  return { ok: true, configured: true, checked: lines.length, last: lines.at(-1)?.at ?? null };
}
writeAnchor();
setInterval(writeAnchor, 3600e3).unref();

// ---------------------------------------------------------------------------
// Sign-in

// Five failed sign-ins for a username, whether or not it exists, pause that
// username for a minute. This slows password guessing across many usernames
// (account lockout only covers real accounts) and answers the same either way.
const THROTTLE_FAILS = 5;
const THROTTLE_MS = 60 * 1000;
const throttle = new Map();
app.post("/api/auth/login", wrap((req, res) => {
  const k = String(req.body?.username ?? "").trim().toLowerCase().slice(0, 80);
  const now = Date.now();
  const t = throttle.get(k);
  if (t?.until > now) return res.status(429).json({ error: "Too many failed sign-ins for this username. Wait a minute and try again. If your account is locked, an administrator can unlock it." });
  const r = auth.attemptLogin(req.body?.username, req.body?.password);
  if (r.error) {
    const fails = (t && !(t.until && t.until <= now) ? t.fails : 0) + 1;
    if (throttle.size > 10000) throttle.clear();
    throttle.set(k, fails >= THROTTLE_FAILS ? { fails: 0, until: now + THROTTLE_MS } : { fails, until: 0 });
    return res.status(401).json({ error: r.error });
  }
  throttle.delete(k);
  // Two-step sign-in: no session yet, only a short-lived ticket for the code.
  if (r.mfa) return res.json({ mfaRequired: true, ticket: mfa.issueTicket(r.user.id) });
  auth.startSession(res, r.user, req);
  res.json(auth.publicUser(r.user));
}));

// The second step: an authenticator code, or one of the recovery codes.
app.post("/api/auth/mfa", wrap((req, res) => {
  const { code } = req.body ?? {};
  // After single sign-on the ticket is in a short-lived cookie instead.
  const fromCookie = auth.parseCookies(req.get("cookie"))[SSO_MFA_COOKIE];
  const ticket = typeof req.body?.ticket === "string" ? req.body.ticket : fromCookie;
  const ssoTwoStep = !req.body?.ticket && !!fromCookie;
  const t = typeof ticket === "string" ? mfa.peekTicket(ticket) : null;
  const restart = (error) => {
    if (typeof ticket === "string") mfa.endTicket(ticket);
    if (ssoTwoStep) res.clearCookie(SSO_MFA_COOKIE, { path: "/api/auth/mfa" });
    return res.status(401).json({ error, restart: true });
  };
  if (!t) return restart("This sign-in has expired. Enter your password again.");
  const u = store.get("users", t.userId);
  if (!u || !u.active || !u.mfaEnabled) return restart("This sign-in has expired. Enter your password again.");
  if (auth.isLocked(u)) return restart("Too many failed attempts. The account is locked for 15 minutes.");
  let method = null;
  const patch = {};
  const step = mfa.verifyTotp(u.mfaSecret, code, u.mfaLastStep ?? null);
  if (step !== null) {
    method = "authenticator";
    patch.mfaLastStep = step;
  } else if (mfa.looksLikeRecovery(code)) {
    const h = mfa.hashRecovery(code);
    const list = u.mfaRecovery ?? [];
    if (list.includes(h)) {
      method = "recovery code";
      patch.mfaRecovery = list.filter((x) => x !== h);
    }
  }
  if (!method) {
    mfa.failTicket(ticket);
    const r = auth.recordFailure(u, "wrong two-step code");
    const gone = !mfa.peekTicket(ticket);
    if (gone && ssoTwoStep) res.clearCookie(SSO_MFA_COOKIE, { path: "/api/auth/mfa" });
    return res.status(401).json({ error: r.error, restart: gone });
  }
  mfa.endTicket(ticket);
  if (ssoTwoStep) res.clearCookie(SSO_MFA_COOKIE, { path: "/api/auth/mfa" });
  store.update("users", u.id, patch);
  auth.finishLogin(u, method);
  if (method === "recovery code") store.audit(`office:${u.officeId}`, { name: u.name, role: u.role }, "auth.recovery_code_used", u.id, { left: patch.mfaRecovery.length });
  auth.startSession(res, u, req, ssoTwoStep ? { method: "sso" } : {});
  res.json(auth.publicUser(u));
}));

// Setting up two-step sign-in for yourself.
const MFA_ISSUER = process.env.NYAYA_MFA_ISSUER || "Nyaya";
app.post("/api/auth/mfa/setup", wrap((req, res) => {
  const u = req.user;
  if (u.mfaEnabled) throw Object.assign(new Error("Two-step sign-in is already on. Turn it off first, or ask an administrator to reset it, to move it to a new phone."), { status: 409 });
  const secret = mfa.newSecret();
  store.update("users", u.id, { mfaPending: { secret, at: Date.now() } });
  const uri = mfa.otpauthUri({ issuer: MFA_ISSUER, account: u.username, secret });
  res.json({ secret: secret.match(/.{1,4}/g).join(" "), uri, qr: mfa.qrSvg(uri) });
}));

app.post("/api/auth/mfa/enable", wrap((req, res) => {
  const u = req.user;
  if (u.mfaEnabled) throw Object.assign(new Error("Two-step sign-in is already on."), { status: 409 });
  const p = u.mfaPending;
  if (!p || Date.now() - p.at > 15 * 60e3) throw bad("The setup expired. Start again to get a new code to scan.");
  const step = mfa.verifyTotp(p.secret, req.body?.code, null);
  if (step === null) throw bad("That code is not right. Check that your phone sets its time automatically, then enter the current code.");
  const codes = mfa.newRecoveryCodes();
  store.update("users", u.id, { mfaEnabled: true, mfaSecret: p.secret, mfaLastStep: step, mfaRecovery: codes.map(mfa.hashRecovery), mfaEnabledAt: new Date().toISOString(), mfaPending: null });
  // Sessions that started without two-step sign-in end; this one continues.
  auth.endOtherSessions(u.id, auth.sessionIdOf(req));
  store.audit(officeLog(), actor(req), "auth.mfa_enabled", u.id, {});
  res.json({ recoveryCodes: codes, me: auth.publicUser(u) });
}));

// A current code is needed to change two-step settings, so a session left
// open on a shared computer cannot remove it. Wrong codes count toward lockout.
function requireCurrentCode(req) {
  const u = req.user;
  const step = mfa.verifyTotp(u.mfaSecret, req.body?.code, u.mfaLastStep ?? null);
  if (step === null) {
    auth.recordFailure(u, "wrong two-step code");
    if (auth.isLocked(u)) auth.endAllSessions(u.id);
    throw bad("That code is not right. Enter the current code from your authenticator app.");
  }
  store.update("users", u.id, { mfaLastStep: step });
}

app.post("/api/auth/mfa/recovery-codes", wrap((req, res) => {
  if (!req.user.mfaEnabled) throw bad("Two-step sign-in is not on.");
  requireCurrentCode(req);
  const codes = mfa.newRecoveryCodes();
  store.update("users", req.user.id, { mfaRecovery: codes.map(mfa.hashRecovery) });
  store.audit(officeLog(), actor(req), "auth.recovery_codes_replaced", req.user.id, {});
  res.json({ recoveryCodes: codes });
}));

app.post("/api/auth/mfa/disable", wrap((req, res) => {
  const u = req.user;
  if (!u.mfaEnabled) throw bad("Two-step sign-in is not on.");
  if (mfa.requiredFor(store.get("offices", u.officeId))) throw Object.assign(new Error("Your office requires two-step sign-in. To move it to a new phone, ask an administrator to reset it."), { status: 403 });
  if (!auth.checkPassword(req.body?.password, u.passwordHash)) throw bad("Your password is wrong.");
  requireCurrentCode(req);
  store.update("users", u.id, { mfaEnabled: false, mfaSecret: null, mfaRecovery: [], mfaLastStep: null, mfaPending: null });
  store.audit(officeLog(), actor(req), "auth.mfa_disabled", u.id, {});
  res.json(auth.publicUser(u));
}));

app.post("/api/auth/logout", wrap(async (req, res) => {
  store.audit(officeLog(), actor(req), "auth.signed_out", req.user.id, {});
  const wasSso = req.authSession?.method === "sso";
  auth.endSession(req, res);
  // Also sign out at the identity provider, where it supports that.
  const ssoLogout = wasSso && sso.config() ? await sso.logoutUrl(process.env.NYAYA_OIDC_POST_LOGOUT_URI || null) : null;
  res.json({ ok: true, ssoLogout });
}));

// ---------------------------------------------------------------------------
// Single sign-on (server/sso.js)

const SSO_STATE_COOKIE = "nyaya_sso";
const SSO_MFA_COOKIE = "nyaya_sso_mfa";
const secureCookie = (req) => req.secure || process.env.NYAYA_SECURE_COOKIES === "1";
// Fixed messages only: nothing from the provider is reflected into the page.
const ssoFail = (res, reason) => res.redirect(303, `/?sso_error=${encodeURIComponent(reason)}`);

app.get("/api/auth/sso/start", wrap(async (req, res) => {
  const c = sso.config();
  if (!c) return res.status(404).json({ error: "Single sign-on is not set up." });
  const redirectUri = c.redirectUri ?? `${req.protocol}://${req.get("host")}/api/auth/sso/callback`;
  let r;
  try { r = await sso.begin(redirectUri); } catch (err) { console.error("SSO start failed:", err.message); return ssoFail(res, "unavailable"); }
  // Lax: this cookie must come back on the provider's redirect to the callback.
  res.cookie(SSO_STATE_COOKIE, r.state, { httpOnly: true, sameSite: "lax", secure: secureCookie(req), path: "/api/auth/sso", maxAge: 10 * 60e3 });
  res.redirect(302, r.url);
}));

app.get("/api/auth/sso/callback", wrap(async (req, res) => {
  const c = sso.config();
  if (!c) return res.status(404).json({ error: "Single sign-on is not set up." });
  const cookieState = auth.parseCookies(req.get("cookie"))[SSO_STATE_COOKIE];
  res.clearCookie(SSO_STATE_COOKIE, { path: "/api/auth/sso" });
  const sys = { name: "single sign-on", role: "sign-in" };
  if (req.query.error) {
    store.audit("office:unknown", sys, "auth.failed", "unknown", { reason: `single sign-on: provider returned ${String(req.query.error).slice(0, 60)}` });
    return ssoFail(res, "provider");
  }
  let result;
  try {
    result = await sso.finish({ state: req.query.state, code: req.query.code, cookieState });
  } catch (err) {
    store.audit("office:unknown", sys, "auth.failed", "unknown", { reason: `single sign-on: ${err.message}`.slice(0, 300) });
    return ssoFail(res, "failed");
  }
  const { claims } = result;
  const candidates = store.all("users").filter((u) => !c.office || u.officeId === c.office);
  const m = sso.matchUser(claims, candidates);
  const who = String(claims.preferred_username ?? claims.email ?? claims.sub).slice(0, 120);
  if (m.error) {
    store.audit("office:unknown", { name: who, role: "sign-in" }, "auth.failed", "unknown", { reason: `single sign-on: ${m.error}` });
    return ssoFail(res, m.error);
  }
  const u = m.user;
  const scope = `office:${u.officeId}`;
  if (!u.active) {
    store.audit(scope, { name: u.name, role: u.role }, "auth.failed", u.id, { reason: "single sign-on: account disabled" });
    return ssoFail(res, "no-account");
  }
  if (auth.isLocked(u)) {
    store.audit(scope, { name: u.name, role: u.role }, "auth.failed", u.id, { reason: "single sign-on: account locked" });
    return ssoFail(res, "locked");
  }
  if (m.link) {
    store.update("users", u.id, { ssoSubject: m.subject });
    store.audit(scope, { name: u.name, role: u.role }, "auth.sso_linked", u.id, { identity: who });
  }
  if (result.mfa) {
    auth.finishLogin(u, "identity provider");
    auth.startSession(res, u, req, { method: "sso", twoStep: "provider" });
    return res.redirect(303, "/");
  }
  // The provider did not do multi-factor: Nyaya's own code, if set up.
  if (u.mfaEnabled) {
    store.audit(scope, { name: u.name, role: u.role }, "auth.password_ok", u.id, { via: "single sign-on", next: "two-step code" });
    res.cookie(SSO_MFA_COOKIE, mfa.issueTicket(u.id), { httpOnly: true, sameSite: "strict", secure: secureCookie(req), path: "/api/auth/mfa", maxAge: 5 * 60e3 });
    return res.redirect(303, "/?sso=code");
  }
  auth.finishLogin(u, null);
  auth.startSession(res, u, req, { method: "sso" });
  res.redirect(303, "/");
}));

app.get("/api/auth/me", wrap((req, res) => res.json(auth.publicUser(req.user, req.authSession))));

// Demo accounts are listed on the sign-in page only while demo offices exist.
app.get("/api/auth/demo", wrap((req, res) => {
  const demo = store.all("offices").filter((o) => o.demo);
  res.json(demo.length ? { offices: demo.map((o) => ({ name: o.name, users: store.all("users", { officeId: o.id }).filter((u) => u.active).map((u) => ({ username: u.username, name: u.name, role: u.role, admin: !!u.admin })) })) } : null);
}));

app.post("/api/auth/password", wrap((req, res) => {
  const { current: cur, next } = req.body ?? {};
  if (!auth.checkPassword(cur, req.user.passwordHash)) throw bad("Your current password is wrong.");
  const problem = auth.passwordProblem(next, req.user);
  if (problem) throw bad(problem);
  if (cur === next) throw bad("Choose a password different from the current one.");
  store.update("users", req.user.id, { passwordHash: auth.hashPassword(next), mustChangePassword: false, passwordChangedAt: new Date().toISOString() });
  // Sign out every other session (and pending two-step sign-ins); keep this one.
  auth.endOtherSessions(req.user.id, auth.sessionIdOf(req));
  mfa.endTicketsFor(req.user.id);
  store.audit(officeLog(), actor(req), "auth.password_changed", req.user.id, {});
  res.json({ ok: true });
}));

// ---------------------------------------------------------------------------
// Office administration

const userRow = (u) => ({ id: u.id, username: u.username, name: u.name, role: u.role, admin: !!u.admin, active: u.active, mustChangePassword: !!u.mustChangePassword, mfaEnabled: !!u.mfaEnabled, ssoId: u.ssoId ?? null, ssoLinked: !!u.ssoSubject, lastLoginAt: u.lastLoginAt ?? null, locked: !!(u.lockedUntil && Date.now() < u.lockedUntil), createdAt: u.createdAt, lawyer: auth.isLawyer(u), licenses: u.licenses ?? [] });

// Names and roles of the office's active users, for choosing case members.
app.get("/api/office/users", wrap((req, res) => {
  res.json(store.all("users", { officeId: req.user.officeId }).filter((u) => u.active).map((u) => ({ id: u.id, name: u.name, role: u.role })));
}));

app.get("/api/admin/users", wrap((req, res) => {
  requireAdmin(req);
  res.json(store.all("users", { officeId: req.user.officeId }).map(userRow));
}));

// The identity a person has at the organisation's identity provider (usually
// their work email), matched at their first single sign-on.
function cleanSsoId(v) {
  if (v == null || v === "") return null;
  const s = String(v).trim().toLowerCase();
  if (s.length > 200 || /\s/.test(s)) throw bad("Single sign-on identity: one value without spaces, e.g. a work email address.");
  if (store.all("users").some((u) => u.ssoId === s)) throw bad("Another account already has that single sign-on identity.");
  return s;
}

app.post("/api/admin/users", wrap((req, res) => {
  requireAdmin(req);
  const username = String(req.body.username ?? "").trim().toLowerCase();
  const name = String(req.body.name ?? "").trim().slice(0, 80);
  const role = String(req.body.role ?? "").trim().slice(0, 80);
  if (!/^[a-z0-9._-]{3,40}$/.test(username)) throw bad("Username: 3 to 40 letters, numbers, dots, dashes or underscores.");
  if (!name || !role) throw bad("Name and role are required.");
  if (store.all("users").some((u) => u.username === username)) throw bad("That username is taken.");
  const problem = auth.passwordProblem(req.body.password, { username, name });
  if (problem) throw bad(`Temporary password: ${problem}`);
  const ssoId = cleanSsoId(req.body.ssoId);
  const u = store.insert("users", { officeId: req.user.officeId, username, name, role, admin: !!req.body.admin, active: true, passwordHash: auth.hashPassword(req.body.password), mustChangePassword: true, licenses: auth.cleanLicenses(req.body.licenses), createdAt: new Date().toISOString(), createdBy: req.user.name, ...(ssoId ? { ssoId } : {}) });
  store.audit(officeLog(), actor(req), "user.created", u.id, { username, name, role, admin: u.admin });
  res.json(userRow(u));
}));

app.patch("/api/admin/users/:id", wrap((req, res) => {
  requireAdmin(req);
  const u = need("users", req.params.id);
  const patch = {};
  for (const k of ["name", "role"]) if (req.body[k] != null) patch[k] = String(req.body[k]).trim().slice(0, 80) || u[k];
  if (req.body.admin != null) patch.admin = !!req.body.admin;
  if (req.body.active != null) patch.active = !!req.body.active;
  // Re-enabled after being switched off (for inactivity or by hand): start the
  // inactivity clock again, or the hourly check would switch it off at once.
  if (patch.active === true && !u.active) Object.assign(patch, { reactivatedAt: new Date().toISOString(), disabledReason: null, disabledAt: null });
  // A new identity, or unlinking, means the next single sign-on links afresh.
  if (req.body.ssoId !== undefined && (req.body.ssoId || null) !== (u.ssoId ?? null)) Object.assign(patch, { ssoId: cleanSsoId(req.body.ssoId), ssoSubject: null });
  if (req.body.unlinkSso) patch.ssoSubject = null;
  if (req.body.licenses !== undefined) patch.licenses = auth.cleanLicenses(req.body.licenses);
  if (req.body.unlock) {
    Object.assign(patch, { lockedUntil: null, failedLogins: 0 });
    throttle.delete(u.username.toLowerCase());
  }
  // A lost phone: the person sets two-step sign-in up again at next sign-in.
  if (req.body.resetMfa) {
    if (u.id === req.user.id) throw bad("Use your own account menu to change your two-step sign-in.");
    Object.assign(patch, { mfaEnabled: false, mfaSecret: null, mfaRecovery: [], mfaLastStep: null, mfaPending: null });
  }
  if (req.body.password != null) {
    const problem = auth.passwordProblem(req.body.password, u);
    if (problem) throw bad(`Temporary password: ${problem}`);
    Object.assign(patch, { passwordHash: auth.hashPassword(req.body.password), mustChangePassword: true, lockedUntil: null, failedLogins: 0 });
  }
  const admins = store.all("users", { officeId: u.officeId }).filter((x) => x.admin && x.active && x.id !== u.id);
  if ((patch.admin === false || patch.active === false) && u.admin && !admins.length) throw bad("The office needs at least one active administrator.");
  if (u.id === req.user.id && patch.active === false) throw bad("You cannot disable your own account.");
  const before = Object.fromEntries(Object.keys(patch).filter((k) => !["passwordHash", "lockedUntil", "failedLogins", "mfaSecret", "mfaRecovery", "mfaLastStep", "mfaPending", "ssoSubject"].includes(k)).map((k) => [k, u[k]]));
  const unlinked = patch.ssoSubject === null && !!u.ssoSubject;
  if (unlinked) before.ssoLinked = true;
  store.update("users", u.id, patch);
  if (patch.active === false || patch.passwordHash || req.body.resetMfa || unlinked) { auth.endAllSessions(u.id); mfa.endTicketsFor(u.id); }
  const after = Object.fromEntries(Object.keys(before).map((k) => [k, u[k]]));
  store.audit(officeLog(), actor(req), "user.updated", u.id, { username: u.username, before, after, ...(patch.passwordHash ? { passwordReset: true } : {}), ...(req.body.unlock ? { unlocked: true } : {}), ...(req.body.resetMfa ? { twoStepReset: true } : {}) });
  res.json(userRow(u));
}));

// Signed-in sessions of the office's people. Ending one signs that browser
// out at its next request.
function agentLabel(a = "") {
  const browser = /Edg\//.test(a) ? "Edge" : /Chrome\//.test(a) ? "Chrome" : /Firefox\//.test(a) ? "Firefox" : /Safari\//.test(a) ? "Safari" : a ? "Other browser" : "Unknown";
  const os = /Windows/.test(a) ? "Windows" : /Mac OS X|Macintosh/.test(a) ? "macOS" : /Android/.test(a) ? "Android" : /iPhone|iPad/.test(a) ? "iOS" : /Linux/.test(a) ? "Linux" : "";
  return os ? `${browser} on ${os}` : browser;
}

app.get("/api/admin/sessions", wrap((req, res) => {
  requireAdmin(req);
  const mineNow = auth.sessionIdOf(req);
  const users = Object.fromEntries(store.all("users", { officeId: req.user.officeId }).map((u) => [u.id, u]));
  res.json(store.all("sessions").filter((s) => users[s.userId] && auth.sessionLive(s)).map((s) => ({
    id: s.id, userId: s.userId, name: users[s.userId].name, role: users[s.userId].role,
    startedAt: s.createdAt, lastSeen: new Date(s.lastSeen).toISOString(), expiresAt: new Date(s.expiresAt).toISOString(),
    ip: s.ip ?? null, device: agentLabel(s.agent), current: s.id === mineNow,
  })).sort((a, b) => b.lastSeen.localeCompare(a.lastSeen)));
}));

app.delete("/api/admin/sessions/:sid", wrap((req, res) => {
  requireAdmin(req);
  const s = store.get("sessions", req.params.sid);
  const u = s && store.get("users", s.userId);
  if (!u || u.officeId !== req.user.officeId) throw Object.assign(new Error("Session not found."), { status: 404 });
  if (s.id === auth.sessionIdOf(req)) throw bad("This is your own session: use Sign out.");
  store.remove("sessions", (x) => x.id === s.id);
  store.audit(officeLog(), actor(req), "auth.session_ended", u.id, { username: u.username, device: agentLabel(s.agent), ip: s.ip ?? null });
  res.json({ ok: true });
}));

app.post("/api/admin/users/:id/signout", wrap((req, res) => {
  requireAdmin(req);
  const u = need("users", req.params.id);
  const mineNow = auth.sessionIdOf(req);
  const n = store.all("sessions", { userId: u.id }).filter((s) => s.id !== mineNow).length;
  store.remove("sessions", (s) => s.userId === u.id && s.id !== mineNow);
  store.audit(officeLog(), actor(req), "auth.signed_out_everywhere", u.id, { username: u.username, sessions: n });
  res.json({ ended: n });
}));

// Expired sessions are cleared out every hour.
setInterval(() => { const now = Date.now(); if (store.all("sessions").some((s) => !auth.sessionLive(s, now))) store.remove("sessions", (s) => !auth.sessionLive(s, now)); }, 3600e3).unref();

// Once a real office exists, its administrator can delete the demo offices
// (whose shared password is public) with all their cases and accounts.
app.get("/api/admin/demo", wrap((req, res) => {
  requireAdmin(req);
  const demo = store.all("offices").filter((o) => o.demo);
  res.json({ canRemove: !store.get("offices", req.user.officeId)?.demo, offices: demo.map((o) => ({ name: o.name, users: store.all("users", { officeId: o.id }).length, cases: store.all("cases", { officeId: o.id }).length })) });
}));

app.post("/api/admin/demo/remove", wrap((req, res) => {
  requireAdmin(req);
  if (store.get("offices", req.user.officeId)?.demo) throw Object.assign(new Error("Demo offices can only be removed by an administrator of a real office (create one with npm run setup)."), { status: 403 });
  if (String(req.body.confirm ?? "").trim().toLowerCase() !== "remove demo") throw bad('Type "remove demo" to confirm.');
  const counts = removeDemoOffices(actor(req), officeLog());
  if (!counts) throw bad("There are no demo offices.");
  res.json(counts);
}));

app.patch("/api/admin/office", wrap((req, res) => {
  requireAdmin(req);
  const o = need("offices", req.user.officeId);
  const before = JSON.parse(JSON.stringify(o.settings ?? {}));
  const s = { ...o.settings, retention: { ...o.settings?.retention } };
  if (req.body.requireDraftApproval != null) s.requireDraftApproval = !!req.body.requireDraftApproval;
  if (req.body.outsideServices != null) s.outsideServices = !!req.body.outsideServices;
  if (req.body.ssoOnly != null) {
    if (req.body.ssoOnly && !sso.config()) throw bad("Single sign-on is not set up on this server (NYAYA_OIDC_ISSUER and NYAYA_OIDC_CLIENT_ID).");
    s.ssoOnly = !!req.body.ssoOnly;
  }
  if (req.body.requireMfa != null) {
    if (!req.body.requireMfa && mfa.forcedByServer()) throw bad("This server requires two-step sign-in for everyone (NYAYA_REQUIRE_MFA).");
    s.requireMfa = !!req.body.requireMfa;
  }
  if (req.body.closedCaseYears != null) {
    const y = Number(req.body.closedCaseYears);
    if (!Number.isFinite(y) || y < 1 || y > 100) throw bad("Retention must be between 1 and 100 years.");
    s.retention.closedCaseYears = y;
  }
  Object.assign(s, office.cleanLawSettings(req.body));
  if (req.body.name) o.name = String(req.body.name).trim().slice(0, 120);
  store.update("offices", o.id, { settings: s, name: o.name });
  store.audit(officeLog(), actor(req), "office.settings_changed", o.id, { before, after: s });
  res.json({ ...auth.publicUser(req.user).office, ...office.getOffice(o.id) });
}));

// ---------------------------------------------------------------------------
// Compliance: report, backups, access review (server/compliance.js)

app.get("/api/admin/compliance", wrap((req, res) => {
  requireAdmin(req);
  res.json(compliance.report(req.user.officeId));
}));

app.post("/api/admin/backup", wrap(async (req, res) => {
  requireAdmin(req);
  res.json(await compliance.runBackup("requested", actor(req)));
}));

app.get("/api/admin/access-review.csv", wrap((req, res) => {
  requireAdmin(req);
  store.audit(officeLog(), actor(req), "office.access_review_exported", req.user.officeId, {});
  res.set("Content-Type", "text/csv; charset=utf-8");
  res.set("Content-Disposition", `attachment; filename="access-review-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.set("Content-Security-Policy", "sandbox");
  res.send(compliance.accessReviewCsv(req.user.officeId));
}));

app.post("/api/admin/access-review", wrap((req, res) => {
  requireAdmin(req);
  const note = String(req.body?.note ?? "").slice(0, 1000);
  const review = { at: new Date().toISOString(), by: req.user.name, note };
  store.update("offices", req.user.officeId, { accessReview: review });
  store.audit(officeLog(), actor(req), "office.access_review_confirmed", req.user.officeId, { note });
  res.json(review);
}));

// ---------------------------------------------------------------------------
// Case access and legal hold

const ACCESS = ["edit", "view"];
const canManage = (req, c) => req.user.admin || auth.caseAccess(req.user, c) === "edit";

app.get("/api/cases/:id/members", wrap((req, res) => {
  const c = need("cases", req.params.id);
  res.json((c.members ?? []).map((m) => ({ ...m, ...(store.get("users", m.userId) ? { name: store.get("users", m.userId).name, role: store.get("users", m.userId).role, active: store.get("users", m.userId).active } : { name: "(removed user)" }) })));
}));

app.put("/api/cases/:id/members", wrap((req, res) => {
  const c = need("cases", req.params.id);
  if (!canManage(req, c)) throw Object.assign(new Error("Only people with edit access can change who has access."), { status: 403 });
  const list = Array.isArray(req.body.members) ? req.body.members : [];
  const seen = new Set();
  const members = [];
  for (const m of list) {
    const u = store.get("users", m.userId);
    if (!u || u.officeId !== c.officeId) throw bad("Members must be people in this office.");
    if (!ACCESS.includes(m.access)) throw bad("Access must be edit or view.");
    if (seen.has(u.id)) continue;
    seen.add(u.id);
    members.push({ userId: u.id, access: m.access });
  }
  if (!members.some((m) => m.access === "edit") && !store.all("users", { officeId: c.officeId }).some((u) => u.admin && u.active)) throw bad("Someone must keep edit access.");
  const names = (ms) => ms.map((m) => `${store.get("users", m.userId)?.name ?? m.userId} (${m.access})`);
  const before = names(c.members ?? []);
  store.update("cases", c.id, { members });
  store.audit(c.id, actor(req), "case.access_changed", c.id, { before, after: names(members) });
  res.json(members);
}));

app.put("/api/cases/:id/hold", wrap((req, res) => {
  const c = need("cases", req.params.id);
  if (!req.user.admin && !auth.SUPERVISOR.test(req.user.role) && !DECIDER.test(req.user.role)) throw Object.assign(new Error("Only an attorney, supervisor or administrator can place or lift a legal hold."), { status: 403 });
  const on = !!req.body.on;
  const reason = String(req.body.reason ?? "").trim().slice(0, 1000);
  if (!reason) throw bad(`Give a reason for ${on ? "placing" : "lifting"} the hold.`);
  const before = c.legalHold ?? null;
  const hold = on ? { on: true, reason, by: req.user.name, at: new Date().toISOString() } : null;
  store.update("cases", c.id, { legalHold: hold });
  store.audit(c.id, actor(req), on ? "case.hold_placed" : "case.hold_lifted", c.id, { reason, before: before ? { hold: `On (${before.reason})` } : { hold: "Off" }, after: { hold: on ? `On (${reason})` : "Off" } });
  res.json(c);
}));

// ---------------------------------------------------------------------------
// Retention. A closed case past the office's retention period, and not on
// legal hold, can be disposed of by an administrator: its evidence, work
// product and notes are deleted. The case record, its audit log and a
// manifest of what was deleted (names and fingerprints) are kept.

const CLOSED = /^(closed|dismissed|resolved|settled|concluded|archived)/i;
const addYears = (iso, y) => { const d = new Date(iso); d.setFullYear(d.getFullYear() + y); return d.toISOString(); };

function retentionRow(c, years) {
  const dueAt = c.closedAt ? addYears(c.closedAt, years) : null;
  const state = c.disposed ? "disposed" : c.legalHold?.on ? "hold" : !c.closedAt ? "open" : dueAt <= new Date().toISOString() ? "due" : "retained";
  return { id: c.id, title: c.title, caseNumber: c.caseNumber, status: c.status, closedAt: c.closedAt ?? null, dueAt, state, legalHold: c.legalHold ?? null, disposedAt: c.disposedAt ?? null, disposedBy: c.disposedBy ?? null };
}

app.get("/api/admin/retention", wrap((req, res) => {
  requireAdmin(req);
  const years = store.get("offices", req.user.officeId)?.settings?.retention?.closedCaseYears ?? 7;
  res.json({ years, cases: store.all("cases").filter((c) => c.officeId === req.user.officeId).map((c) => retentionRow(c, years)) });
}));


app.post("/api/admin/retention/:id/dispose", wrap((req, res) => {
  requireAdmin(req);
  const c = need("cases", req.params.id);
  const years = store.get("offices", req.user.officeId)?.settings?.retention?.closedCaseYears ?? 7;
  const row = retentionRow(c, years);
  if (row.state !== "due") throw bad({ disposed: "This case was already disposed of.", hold: "This case is on legal hold.", open: "Only closed cases can be disposed of.", retained: `This case is retained until ${row.dueAt?.slice(0, 10)}.` }[row.state]);
  if (String(req.body.confirm ?? "").trim() !== (c.caseNumber || c.id)) throw bad(`Type the case number (${c.caseNumber || c.id}) to confirm.`);
  const manifest = store.all("sources", { caseId: c.id }).map((s) => ({ name: s.name, sha256: s.sha256 ?? s.hash ?? null }));
  const counts = Object.fromEntries(CASE_CONTENT.map((col) => [col, store.all(col, { caseId: c.id }).length]));
  const files = new Set(store.all("sources", { caseId: c.id }).map((s) => s.storedAs).filter(Boolean));
  const stillUsed = new Set(store.all("sources").filter((s) => s.caseId !== c.id).map((s) => s.storedAs));
  for (const col of CASE_CONTENT) store.remove(col, (r) => r.caseId === c.id);
  for (const f of files) if (!stillUsed.has(f)) store.removeFile(f);
  store.update("cases", c.id, { disposed: true, disposedAt: new Date().toISOString(), disposedBy: req.user.name, board: null, expected: [], deadlines: [] });
  store.audit(c.id, actor(req), "case.disposed", c.id, { retentionYears: years, closedAt: c.closedAt, counts, manifest, reason: String(req.body.reason ?? "").slice(0, 500) });
  res.json(retentionRow(c, years));
}));

// ---------------------------------------------------------------------------
// Item history and restore. Every manual change is recorded in the audit log
// with the values it replaced; restoring applies those values as a new,
// recorded change. Nothing is erased.

const HISTORY = {
  CASE: { col: "cases", kind: "case", fields: ["title", "caseNumber", "jurisdiction", "matterType", "status", "expected", "deadlines", "team"] },
  EV: { col: "events", kind: "event", fields: ["state", "note", "title", "date", "time", "supports"] },
  ISS: { col: "issues", kind: "issue", fields: ["label", "description", "authority", "links", "missing", "questions"] },
  CX: { col: "contradictions", kind: "contradiction", fields: ["disposition", "rationale"] },
  DQ: { col: "disclosures", kind: "disclosure", fields: ["status", "rationale", "productionId"] },
  AS: { col: "assertions", kind: "assertion", fields: ["status", "text"] },
  RT: { col: "tables", kind: "table", fields: ["title", "columns", "rows"] },
};
const historyOf = (id) => HISTORY[String(id).split("-")[0]] ?? null;
// Entries whose "before" can be put back. Creation, AI runs and views cannot.
const RESTORABLE = /^(case\.updated|event\.updated|issue\.updated|contradiction\.reviewed|disclosure\.decided|assertion\.(accepted|rejected|flagged|edited|unreviewed)|table\.updated|\w+\.restored)$/;

function restoreValues(entry) {
  const h = historyOf(entry.target);
  const before = entry.detail?.before;
  if (!h || !RESTORABLE.test(entry.action) || !before || typeof before !== "object") return null;
  const vals = Object.fromEntries(h.fields.filter((f) => f in before).map((f) => [f, before[f]]));
  // Older table entries kept column labels only; those cannot be restored.
  if (vals.columns && vals.columns.some((c) => typeof c !== "object")) delete vals.columns;
  return Object.keys(vals).length ? vals : null;
}

app.get("/api/items/:id/history", wrap((req, res) => {
  const h = historyOf(req.params.id);
  if (!h) throw bad("This kind of item has no change history.");
  const item = need(h.col, req.params.id);
  let entries = store.all("audit", { target: item.id });
  if (h.col === "cases") entries = entries.filter((e) => /^(case|board)\./.test(e.action));
  res.json({
    kind: h.kind,
    current: Object.fromEntries(h.fields.map((f) => [f, item[f]])),
    entries: entries.slice().reverse().map((e) => ({ ...e, restore: restoreValues(e) })),
  });
}));

app.post("/api/audit/:entryId/restore", wrap((req, res) => {
  const entry = need("audit", req.params.entryId);
  const vals = restoreValues(entry);
  if (!vals) throw bad("This change cannot be restored.");
  const h = historyOf(entry.target);
  const item = need(h.col, entry.target);
  if (item.archived) throw bad("Restore the archived item first.");
  const who = actor(req);
  const note = String(req.body?.note ?? "").trim().slice(0, 1000);
  const patch = { ...vals };
  const now = new Date().toISOString();
  if (h.col === "disclosures") {
    if (!DECIDER.test(who.role)) throw Object.assign(new Error(`Only an attorney can restore a disclosure decision. Current role: ${who.role}.`), { status: 403 });
    const decided = patch.status && patch.status !== "pending_review";
    if (patch.status) Object.assign(patch, { decidedBy: decided ? who.name : null, decidedAt: decided ? now : null });
  }
  if (h.col === "contradictions" && patch.disposition) Object.assign(patch, { reviewer: patch.disposition === "open" ? null : who.name, reviewedAt: patch.disposition === "open" ? null : now });
  const current = Object.fromEntries(Object.keys(vals).map((k) => [k, item[k]]));
  if (JSON.stringify(current) === JSON.stringify(vals)) throw bad("The item already has these values.");
  if (h.col === "assertions") item.history.push({ at: now, by: who.name, role: who.role, action: "restored", note: note || `Restored values from before the change of ${entry.at}`, before: item.text !== vals.text ? item.text : undefined });
  store.update(h.col, item.id, patch);
  store.audit(item.caseId ?? item.id, who, `${h.kind}.restored`, item.id, { before: current, after: vals, restoredFrom: entry.id, restoredFromAt: entry.at, note });
  res.json(item);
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
  res.set("Content-Security-Policy", SANDBOX).attachment(s.name).type(path.extname(s.name) || "application/octet-stream").send(store.readFile(s.storedAs));
}));

// Getting text for scans, photos and recordings. Each sends the original to
// an outside service, so a person starts it; the text is labelled with where
// it came from and the original file remains the evidence.
function needsText(s, kind) {
  const conv = conversionFor(s);
  if (s.passageCount > 0) throw conflict("This source already has text.");
  if (kind && conv !== kind) throw bad(kind === "ocr" ? "Only scanned PDFs and photos can be read this way." : "Only audio and video can be transcribed.");
}

app.post("/api/sources/:id/read", wrap(async (req, res) => {
  const s = need("sources", req.params.id);
  needsText(s, "ocr");
  if (ai.aiStatus("ocr").mode !== "claude") throw bad("Reading scans needs Claude, which is not configured (offline mode). Attach a typed transcript instead.");
  const r = await ai.readScanned({ buffer: store.readFile(s.storedAs), ext: path.extname(s.name).toLowerCase(), name: s.name });
  attachText({ source: s, pages: r.pages, textFrom: { method: "ocr", model: r.model, illegible: r.illegible, notes: r.notes }, actor: actor(req) });
  res.json(s);
}));

app.post("/api/sources/:id/transcribe", wrap(async (req, res) => {
  const s = need("sources", req.params.id);
  needsText(s, "transcribe");
  const r = await transcribe({ buffer: store.readFile(s.storedAs), name: s.name, mime: s.mime });
  attachText({ source: s, pages: [r.text], textFrom: { method: "transcription", service: r.service, model: r.model, language: r.language, duration: r.duration }, actor: actor(req) });
  res.json(s);
}));

// A transcript typed or prepared by a person (or an outside transcription
// firm). Text or a file; "[00:01:23] SPEAKER: words" lines become timecoded
// passages and "[Page 2]" lines start a new page.
app.post("/api/sources/:id/transcript", upload.single("file"), wrap(async (req, res) => {
  const s = need("sources", req.params.id);
  needsText(s, null);
  const preparedBy = String(req.body.preparedBy ?? "").trim().slice(0, 200);
  let pages;
  if (req.file) pages = await extractText(req.file.buffer, Buffer.from(req.file.originalname, "latin1").toString("utf8"), req.file.mimetype);
  else pages = [String(req.body.text ?? "")];
  if (!pages.join("").trim()) throw bad("The transcript is empty.");
  attachText({ source: s, pages, textFrom: { method: "manual", preparedBy: preparedBy || null, file: req.file ? Buffer.from(req.file.originalname, "latin1").toString("utf8") : null }, actor: actor(req) });
  res.json(s);
}));

app.post("/api/sources/:id/analyze", wrap(async (req, res) => {
  const s = need("sources", req.params.id);
  if (s.status !== "processed") throw bad(`Source is "${s.status}" and has no indexed text to analyse.`);
  const c = need("cases", s.caseId);
  const { sources, passages } = liveData(c.id);
  const spend = newSpend();
  const result = await metered(c.id, "extraction", actor(req), () => ai.extractFromSource({ caseRec: c, sources, source: s, passages }), spend);
  const priorA = store.all("assertions", { caseId: c.id });
  const existingText = new Set(priorA.map((a) => a.text.toLowerCase()));
  const rejectedText = new Set(priorA.filter((a) => a.status === "rejected" || !actions.isLive(a)).map((a) => a.text.toLowerCase()));
  // Events already in the case (same title, date and time) are not added again;
  // one a person rejected or removed stays rejected.
  const priorE = store.all("events", { caseId: c.id });
  const eventKeys = new Set(priorE.map(rejected.eventKey));
  const rejectedEvents = new Set(priorE.filter((e) => e.state === "rejected" || !actions.isLive(e)).map(rejected.eventKey));
  const method = result.mode === "claude" ? "ai" : "heuristic";
  let nA = 0;
  let nE = 0;
  let skippedRejected = 0;
  for (const a of result.assertions) {
    if (existingText.has(a.text.toLowerCase())) { if (rejectedText.has(a.text.toLowerCase())) skippedRejected++; continue; }
    store.insert("assertions", { caseId: c.id, text: a.text, attributedTo: a.attributed_to, kind: a.kind, method, model: result.model, confidence: a.confidence, support: a.passage_ids, conflicts: [], status: "unreviewed", history: [], createdAt: new Date().toISOString(), createdBy: actor(req).name, fromSource: s.id }, { persist: false });
    nA++;
  }
  for (const e of result.events) {
    const k = rejected.eventKey(e);
    if (eventKeys.has(k)) { if (rejectedEvents.has(k)) skippedRejected++; continue; }
    eventKeys.add(k);
    store.insert("events", { caseId: c.id, title: e.title, date: e.date, time: e.time, supports: e.passage_ids.map((id) => ({ passageId: id, claimedTime: e.time_text })), state: "unreviewed", location: e.location, actors: e.actors, note: "", method, model: result.model, createdAt: new Date().toISOString(), createdBy: actor(req).name, fromSource: s.id }, { persist: false });
    nE++;
  }
  store.audit(c.id, actor(req), "source.analyzed", s.id, { mode: result.mode, model: result.model, assertions: nA, events: nE, skippedRejected }, { persist: false });
  store.save();
  res.json({ mode: result.mode, model: result.model, assertions: nA, events: nE, skippedRejected, cost: spendOut(spend) });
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
  if (!delta.STALE_COLLECTIONS.includes(req.params.collection)) throw bad("Unknown item type.");
  need(req.params.collection, req.params.id); // 404 unless the item is in a case this user can open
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
  const incremental = ai.aiStatus("contradictions").mode === "claude" && !req.body?.full && Boolean(c.cxScan);
  if (incremental && !changed.length) {
    return res.json({ mode: "claude", model: null, found: 0, added: 0, scope: "none", upToDate: true, note: "No sources were added or changed since the last scan, so nothing was sent to the model. Use a full rescan to compare everything again." });
  }
  const spend = newSpend();
  const result = await metered(c.id, "contradictions", actor(req), () => ai.findContradictions({ caseRec: c, sources, passages, events: live("events", c.id), focusSourceIds: incremental ? changed : null }), spend);
  store.update("cases", c.id, { cxScan: { at: new Date().toISOString(), sources: Object.fromEntries(processed.map((s) => [s.id, s.sha256])) } });
  const existing = store.all("contradictions", { caseId: c.id });
  const key = (a, b) => [a, b].sort().join("|");
  const seen = new Set(existing.map((x) => key(x.a, x.b)));
  // The same two statements under new passage ids (a replaced document) are
  // the same contradiction: one a person reviewed or removed stays decided.
  const ptext = (id) => store.get("passages", id)?.text ?? "";
  const fpOf = (x) => x.fp ?? rejected.pairKey(ptext(x.a), ptext(x.b));
  const decided = new Set(existing.filter((x) => x.disposition !== "open" || !actions.isLive(x)).map(fpOf));
  const pending = new Set(existing.filter((x) => x.disposition === "open" && actions.isLive(x)).map(fpOf));
  let added = 0;
  let alreadyReviewed = 0;
  for (const x of result.contradictions) {
    if (seen.has(key(x.passage_a, x.passage_b))) continue;
    seen.add(key(x.passage_a, x.passage_b));
    const fp = rejected.pairKey(ptext(x.passage_a), ptext(x.passage_b));
    if (decided.has(fp)) { alreadyReviewed++; continue; }
    if (pending.has(fp)) continue;
    pending.add(fp);
    store.insert("contradictions", { caseId: c.id, a: x.passage_a, b: x.passage_b, fp, category: x.category, description: x.description, minor: Boolean(x.minor), disposition: "open", rationale: "", reviewer: null, reviewedAt: null, method: result.mode === "claude" ? "ai" : "heuristic", model: result.model, createdAt: new Date().toISOString(), createdBy: actor(req).name }, { persist: false });
    added++;
  }
  const scope = incremental ? "incremental" : "full";
  store.audit(c.id, actor(req), "contradictions.scanned", c.id, { mode: result.mode, model: result.model, found: result.contradictions.length, added, alreadyReviewed, scope, sourcesChecked: incremental ? changed.length : processed.length, minor: result.minor ?? 0 }, { persist: false });
  store.save();
  res.json({ mode: result.mode, model: result.model, found: result.contradictions.length, added, alreadyReviewed, scope, sourcesChecked: incremental ? changed.length : processed.length, minor: result.minor ?? 0, note: result.note ?? null, cost: spendOut(spend) });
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
  // Statute text for the element: only passages in Nyaya's law library.
  if (req.body.addLaw != null || req.body.removeLaw != null) {
    const current = issueLaw(i).lawIds;
    if (req.body.addLaw != null) {
      const id = String(req.body.addLaw);
      if (!law.lawPassage(id)) throw bad("That law passage is not in Nyaya's law library.");
      patch.lawIds = current.includes(id) ? current : [...current, id];
    } else patch.lawIds = current.filter((id) => id !== String(req.body.removeLaw));
  }
  const before = Object.fromEntries(Object.keys(patch).map((k) => [k, k === "lawIds" ? issueLaw(i).lawIds : i[k]]));
  store.update("issues", i.id, patch);
  store.audit(i.caseId, actor(req), "issue.updated", i.id, { before, after: patch });
  res.json(i);
}));

// ---------------------------------------------------------------------------
// Suppression checklist: stops, arrests, searches, statements and
// identifications the record shows, with the facts to confirm. Offline and
// free; a person's decision on each item is kept on the case.

app.get("/api/cases/:id/suppression", wrap((req, res) => {
  const c = need("cases", req.params.id);
  res.json({ ...suppression.review({ caseRec: c, passages: liveData(c.id).passages }), decisions: suppression.DECISIONS });
}));

app.patch("/api/cases/:id/suppression/:item", wrap((req, res) => {
  const c = need("cases", req.params.id);
  const itemId = req.params.item;
  if (!suppression.itemExists(c.lawState, itemId)) throw bad("No such checklist item.");
  const status = String(req.body?.status ?? "");
  if (!suppression.DECISIONS[status]) throw bad(`status must be one of: ${Object.keys(suppression.DECISIONS).join(", ")}`);
  const note = String(req.body?.note ?? "").trim().slice(0, 2000);
  if (status !== "open" && status !== "checked" && !note) throw bad("Add a short note saying why.");
  const who = actor(req);
  const before = c.suppression?.[itemId] ?? null;
  const next = { ...(c.suppression ?? {}) };
  if (status === "open") delete next[itemId];
  else next[itemId] = { status, note, by: who.name, role: who.role, at: new Date().toISOString(), passageIds: suppression.raisingPassages({ caseRec: c, passages: liveData(c.id).passages }, itemId) };
  store.update("cases", c.id, { suppression: next });
  store.audit(c.id, who, "suppression.reviewed", itemId, { before: before ? { status: before.status, note: before.note } : null, after: { status, note } });
  res.json({ ...suppression.review({ caseRec: store.get("cases", c.id), passages: liveData(c.id).passages }), decisions: suppression.DECISIONS });
}));

// ---------------------------------------------------------------------------
// Possible charges: attorney-only, audited, off unless the office allows it,
// and nothing joins the case until the attorney adopts a charge.

function chargesAllowed(req, c) {
  if (!auth.isLawyer(req.user)) throw Object.assign(new Error("Only an attorney can ask for possible charges."), { status: 403 });
  if (!office.getOffice(c.officeId).possibleCharges) throw Object.assign(new Error("Possible charges is turned off for this office."), { status: 403 });
  if (c.mode !== "prosecution") throw bad("Possible charges is for prosecution matters.");
}

app.get("/api/cases/:id/possible-charges", wrap((req, res) => {
  const c = need("cases", req.params.id);
  res.json(store.all("chargeAnalyses", { caseId: c.id }).slice(-5).reverse());
}));

app.post("/api/cases/:id/possible-charges", wrap(async (req, res) => {
  const c = need("cases", req.params.id);
  chargesAllowed(req, c);
  const { sources, passages } = liveData(c.id);
  const state = office.caseState(c);
  const out = await metered(c.id, "possible_charges", actor(req), () => ai.possibleCharges({ caseRec: c, sources, passages, state }));
  const rec = store.insert("chargeAnalyses", { caseId: c.id, requestedBy: actor(req).name, at: new Date().toISOString(), mode: out.mode, model: out.model, cost: pricing.usageCost(out.model, out.usage), state, charges: out.charges, gaps: out.gaps, citationsRemoved: out.citationsRemoved, reviewed: out.reviewed, lawCurrent: law.libraryStatus(state)?.source?.currentThrough ?? "", adopted: [] });
  store.audit(c.id, actor(req), "charges.requested", rec.id, { state, mode: out.mode, model: out.model, listed: out.charges.map((x) => x.offenseId), citationsRemoved: out.citationsRemoved.length });
  res.json(rec);
}));

app.post("/api/charge-analyses/:id/adopt", wrap((req, res) => {
  const a = need("chargeAnalyses", req.params.id);
  const c = need("cases", a.caseId);
  chargesAllowed(req, c);
  const ch = a.charges.find((x) => x.offenseId === req.body?.offenseId);
  if (!ch) throw bad("That charge is not in this analysis.");
  if (a.adopted.some((x) => x.offenseId === ch.offenseId)) throw bad(`${ch.name} was already added by ${a.adopted.find((x) => x.offenseId === ch.offenseId).by}.`);
  const live = new Set(liveData(c.id).passages.map((p) => p.id));
  const authority = `${ch.cite}${ch.jury ? `; ${ch.jury}` : ""} (law library: ${a.lawCurrent || "unknown"}; checklist ${a.reviewed || "not reviewed"})`;
  const issueIds = ch.elements.map((el, i) => {
    const rel = el.status === "contradicted" || el.status === "disputed" ? "contrary" : el.status === "supported" ? "supporting" : null;
    const links = rel ? el.passageIds.filter((id) => live.has(id)).map((passageId) => ({ passageId, relation: rel })) : [];
    const issue = store.insert("issues", {
      caseId: c.id, kind: "element", label: `${ch.name}: element ${i + 1}`, description: el.text, authority, links,
      lawIds: (law.checklists(a.state)?.offenses.find((o) => o.id === ch.offenseId)?.elements.find((e) => e.id === el.id)?.law ?? []).filter((id) => law.lawPassage(id)),
      missing: el.status === "missing" ? [el.note || "The record does not address this element."] : [],
      questions: el.status === "disputed" ? [`Disputed: ${el.note}`] : [],
      origin: { via: "possible_charges", analysisId: a.id, offenseId: ch.offenseId, elementId: el.id, status: el.status, mode: a.mode, model: a.model },
    });
    return issue.id;
  });
  const adopted = [...a.adopted, { offenseId: ch.offenseId, by: actor(req).name, at: new Date().toISOString(), issueIds }];
  store.update("chargeAnalyses", a.id, { adopted });
  store.audit(c.id, actor(req), "charges.adopted", a.id, { offenseId: ch.offenseId, name: ch.name, cite: ch.cite, issues: issueIds });
  res.json({ analysis: store.get("chargeAnalyses", a.id), issueIds });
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
  if (t.archived) throw bad("This table is archived. Restore it to change it.");
  const before = { title: t.title, columns: t.columns, rows: t.rows };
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
  store.audit(t.caseId, actor(req), "table.updated", t.id, { before, after: { title: t.title, columns: t.columns, rows: t.rows } });
  res.json(t);
}));

// Tables are archived, never deleted: the cells and their review history stay.
app.delete("/api/tables/:id", wrap((req, res) => {
  const t = need("tables", req.params.id);
  if (t.archived) throw bad("This table is already archived.");
  store.update("tables", t.id, { archived: true, archivedBy: actor(req).name, archivedAt: new Date().toISOString() });
  store.audit(t.caseId, actor(req), "table.archived", t.id, { title: t.title, cells: Object.keys(t.cells).length });
  res.json(t);
}));

app.post("/api/tables/:id/unarchive", wrap((req, res) => {
  const t = need("tables", req.params.id);
  if (!t.archived) throw bad("This table is not archived.");
  store.update("tables", t.id, { archived: false, archivedBy: null, archivedAt: null });
  store.audit(t.caseId, actor(req), "table.unarchived", t.id, { title: t.title });
  res.json(t);
}));

// Fill only cells that are empty or stale. Reviewed cells are never
// overwritten silently: if their source changed they are marked stale for a
// human to re-check instead.
app.post("/api/tables/:id/fill", wrap(async (req, res) => {
  const t = need("tables", req.params.id);
  if (t.archived) throw bad("This table is archived. Restore it to change it.");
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
  let mode = ai.aiStatus("tables").mode;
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
  if (t.archived) throw bad("This table is archived. Restore it to change it.");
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
// Work product: documents, revisions, cite check, AI suggestions, Word export.
// A document is the current working copy; every saved state is an immutable
// revision; every action is an audit event. Restoring writes a new revision.

function caseRecord(caseId) {
  return {
    case: store.get("cases", caseId),
    ...caseData(caseId),
    sources: store.all("sources", { caseId }).map((s) => ({ ...s, conversion: conversionFor(s) })),
    assertions: store.all("assertions", { caseId }),
    events: store.all("events", { caseId }),
    issues: store.all("issues", { caseId }),
    contradictions: store.all("contradictions", { caseId }),
    disclosures: store.all("disclosures", { caseId }),
  };
}

const conflict = (msg) => Object.assign(new Error(msg), { status: 409 });
const forbidden = (msg) => Object.assign(new Error(msg), { status: 403 });
const DOC_STATUSES = ["draft", "in_review", "final", "archived"];

function assertEditable(d) {
  if (d.status === "final") throw conflict("This document is final. An attorney must reopen it as a draft before it can change.");
  if (d.status === "archived") throw conflict("This document is archived. Restore it to a draft before editing.");
}

function assertBase(d, base) {
  if (Number(base) !== d.revision) {
    throw conflict(`This document changed while you were working: revision ${d.revision} was saved by ${d.updatedBy}. Your text is still in the editor. Copy anything you need, then reload to see the latest version.`);
  }
}

function addRevision(d, { title = d.title, sections, kind, note = "", who, extra = {} }) {
  const at = new Date().toISOString();
  const number = (d.revision ?? 0) + 1;
  const r = store.insert("revisions", { caseId: d.caseId, documentId: d.id, number, title, sections: structuredClone(sections), kind, note, label: "", by: who.name, byId: who.id, role: who.role, at, ...extra }, { persist: false });
  Object.assign(d, { title, sections: structuredClone(sections), revision: number, updatedBy: who.name, updatedAt: at });
  return r;
}

const revisionSummary = ({ sections, ...r }) => ({ ...r, sectionCount: sections.length });
const words = (sections) => sections.reduce((n, s) => n + (s.body.replace(/\[\[[^\]]+\]\]/g, "").match(/\S+/g)?.length ?? 0), 0);
const docSummary = ({ sections, suggestions = [], ...d }) => ({ ...d, sectionCount: sections.length, words: words(sections), pendingSuggestions: suggestions.filter((s) => s.status === "pending").length });

function changedSections(before, after) {
  const prev = new Map(before.map((s) => [s.id, s]));
  const next = new Map(after.map((s) => [s.id, s]));
  return {
    edited: after.filter((s) => prev.has(s.id) && (prev.get(s.id).body !== s.body || prev.get(s.id).heading !== s.heading)).map((s) => s.heading),
    added: after.filter((s) => !prev.has(s.id)).map((s) => s.heading),
    removed: before.filter((s) => !next.has(s.id)).map((s) => s.heading),
  };
}

// ---------------------------------------------------------------------------
// Office library: templates and precedents shared across the office.
// Templates are structure (sections, guidance, office-approved fixed wording)
// and must be approved by an attorney before anyone drafts from them.
// Precedents are examples of past work: they shape structure and style only;
// nothing in a precedent is ever cited as a fact of this case.

const MODES = ["prosecution", "professional"];
const libMode = (m) => (MODES.includes(m) ? m : null);

function cleanTemplateBody(body, prev) {
  const title = String(body.title ?? prev?.title ?? "").trim().slice(0, drafts.LIMITS.title);
  if (!title) throw bad("A template needs a title.");
  const raw = Array.isArray(body.sections) ? body.sections : prev?.sections;
  if (!raw?.length) throw bad("A template needs at least one section.");
  if (raw.length > drafts.LIMITS.sections) throw bad(`A template can have at most ${drafts.LIMITS.sections} sections.`);
  const sections = raw.map(drafts.normalizeSection).filter((s) => s.heading.trim());
  if (!sections.length) throw bad("Every section needs a heading.");
  for (const s of sections) if (s.fill === "fixed" && !s.text.trim()) throw bad(`"${s.heading}" is set to fixed wording but has no text.`);
  return {
    title,
    category: drafts.CATEGORIES.includes(body.category) ? body.category : prev?.category ?? "Other",
    mode: body.mode !== undefined ? libMode(body.mode) : prev?.mode ?? null,
    description: String(body.description ?? prev?.description ?? "").slice(0, 1000),
    sections,
  };
}

const visibleTo = (mode) => (x) => !x.mode || !mode || x.mode === mode;

app.get("/api/office/templates", wrap((req, res) => {
  const list = mine("office_templates").filter((t) => t.status !== "archived" || req.query.all).filter(visibleTo(req.query.mode));
  res.json({ templates: list.sort((a, b) => a.title.localeCompare(b.title)), builders: drafts.BUILDERS, categories: drafts.CATEGORIES });
}));

app.post("/api/office/templates", wrap((req, res) => {
  const who = actor(req);
  const at = new Date().toISOString();
  const t = store.insert("office_templates", { ...cleanTemplateBody(req.body), status: "draft", version: 1, createdBy: who.name, createdAt: at, updatedBy: who.name, updatedById: who.id ?? null, updatedAt: at, versions: [], approvedBy: null, approvedAt: null, fromPrecedent: req.body.fromPrecedent ?? null, officeId: req.user.officeId }, { persist: false });
  store.audit(officeLog(), who, "template.created", t.id, { title: t.title }, { persist: false });
  store.save();
  res.json(t);
}));

app.put("/api/office/templates/:id", wrap((req, res) => {
  const t = need("office_templates", req.params.id);
  if (t.status === "archived") throw conflict("This template is archived.");
  const who = actor(req);
  // Any change to an approved template sends it back for approval. The
  // version it replaces is kept, so it can be compared and restored.
  const next = cleanTemplateBody(req.body, t);
  const changed = TEMPLATE_FIELDS.filter((k) => JSON.stringify(next[k] ?? null) !== JSON.stringify(t[k] ?? null));
  if (!changed.length) return res.json(t);
  keepTemplateVersion(t);
  Object.assign(t, next, { status: "draft", version: t.version + 1, updatedBy: who.name, updatedById: who.id ?? null, updatedAt: new Date().toISOString(), approvedBy: null, approvedAt: null });
  store.audit(officeLog(), who, "template.edited", t.id, { title: t.title, version: t.version, changed, sectionsBefore: t.versions.at(-1).sections.map((s) => s.heading), sectionsAfter: t.sections.map((s) => s.heading) }, { persist: false });
  store.save();
  res.json(t);
}));

const TEMPLATE_FIELDS = ["title", "category", "mode", "description", "sections"];
function keepTemplateVersion(t) {
  t.versions ??= [];
  t.versions.push({ version: t.version, ...Object.fromEntries(TEMPLATE_FIELDS.map((k) => [k, t[k] ?? null])), status: t.status, updatedBy: t.updatedBy, updatedAt: t.updatedAt, approvedBy: t.approvedBy ?? null, approvedAt: t.approvedAt ?? null });
  if (t.versions.length > 100) t.versions.splice(0, t.versions.length - 100);
}

// Puts an earlier version back as a new version (awaiting approval again).
app.post("/api/office/templates/:id/restore", wrap((req, res) => {
  const t = need("office_templates", req.params.id);
  if (t.status === "archived") throw conflict("This template is archived. Restore it from the archive first.");
  const v = (t.versions ?? []).find((x) => x.version === Number(req.body.version));
  if (!v) throw Object.assign(new Error("That version was not found."), { status: 404 });
  const who = actor(req);
  keepTemplateVersion(t);
  Object.assign(t, Object.fromEntries(TEMPLATE_FIELDS.map((k) => [k, v[k]])), { status: "draft", version: t.version + 1, updatedBy: who.name, updatedById: who.id ?? null, updatedAt: new Date().toISOString(), approvedBy: null, approvedAt: null });
  store.audit(officeLog(), who, "template.restored", t.id, { title: t.title, version: t.version, restoredFrom: v.version, note: String(req.body.note ?? "").slice(0, 500) }, { persist: false });
  store.save();
  res.json(t);
}));

app.post("/api/office/templates/:id/:action(approve|archive|unapprove|unarchive)", wrap((req, res) => {
  const t = need("office_templates", req.params.id);
  const who = actor(req);
  if (!DECIDER.test(who.role)) throw forbidden(`Only an attorney or supervisor can ${req.params.action} office templates. Current role: ${who.role}.`);
  const at = new Date().toISOString();
  if (req.params.action === "approve") {
    if (t.status !== "draft") throw conflict(t.status === "archived" ? "This template is archived." : "This version is already approved.");
    // Four eyes: with the office's approval rule on, the person who wrote this
    // version cannot approve it.
    const office = store.get("offices", req.user?.officeId);
    if (office?.settings?.requireDraftApproval !== false && t.updatedById && t.updatedById === who.id) throw forbidden("You made this version, so another attorney or supervisor must approve it.");
    Object.assign(t, { status: "approved", approvedBy: who.name, approvedAt: at });
  }
  if (req.params.action === "unarchive") { if (t.status !== "archived") throw conflict("This template is not archived."); Object.assign(t, { status: "draft", approvedBy: null, approvedAt: null }); }
  if (req.params.action === "unapprove") Object.assign(t, { status: "draft", approvedBy: null, approvedAt: null });
  if (req.params.action === "archive") Object.assign(t, { status: "archived" });
  store.audit(officeLog(), who, `template.${req.params.action}d`, t.id, { title: t.title, version: t.version }, { persist: false });
  store.save();
  res.json(t);
}));

// Read an uploaded file and propose sections; nothing is saved.
app.post("/api/office/import-sections", upload.single("file"), wrap(async (req, res) => {
  if (!req.file) throw bad("Choose a file.");
  const text = (await extractText(req.file.buffer, req.file.originalname, req.file.mimetype)).join("\n\n");
  const sections = drafts.detectSections(text).map((s) => ({ heading: s.heading, guide: s.text.slice(0, 300), fill: "record", builder: "auto", text: s.text }));
  res.json({ title: req.file.originalname.replace(/\.[a-z0-9]+$/i, ""), sections });
}));

const precedentSummary = ({ text, ...p }) => ({ ...p, words: text.match(/\S+/g)?.length ?? 0, excerpt: text.slice(0, 400) });

app.get("/api/office/precedents", wrap((req, res) => {
  res.json(mine("precedents").filter((p) => p.status !== "archived" || req.query.all).filter(visibleTo(req.query.mode)).map(precedentSummary).sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt)));
}));

app.get("/api/office/audit", wrap((req, res) => {
  // Entries from before offices existed belong to the office that took over that data.
  const legacy = store.get("offices", req.user.officeId)?.legacyAudit;
  // Security events always show; routine sign-ins, sign-outs and failures
  // only with ?auth=1 (for reviewing sign-in activity).
  const ROUTINE = new Set(["auth.signed_in", "auth.signed_out", "auth.password_ok", "auth.failed"]);
  const withAuth = req.query.auth === "1";
  res.json(store.all("audit").filter((e) => e.caseId === officeLog() || (legacy && e.caseId === "office")).filter((e) => withAuth || !ROUTINE.has(e.action)).slice(-300).reverse());
}));

app.get("/api/office/precedents/:id", wrap((req, res) => res.json(need("precedents", req.params.id))));

app.post("/api/office/precedents", upload.array("files", 20), wrap(async (req, res) => {
  if (!req.files?.length) throw bad("Choose at least one file.");
  const who = actor(req);
  const out = [];
  for (const f of req.files) {
    const sha = sha256(f.buffer);
    const dupe = mine("precedents").find((p) => p.sha256 === sha && p.status !== "archived");
    if (dupe) { out.push({ name: f.originalname, status: "duplicate", duplicateOf: dupe.id }); continue; }
    let text;
    try {
      text = (await extractText(f.buffer, f.originalname, f.mimetype)).join("\n\n").trim();
    } catch (e) {
      out.push({ name: f.originalname, status: "failed", error: e.message });
      continue;
    }
    if (!text) { out.push({ name: f.originalname, status: "failed", error: "No text could be read (a scanned PDF needs OCR first)." }); continue; }
    const p = store.insert("precedents", {
      name: f.originalname, category: drafts.CATEGORIES.includes(req.body.category) ? req.body.category : "Other", mode: libMode(req.body.mode),
      description: String(req.body.description ?? "").slice(0, 1000), sha256: sha, size: f.size, text: text.slice(0, 400_000),
      headings: drafts.detectSections(text).map((s) => s.heading).slice(0, 40), status: "active", uploadedBy: who.name, uploadedAt: new Date().toISOString(), officeId: req.user.officeId,
    }, { persist: false });
    store.audit(officeLog(), who, "precedent.added", p.id, { name: p.name, sha256: sha }, { persist: false });
    out.push({ ...precedentSummary(p), status: "added" });
  }
  store.save();
  res.json(out);
}));

app.patch("/api/office/precedents/:id", wrap((req, res) => {
  const p = need("precedents", req.params.id);
  const patch = {};
  if (req.body.category && drafts.CATEGORIES.includes(req.body.category)) patch.category = req.body.category;
  if (req.body.mode !== undefined) patch.mode = libMode(req.body.mode);
  if (req.body.description !== undefined) patch.description = String(req.body.description).slice(0, 1000);
  if (req.body.status === "archived" || req.body.status === "active") patch.status = req.body.status;
  const before = Object.fromEntries(Object.keys(patch).map((k) => [k, p[k] ?? null]));
  if (Object.keys(patch).every((k) => JSON.stringify(patch[k]) === JSON.stringify(before[k]))) return res.json(precedentSummary(p));
  store.update("precedents", p.id, patch, { persist: false });
  store.audit(officeLog(), actor(req), patch.status === "archived" ? "precedent.archived" : patch.status === "active" ? "precedent.unarchived" : "precedent.edited", p.id, { name: p.name, before, after: patch }, { persist: false });
  store.save();
  res.json(precedentSummary(mineGet("precedents", p.id)));
}));

// ---------------------------------------------------------------------------
// Drafting

app.get("/api/cases/:id/document-templates", wrap((req, res) => {
  const c = need("cases", req.params.id);
  const office = mine("office_templates").filter((t) => t.status !== "archived" && visibleTo(c.mode)(t));
  res.json({
    builtIn: drafts.templatesFor(c.mode),
    office: office.map((t) => ({ id: `office:${t.id}`, title: t.title, category: t.category, description: t.description, status: t.status, approvedBy: t.approvedBy, sections: t.sections.map((s) => s.heading), version: t.version })),
    precedents: mine("precedents").filter((p) => p.status !== "archived" && visibleTo(c.mode)(p)).map(precedentSummary),
    tables: store.all("tables", { caseId: c.id }).filter((t) => !t.archived).map((t) => ({ id: t.id, title: t.title, columns: t.columns.length })),
    formats: Object.keys(drafts.FORMATS),
    tones: drafts.TONES,
    lengths: drafts.LENGTHS,
  });
}));

app.get("/api/cases/:id/documents", wrap((req, res) => {
  need("cases", req.params.id);
  res.json(store.all("documents", { caseId: req.params.id }).map(docSummary).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
}));

app.post("/api/cases/:id/refine-instructions", wrap(async (req, res) => {
  const c = need("cases", req.params.id);
  res.json(await ai.refineInstructions({ caseRec: c, instructions: String(req.body.instructions ?? "").slice(0, 4000), docType: String(req.body.docType ?? "").slice(0, 200), tone: drafts.TONES[req.body.tone] ?? "", format: String(req.body.format ?? "").slice(0, 40) }));
}));

// Resolve what the new document is built from.
function draftSpec(c, body) {
  const type = String(body.type ?? "blank");
  if (type.startsWith("office:")) {
    const t = mineGet("office_templates", type.slice(7));
    if (!t || t.status === "archived" || (t.mode && t.mode !== c.mode)) throw bad("That office template is not available for this case.");
    if (t.status !== "approved") throw conflict(`"${t.title}" has not been approved yet. An attorney or supervisor must approve it in the Office library first.`);
    return { spec: drafts.specFor({ officeTemplate: t }), source: { officeTemplate: t.id, templateVersion: t.version } };
  }
  if (type === "custom") {
    if (body.format === "precedent") {
      const p = mineGet("precedents", (body.precedentIds ?? [])[0]);
      if (!p) throw bad("Choose a precedent to follow.");
      const heads = drafts.detectSections(p.text).map((s) => s.heading).filter((h) => h !== "Introduction" || true).slice(0, 30);
      return { spec: { title: "Untitled draft", sections: heads.map((h) => drafts.normalizeSection([h, `Follow the structure of ${p.name}.`, "auto"])) }, source: { format: "precedent", structureFrom: p.id } };
    }
    if (!drafts.FORMATS[body.format]) throw bad("Choose a format.");
    return { spec: drafts.specFor({ type: "custom", format: body.format }), source: { format: body.format } };
  }
  const tpl = drafts.DOC_TEMPLATES[type];
  if (!tpl || (tpl.mode && tpl.mode !== c.mode)) throw bad("Unknown document type for this case.");
  return { spec: drafts.specFor({ type }), source: {} };
}

app.post("/api/cases/:id/documents", wrap(async (req, res) => {
  const c = need("cases", req.params.id);
  const { generate = true } = req.body;
  const type = String(req.body.type ?? "blank");
  const { spec, source } = draftSpec(c, req.body);
  const instructions = String(req.body.instructions ?? "").slice(0, 4000);
  const tone = drafts.TONES[req.body.tone] ? req.body.tone : "";
  const length = drafts.LENGTHS[req.body.length] ? req.body.length : "";
  const jurisdiction = String(req.body.jurisdiction ?? c.jurisdiction ?? "").slice(0, 200);
  const caseTables = store.all("tables", { caseId: c.id }).filter((t) => !t.archived);
  const tableIds = (req.body.tableIds ?? []).filter((id) => caseTables.some((t) => t.id === id));
  const precedents = (req.body.precedentIds ?? []).slice(0, 3).map((id) => mineGet("precedents", id)).filter((p) => p && p.status !== "archived");
  // Review tables were chosen but the structure has no place for them.
  if (tableIds.length && !spec.sections.some((s) => s.builder === "tables")) {
    spec.sections.splice(Math.max(1, spec.sections.length - 1), 0, drafts.normalizeSection(["From the review tables", "Reviewed answers from the selected review tables, by question.", "tables"]));
  }
  const title = String(req.body.title || spec.title).trim().slice(0, drafts.LIMITS.title);
  if (type === "custom" && !instructions.trim() && !req.body.title) throw bad("Describe what you need, or give the document a title.");
  const who = actor(req);
  let sections;
  let mode = "manual";
  let model = null;
  if (generate && type !== "blank") {
    const rec = { ...caseRecord(c.id), tables: tableIds.length ? caseTables.filter((t) => tableIds.includes(t.id)) : caseTables };
    const opts = { instructions, tables: tableIds };
    const base = drafts.buildDraft(spec, rec, opts);
    mode = "heuristic";
    if (ai.aiStatus("drafting").mode === "claude") {
      const ctx = drafts.draftContext(rec, opts);
      const reviewed = [
        ...ctx.reviewed.map((a) => ({ text: a.text, ids: a.support, kind: a.kind })),
        ...ctx.events.map((e) => ({ text: `${[e.date, e.time].filter(Boolean).join(" ")} ${e.title} (${e.state})`, ids: e.supports.map((s) => s.passageId), kind: "event" })),
        ...drafts.tableItems(ctx).map((t) => ({ text: `${t.table} / ${t.column} / ${t.source}: ${t.text}`, ids: t.ids, kind: "table" })),
      ];
      // Fixed and attorney-only sections are not sent for writing.
      const writable = spec.sections.map((s, i) => ({ s, i })).filter(({ s }) => s.fill === "record");
      const skeleton = writable.map(({ s, i }) => ({ heading: s.heading, guide: `${s.guide} Structured starting point:\n${base.sections[i].body}` }));
      const out = skeleton.length
        ? await ai.draftDocument({ caseRec: c, sources: rec.sources, passages: rec.passages, title, skeleton, reviewed, instructions, tone: drafts.TONES[tone] ?? "", format: source.format ?? "", length: drafts.LENGTHS[length] ?? "", jurisdiction, precedents: precedents.map((p) => ({ name: p.name, text: p.text })) })
        : { sections: [], model: null };
      sections = base.sections.map((sec, i) => {
        const k = writable.findIndex((w) => w.i === i);
        return k >= 0 && out.sections[k]?.body ? { ...sec, body: out.sections[k].body } : sec;
      });
      mode = "claude";
      model = out.model;
    } else {
      sections = base.sections;
    }
  } else {
    sections = drafts.buildDraft(spec, { ...caseRecord(c.id), tables: [] }).sections.map((s) => (s.locked ? s : { ...s, body: "" }));
  }
  const at = new Date().toISOString();
  const generatedWith = { mode, model, instructions, tone, length, jurisdiction, tables: tableIds, precedents: precedents.map((p) => ({ id: p.id, name: p.name })), ...source };
  const d = store.insert("documents", { caseId: c.id, type: type.startsWith("office:") ? "office" : type, title, status: "draft", sections: [], revision: 0, createdBy: who.name, createdAt: at, updatedBy: who.name, updatedAt: at, suggestions: [], generatedWith }, { persist: false });
  const from = [precedents.length && `following ${precedents.map((p) => p.name).join(", ")}`, tableIds.length && `with ${tableIds.length} review table(s)`].filter(Boolean).join(", ");
  const r = addRevision(d, { title, sections, kind: mode === "manual" ? "created" : "generated", note: mode === "claude" ? `First draft written by Claude (${model}) from reviewed material${from ? `, ${from}` : ""}` : mode === "heuristic" ? `First draft assembled from reviewed material${from ? `, ${from}` : ""}` : "", who, extra: { mode, model } });
  store.audit(c.id, who, "document.created", d.id, { title, type, mode, model, revision: r.number, ...source, precedents: generatedWith.precedents.map((p) => p.name), tables: tableIds }, { persist: false });
  store.save();
  res.json(docSummary(d));
}));

app.get("/api/documents/:id", wrap((req, res) => {
  const d = need("documents", req.params.id);
  const revisions = store.all("revisions", { documentId: d.id }).sort((a, b) => b.number - a.number);
  res.json({ document: d, revisions: revisions.map(revisionSummary), authorship: drafts.sectionAuthorship(revisions) });
}));

app.get("/api/revisions/:id", wrap((req, res) => {
  res.json(need("revisions", req.params.id));
}));

app.put("/api/documents/:id", wrap((req, res) => {
  const d = need("documents", req.params.id);
  assertEditable(d);
  assertBase(d, req.body.baseRevision);
  const sections = drafts.cleanSections(req.body.sections, d.sections);
  const title = String(req.body.title ?? d.title).trim().slice(0, drafts.LIMITS.title) || d.title;
  if (title === d.title && drafts.sameContent(sections, d.sections)) return res.json({ unchanged: true, document: d });
  const who = actor(req);
  const changes = changedSections(d.sections, sections);
  const note = String(req.body.note ?? "").slice(0, 500);
  const before = { revision: d.revision, title: d.title };
  const r = addRevision(d, { title, sections, kind: "saved", note, who });
  const renamed = before.title !== title ? { renamed: { before: before.title, after: title } } : {};
  store.audit(d.caseId, who, "document.saved", d.id, { revision: r.number, previous: before.revision, note, ...renamed, ...Object.fromEntries(Object.entries(changes).filter(([, v]) => v.length)) }, { persist: false });
  store.save();
  res.json({ document: d, revision: revisionSummary(r) });
}));

app.post("/api/documents/:id/check", wrap((req, res) => {
  const d = need("documents", req.params.id);
  const result = drafts.checkDocument(d, caseRecord(d.caseId));
  store.update("documents", d.id, { lastCheck: { at: result.at, revision: d.revision, ...result.summary } });
  res.json(result);
}));

// AI rewrite of a section, or of a selected passage inside it. A follow-up
// ("refine") refines a pending suggestion: the new suggestion replaces it.
async function makeSuggestion(req, d, { sec, instruction, range, parent }) {
  const c = need("cases", d.caseId);
  const { sources, passages } = caseData(c.id);
  const who = actor(req);
  const original = range ? sec.body.slice(range.start, range.end) : sec.body;
  const out = await ai.rewriteSection({
    caseRec: c, sources, passages, heading: sec.heading, body: sec.body, selected: range ? original : null, instruction,
    history: parent ? [...(parent.history ?? []), parent.instruction] : [], current: parent ? parent.fragment : null,
  });
  const v = drafts.validateRewrite(original, out.text, new Set(passages.map((p) => p.id)));
  if (!v.body.trim()) throw bad("The rewrite came back empty. Try a different instruction.");
  const proposed = range ? sec.body.slice(0, range.start) + v.body + sec.body.slice(range.end) : v.body;
  const s = {
    id: `SG-${crypto.randomBytes(4).toString("hex")}`, sectionId: sec.id, heading: sec.heading, instruction, original: sec.body, proposed,
    range: range ?? null, fragmentOriginal: original, fragment: v.body, notes: out.notes, warnings: v.warnings, baseRevision: d.revision,
    history: parent ? [...(parent.history ?? []), parent.instruction] : [], parent: parent?.id ?? null,
    status: "pending", by: who.name, role: who.role, at: new Date().toISOString(), mode: out.mode, model: out.model,
  };
  if (parent) Object.assign(parent, { status: "superseded", supersededBy: s.id });
  d.suggestions = [...(d.suggestions ?? []), s];
  store.audit(d.caseId, who, parent ? "document.suggestion_refined" : "document.suggestion_requested", d.id, { suggestion: s.id, section: sec.heading, instruction, selection: !!range, refines: parent?.id, model: out.model, warnings: v.warnings.length }, { persist: false });
  store.save();
  return s;
}

app.post("/api/documents/:id/suggestions", wrap(async (req, res) => {
  const d = need("documents", req.params.id);
  assertEditable(d);
  const sec = d.sections.find((s) => s.id === req.body.sectionId);
  if (!sec) throw bad("Section not found.");
  if (sec.locked) throw bad(`"${sec.heading}" is office-approved wording and cannot be rewritten.`);
  const instruction = String(req.body.instruction || "").trim().slice(0, 2000);
  if (!instruction) throw bad("Say how the text should be rewritten.");
  if (!sec.body.trim()) throw bad("This section is empty; write something first.");
  let range = null;
  if (req.body.selection) {
    const { start, end, text } = req.body.selection;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > sec.body.length || sec.body.slice(start, end) !== text) {
      throw conflict("The selected text no longer matches the saved section. Save your changes, then select the text again.");
    }
    if (!text.trim()) throw bad("Select some text to rewrite.");
    range = { start, end };
  }
  res.json(await makeSuggestion(req, d, { sec, instruction, range }));
}));

app.post("/api/documents/:id/suggestions/:sid/refine", wrap(async (req, res) => {
  const d = need("documents", req.params.id);
  assertEditable(d);
  const parent = (d.suggestions ?? []).find((x) => x.id === req.params.sid);
  if (!parent) throw Object.assign(new Error("Suggestion not found."), { status: 404 });
  if (parent.status !== "pending") throw conflict(`This suggestion was already ${parent.status}.`);
  const sec = d.sections.find((x) => x.id === parent.sectionId);
  if (!sec || sec.body !== parent.original) throw conflict("The section has changed since this suggestion was made. Reject it and ask for a new one.");
  const instruction = String(req.body.instruction || "").trim().slice(0, 2000);
  if (!instruction) throw bad("Say what to change.");
  res.json(await makeSuggestion(req, d, { sec, instruction, range: parent.range, parent }));
}));

app.post("/api/documents/:id/suggestions/:sid/:decision", wrap((req, res) => {
  const d = need("documents", req.params.id);
  const s = (d.suggestions ?? []).find((x) => x.id === req.params.sid);
  if (!s) throw Object.assign(new Error("Suggestion not found."), { status: 404 });
  if (s.status !== "pending") throw conflict(`This suggestion was already ${s.status}.`);
  const who = actor(req);
  const at = new Date().toISOString();
  if (req.params.decision === "reject") {
    Object.assign(s, { status: "rejected", decidedBy: who.name, decidedAt: at, note: String(req.body.note ?? "").slice(0, 500) });
    store.audit(d.caseId, who, "document.suggestion_rejected", d.id, { suggestion: s.id, section: s.heading, note: s.note }, { persist: false });
    store.save();
    return res.json({ document: d, suggestion: s });
  }
  if (req.params.decision !== "accept") throw bad("decision must be accept or reject");
  assertEditable(d);
  const sec = d.sections.find((x) => x.id === s.sectionId);
  if (!sec) throw conflict("That section has been removed since the suggestion was made.");
  if (sec.body !== s.original) throw conflict("The section has changed since this suggestion was made. Reject it and ask for a new one.");
  const sections = d.sections.map((x) => (x.id === sec.id ? { ...x, body: s.proposed } : x));
  const steps = [...(s.history ?? []), s.instruction].join(" → ");
  const r = addRevision(d, { sections, kind: "ai_accepted", note: `Accepted AI rewrite of ${s.range ? "a passage in " : ""}"${s.heading}": ${steps}`, who, extra: { suggestion: s.id, suggestedBy: s.by, model: s.model } });
  Object.assign(s, { status: "accepted", decidedBy: who.name, decidedAt: at, revision: r.number });
  store.audit(d.caseId, who, "document.suggestion_accepted", d.id, { suggestion: s.id, section: s.heading, revision: r.number, model: s.model, requestedBy: s.by }, { persist: false });
  store.save();
  res.json({ document: d, suggestion: s, revision: revisionSummary(r) });
}));

// ---------------------------------------------------------------------------
// Incoming documents: a document from outside the case team (a defense motion,
// an opposing brief, a demand letter) checked claim by claim against the
// record. The result is a worklist for a person, never a finding.

const incomingSummary = ({ text, claims, ...x }) => ({ ...x, words: text.match(/\S+/g)?.length ?? 0, counts: claims.reduce((m, c) => ({ ...m, [c.status]: (m[c.status] || 0) + 1 }), {}), reviewed: claims.filter((c) => c.review).length, total: claims.length });
const flowText = (t) => t.replace(/\r/g, "").replace(/-\n(?=[a-z])/g, "").replace(/([^\n])\n(?!\n)/g, "$1 ");

async function checkIncoming(c, name, text) {
  const rec = caseRecord(c.id);
  const out = await ai.reviewIncoming({ caseRec: c, sources: rec.sources, passages: rec.passages, name, text: flowText(text), sentences: drafts.splitSentences, legalRe: drafts.LEGAL_RE });
  return { mode: out.mode, model: out.model, claims: out.claims.slice(0, 400).map((cl, i) => ({ id: `CL-${i + 1}`, ...cl, review: null })) };
}

app.get("/api/cases/:id/incoming", wrap((req, res) => {
  need("cases", req.params.id);
  res.json(store.all("incoming", { caseId: req.params.id }).filter((x) => x.status !== "archived" || req.query.all).map(incomingSummary).sort((a, b) => b.at.localeCompare(a.at)));
}));

app.post("/api/cases/:id/incoming", upload.single("file"), wrap(async (req, res) => {
  const c = need("cases", req.params.id);
  let name;
  let text;
  let buffer;
  if (req.file) {
    name = req.file.originalname;
    buffer = req.file.buffer;
    text = (await extractText(buffer, name, req.file.mimetype)).join("\n\n");
  } else {
    name = String(req.body.name || "Pasted document").slice(0, 200);
    text = String(req.body.text ?? "");
    buffer = Buffer.from(text);
  }
  if (!text.trim()) throw bad("No text could be read from this document (a scanned PDF needs OCR first).");
  if (text.length > 400_000) throw bad("This document is too long to check in one go (over 400,000 characters).");
  const who = actor(req);
  const kind = ["motion", "brief", "letter", "report", "other"].includes(req.body.kind) ? req.body.kind : "other";
  const result = await checkIncoming(c, name, text);
  const x = store.insert("incoming", { caseId: c.id, name, kind, from: String(req.body.from ?? "").slice(0, 200), sha256: sha256(buffer), size: buffer.length, text, status: "active", uploadedBy: who.name, at: new Date().toISOString(), checkedAt: new Date().toISOString(), ...result }, { persist: false });
  store.audit(c.id, who, "incoming.checked", x.id, { name, mode: result.mode, model: result.model, claims: result.claims.length }, { persist: false });
  store.save();
  res.json(x);
}));

app.get("/api/incoming/:id", wrap((req, res) => res.json(need("incoming", req.params.id))));

app.post("/api/incoming/:id/recheck", wrap(async (req, res) => {
  const x = need("incoming", req.params.id);
  const c = need("cases", x.caseId);
  const reviewed = x.claims.filter((cl) => cl.review);
  const result = await checkIncoming(c, x.name, x.text);
  // Keep people's reviews on claims whose text did not change.
  for (const cl of result.claims) {
    const was = reviewed.find((r) => r.text === cl.text);
    cl.review = was?.review ?? null;
    cl.reviewHistory = was?.reviewHistory ?? [];
  }
  // Reviews on claims the new check no longer finds are kept on the record.
  const dropped = reviewed.filter((r) => !result.claims.some((cl) => cl.text === r.text));
  if (dropped.length) (x.droppedReviews ??= []).push(...dropped.map((r) => ({ text: r.text, review: r.review, droppedAt: new Date().toISOString() })));
  Object.assign(x, result, { checkedAt: new Date().toISOString() });
  store.audit(c.id, actor(req), "incoming.rechecked", x.id, { name: x.name, mode: result.mode, claims: result.claims.length, keptReviews: result.claims.filter((cl) => cl.review).length, droppedReviews: dropped.map((r) => ({ claim: r.text.slice(0, 200), status: r.review.status, by: r.review.by })) }, { persist: false });
  store.save();
  res.json(x);
}));

app.patch("/api/incoming/:id/claims/:cid", wrap((req, res) => {
  const x = need("incoming", req.params.id);
  const cl = x.claims.find((k) => k.id === req.params.cid);
  if (!cl) throw Object.assign(new Error("Claim not found."), { status: 404 });
  const who = actor(req);
  const before = cl.review ? { ...cl.review } : null;
  if (before) (cl.reviewHistory ??= []).push(before);
  if (req.body.clear) cl.review = null;
  else {
    const status = ai.CLAIM_STATUSES.includes(req.body.status) ? req.body.status : cl.status;
    const { passages } = caseData(x.caseId);
    const ids = Array.isArray(req.body.passageIds) ? req.body.passageIds.filter((id) => passages.some((p) => p.id === id)) : cl.review?.passageIds ?? cl.passageIds;
    cl.review = { status, passageIds: ids, note: String(req.body.note ?? "").slice(0, 2000), by: who.name, role: who.role, at: new Date().toISOString(), was: cl.status };
  }
  store.audit(x.caseId, who, "incoming.claim_reviewed", x.id, { claim: cl.id, claimText: cl.text.slice(0, 300), status: cl.review?.status ?? "cleared", was: cl.status, before: before && { status: before.status, by: before.by, note: before.note, passageIds: before.passageIds }, after: cl.review && { status: cl.review.status, note: cl.review.note, passageIds: cl.review.passageIds } }, { persist: false });
  store.save();
  res.json(x);
}));

app.patch("/api/incoming/:id", wrap((req, res) => {
  const x = need("incoming", req.params.id);
  const to = req.body.status === "archived" || req.body.status === "active" ? req.body.status : null;
  if (!to) throw bad("Nothing to change.");
  if (x.status === to) return res.json(incomingSummary(x));
  x.status = to;
  store.audit(x.caseId, actor(req), to === "archived" ? "incoming.archived" : "incoming.unarchived", x.id, { name: x.name }, { persist: false });
  store.save();
  res.json(incomingSummary(x));
}));

// A response outline: claims the record contradicts or does not contain,
// quoted, with the record passages. Argument and authority left to the attorney.
app.post("/api/incoming/:id/response", wrap((req, res) => {
  const x = need("incoming", req.params.id);
  const c = need("cases", x.caseId);
  const who = actor(req);
  const pro = c.mode === "prosecution";
  const docName = titleCase(x.name.replace(/\.[a-z0-9]+$/i, ""));
  const what = { motion: "the motion", brief: "the brief", letter: "the letter", report: "the report" }[x.kind] ?? "the document";
  const What = what[0].toUpperCase() + what.slice(1);
  const claims = x.claims.map((cl) => ({ ...cl, status: cl.review?.status ?? cl.status, passageIds: cl.review?.passageIds ?? cl.passageIds }));
  const said = (t) => `${What} asserts: “${t.replace(/\[\[[^\]]*\]\]/g, "").trim()}”`;
  const noteFor = (cl) => (cl.review?.note ? ` [ATTORNEY TO COMPLETE: reviewer's note — ${cl.review.note.replace(/[[\]]/g, "")}]` : "");
  const group = (st) => claims.filter((cl) => cl.kind === "fact" && cl.status === st);
  const sections = [];
  const add = (heading, body) => { if (body) sections.push({ id: drafts.sectionId(), heading, body }); };

  add("Introduction", `[ATTORNEY TO COMPLETE: the relief ${what} seeks and ${pro ? "the People's" : "our"} position in response.]`);
  // Facts from the reviewed record most relevant to what the document argues.
  const rec = caseRecord(c.id);
  const facts = drafts.buildSection(drafts.normalizeSection(["Statement of facts", "", "relevant_facts"]), drafts.draftContext(rec, { instructions: x.text.slice(0, 6000) }));
  add("Statement of Facts", facts);
  add("Assertions Contrary to the Record", group("contradicted").map((cl) => `${said(cl.text)} The record does not support that assertion. ${drafts.cite(cl.passageIds)}${noteFor(cl)}`).join("\n\n"));
  add("Assertions the Record Supports Only in Part", group("partly_supported").map((cl) => `${said(cl.text)} The record supports this only in part. ${drafts.cite(cl.passageIds)} [ATTORNEY TO COMPLETE: identify what is and is not supported.]${noteFor(cl)}`).join("\n\n"));
  add("Assertions Not Addressed by the Record", group("not_in_record").map((cl) => `${said(cl.text)} [OPEN QUESTION: nothing in the record addresses this assertion. Is it disputed, and is there material to obtain?]${noteFor(cl)}`).join("\n\n"));
  const law = claims.filter((cl) => cl.kind === "law");
  add("Authority Relied On", law.length ? `${What} relies on the following authority, which must be verified and answered:\n${law.map((cl) => `• “${cl.text.replace(/\[\[[^\]]*\]\]/g, "").trim()}” [AUTHORITY NEEDED: verify, then distinguish or respond]`).join("\n")}` : "");
  add("Argument", "[ATTORNEY TO COMPLETE: argument.] [AUTHORITY NEEDED: authority supporting the response]");
  add("Conclusion", `[ATTORNEY TO COMPLETE: conclusion and relief requested.]`);
  add("Signature", `Dated: [ATTORNEY TO COMPLETE: date]\n\nRespectfully submitted,\n\n[ATTORNEY TO COMPLETE: name, title and bar number${pro ? " of the assigned prosecutor" : ""}]`);

  const at = new Date().toISOString();
  const title = `${pro ? "People's " : ""}Response to ${docName}`.slice(0, drafts.LIMITS.title);
  const reviewed = x.claims.filter((cl) => cl.review).length;
  const d = store.insert("documents", { caseId: c.id, type: "response", title, status: "draft", sections: [], revision: 0, createdBy: who.name, createdAt: at, updatedBy: who.name, updatedAt: at, suggestions: [], generatedWith: { mode: "heuristic", model: null, incoming: x.id } }, { persist: false });
  addRevision(d, { title, sections, kind: "generated", note: `Response outline from the record check of ${x.name} (${reviewed} of ${x.claims.length} claims reviewed by a person)`, who, extra: { mode: "heuristic", incoming: x.id } });
  store.audit(c.id, who, "document.created", d.id, { title, type: "response", incoming: x.id, revision: 1 }, { persist: false });
  store.save();
  res.json(docSummary(d));
}));

const SMALL_WORDS = new Set(["a", "an", "and", "as", "at", "but", "by", "for", "in", "of", "on", "or", "the", "to", "v.", "vs."]);
function titleCase(s) {
  return s.split(/\s+/).map((w, i) => (i && SMALL_WORDS.has(w.toLowerCase()) ? w.toLowerCase() : /[A-Z]/.test(w.slice(1)) ? w : w[0].toUpperCase() + w.slice(1))).join(" ");
}

app.post("/api/documents/:id/restore", wrap((req, res) => {
  const d = need("documents", req.params.id);
  assertEditable(d);
  assertBase(d, req.body.baseRevision);
  const from = need("revisions", req.body.revisionId);
  if (from.documentId !== d.id) throw bad("That revision belongs to another document.");
  if (from.title === d.title && drafts.sameContent(from.sections, d.sections)) throw bad(`The current text already matches revision ${from.number}.`);
  const who = actor(req);
  const note = String(req.body.note ?? "").slice(0, 500);
  const r = addRevision(d, { title: from.title, sections: from.sections, kind: "restored", note: `Restored revision ${from.number}${note ? `: ${note}` : ""}`, who, extra: { restoredFrom: from.number } });
  store.audit(d.caseId, who, "document.restored", d.id, { from: from.number, revision: r.number, note }, { persist: false });
  store.save();
  res.json({ document: d, revision: revisionSummary(r) });
}));

app.patch("/api/documents/:id/status", wrap((req, res) => {
  const d = need("documents", req.params.id);
  const { status } = req.body;
  const note = String(req.body.note ?? "").trim().slice(0, 500);
  if (!DOC_STATUSES.includes(status)) throw bad(`status must be one of ${DOC_STATUSES.join(", ")}`);
  if (status === d.status) return res.json(d);
  const who = actor(req);
  if (status === "final" && !DECIDER.test(who.role)) throw forbidden(`Only an attorney can mark a document final. Current role: ${who.role}.`);
  if (status === "final") {
    // A final document must not carry unfinished placeholders or citations
    // that fail against the record. Warnings are left to the attorney.
    const { summary } = drafts.checkDocument(d, caseRecord(d.caseId));
    if (summary.placeholders || summary.bad) {
      throw conflict(`This document can't be final yet: ${[summary.placeholders && `${summary.placeholders} placeholder(s) such as [ATTORNEY TO COMPLETE] still need completing`, summary.bad && `${summary.bad} citation problem(s) need fixing`].filter(Boolean).join(" and ")}. See the cite check.`);
    }
    // Office rule: a second attorney or supervisor approves the exact revision.
    if (store.get("offices", req.user.officeId)?.settings?.requireDraftApproval && !(d.approval && d.approval.revision === d.revision)) {
      throw conflict(d.approval ? `Revision ${d.revision} has changed since ${d.approval.by} approved revision ${d.approval.revision}. Send it for review again.` : "Your office requires approval before a document is final. Send it for review; a supervisor or another attorney approves it.");
    }
  }
  if (d.status === "final" && status !== "archived") {
    if (!DECIDER.test(who.role)) throw forbidden(`Only an attorney can reopen a final document. Current role: ${who.role}.`);
    if (!note) throw bad("Give a reason for reopening a final document.");
  }
  const before = d.status;
  const patch = { status, ...(status === "final" ? { finalizedBy: who.name, finalizedAt: new Date().toISOString(), finalRevision: d.revision } : {}) };
  if (status === "in_review") Object.assign(patch, { reviewRequest: { by: who.name, byId: who.id, at: new Date().toISOString(), revision: d.revision, note }, changesRequested: null });
  if (status === "draft") Object.assign(patch, { reviewRequest: null, approval: null });
  store.update("documents", d.id, patch);
  store.audit(d.caseId, who, "document.status", d.id, { before, after: status, revision: d.revision, note });
  res.json(d);
}));

// Review of a draft sent for review. The reviewer must be an attorney or
// supervisor who neither sent it for review nor wrote its current revision.
app.post("/api/documents/:id/review", wrap((req, res) => {
  const d = need("documents", req.params.id);
  const who = actor(req);
  const { decision } = req.body ?? {};
  const note = String(req.body?.note ?? "").trim().slice(0, 2000);
  if (!["approve", "changes"].includes(decision)) throw bad("decision must be approve or changes");
  if (d.status !== "in_review") throw conflict("Only a document sent for review can be reviewed.");
  if (!DECIDER.test(who.role) && !auth.SUPERVISOR.test(who.role)) throw forbidden(`Only an attorney or supervisor can review a draft. Current role: ${who.role}.`);
  const author = store.all("revisions", { documentId: d.id }).find((r) => r.number === d.revision);
  if (d.reviewRequest?.byId === who.id || author?.byId === who.id || (!author?.byId && author?.by === who.name)) throw forbidden("A draft is reviewed by someone other than the person who sent it or wrote this revision.");
  if (decision === "changes" && !note) throw bad("Say what needs changing.");
  const at = new Date().toISOString();
  const patch = decision === "approve"
    ? { approval: { by: who.name, byId: who.id, role: who.role, at, revision: d.revision, note } }
    : { status: "draft", approval: null, reviewRequest: null, changesRequested: { by: who.name, role: who.role, at, revision: d.revision, note } };
  store.update("documents", d.id, patch);
  store.audit(d.caseId, who, decision === "approve" ? "document.approved" : "document.changes_requested", d.id, { revision: d.revision, note });
  res.json(d);
}));

app.patch("/api/revisions/:id", wrap((req, res) => {
  const r = need("revisions", req.params.id);
  const label = String(req.body.label ?? "").trim().slice(0, 80);
  const before = r.label;
  store.update("revisions", r.id, { label });
  store.audit(r.caseId, actor(req), "revision.labeled", r.documentId, { revision: r.number, before, after: label });
  res.json(revisionSummary(r));
}));

app.get("/api/documents/:id/export.docx", wrap(async (req, res) => {
  const d = need("documents", req.params.id);
  const n = req.query.revision ? Number(req.query.revision) : d.revision;
  const revision = store.all("revisions", { documentId: d.id }).find((r) => r.number === n);
  if (!revision) throw Object.assign(new Error(`Revision ${n} not found.`), { status: 404 });
  const rec = caseRecord(d.caseId);
  const check = drafts.checkDocument({ sections: revision.sections }, rec);
  const who = actor(req);
  const officeTpl = d.generatedWith?.officeTemplate ? mineGet("office_templates", d.generatedWith.officeTemplate) : null;
  const buf = await renderDocx({ doc: d, revision, rec, check, exportedBy: who, layout: layoutFor(d, officeTpl), office: store.get("offices", rec.case.officeId) ?? null });
  // A preview shows the file inside Nyaya; only a download is an export.
  if (req.query.preview !== "1") store.audit(d.caseId, who, "export.docx", d.id, { revision: n, status: d.status, ...check.summary });
  const safe = `${rec.case.caseNumber || rec.case.id}-${revision.title}`.replace(/[^\w.-]+/g, "-").replace(/-+/g, "-").slice(0, 100);
  res.set("Content-Security-Policy", SANDBOX).type("application/vnd.openxmlformats-officedocument.wordprocessingml.document").attachment(`${safe}-rev${n}.docx`).send(buf);
}));

app.get("/api/cases/:id/passages/search", wrap((req, res) => {
  const c = need("cases", req.params.id);
  const { sources, passages } = caseData(c.id);
  const sById = Object.fromEntries(sources.map((s) => [s.id, s]));
  const q = String(req.query.q ?? "").trim();
  const hits = q ? search(passages, q, 15).map((h) => h.passage) : [];
  res.json(hits.map((p) => ({ id: p.id, source: sById[p.sourceId]?.name ?? p.sourceId, page: p.page, para: p.para, speaker: p.speaker ?? null, text: p.text.length > 400 ? `${p.text.slice(0, 397)}…` : p.text })));
}));

// ---------------------------------------------------------------------------
// Exports

app.get("/api/cases/:id/export/report", wrap((req, res) => {
  const c = need("cases", req.params.id);
  const bundle = { case: c, ...caseData(c.id), assertions: live("assertions", c.id), events: live("events", c.id), issues: store.all("issues", { caseId: c.id }).map(issueLaw), contradictions: live("contradictions", c.id), disclosures: store.all("disclosures", { caseId: c.id }) };
  store.audit(c.id, actor(req), "export.report", c.id, {});
  // The report is a standalone page built from case text: styles only, no scripts.
  res.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; sandbox allow-modals allow-popups allow-popups-to-escape-sandbox").type("html").send(renderReport(bundle));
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
  res.set("Content-Security-Policy", SANDBOX).type("text/csv").attachment(`${c.caseNumber || c.id}-${req.params.kind}.csv`).send(toCsv(rows));
}));

// Demo reset. Administrators only, with an explicit confirmation. The
// current data is copied to a timestamped backup first, and the reset is
// recorded in admin-log.jsonl, which the reset does not touch.
app.post("/api/admin/reseed", wrap(async (req, res) => {
  requireAdmin(req);
  if (!store.get("offices", req.user.officeId)?.demo) throw Object.assign(new Error("Resetting data is only available in the demo office."), { status: 403 });
  if (store.all("offices").some((o) => !o.demo)) throw Object.assign(new Error("A real office exists, so demo data can no longer be reset (it would erase that office too)."), { status: 403 });
  if (req.body?.confirm !== "RESET") throw bad('Send {"confirm":"RESET"} to reset the demo data.');
  // The current data is copied first (still encrypted with the office key).
  const backup = `nyaya.backup-${new Date().toISOString().replace(/[:.]/g, "-")}.db`;
  store.backup(path.join(store.DATA_DIR, backup));
  fs.appendFileSync(path.join(store.DATA_DIR, "admin-log.jsonl"), JSON.stringify({ at: new Date().toISOString(), action: "demo.reset", by: req.user.name, role: req.user.role, backup }) + "\n");
  await seed();
  res.json({ ok: true, backup });
}));

// ---------------------------------------------------------------------------
const dist = path.resolve(here, "..", "web", "dist");
if (fs.existsSync(dist)) {
  // The installable-app files are checked on every load so an update to
  // the service worker or manifest reaches installed copies at once.
  const APP_FILES = /[\\/](?:sw\.js|manifest\.webmanifest|offline\.html)$/;
  app.use(express.static(dist, { setHeaders: (res, file) => { if (APP_FILES.test(file)) res.set("Cache-Control", "no-cache"); } }));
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

// HTTPS when a certificate is configured (TLS 1.2+, approved suites); an
// optional plain-HTTP port only redirects to HTTPS.
const tlsOpts = compliance.tlsOptions();
const server = tlsOpts ? https.createServer(tlsOpts, app) : http.createServer(app);
server.headersTimeout = 60e3;
server.requestTimeout = 30 * 60e3; // long uploads and transcriptions
server.listen(PORT, () => {
  const s = ai.aiStatus();
  console.log(`Nyaya API on ${tlsOpts ? "https" : "http"}://localhost:${PORT}  (AI: ${s.mode}${s.model ? ` / ${s.model}` : ""}${s.mode === "claude" && process.env.NYAYA_CLAUDE_FEATURES ? `, only for: ${process.env.NYAYA_CLAUDE_FEATURES}` : ""})${compliance.PROFILE ? `  [profile: ${compliance.PROFILE}]` : ""}`);
  // Build the search index for the offices' home states and federal law now,
  // so the first legal question does not wait for it.
  setImmediate(() => {
    try {
      const homes = store.all("offices").map((o) => office.getOffice(o.id).homeState);
      const codes = [...new Set([...homes, "US"])].filter((c) => law.library(c));
      law.searchLaw(codes, "warm up", 1);
      for (const c of codes) console.log(`Law library: ${law.jurisdictionName(c)}, ${law.libraryStatus(c).sections} sections (${law.libraryStatus(c).source?.currentThrough ?? ""})`);
    } catch (err) {
      console.error("law library:", err.message);
    }
  });
});
if (tlsOpts && process.env.NYAYA_HTTP_REDIRECT_PORT) {
  http.createServer((req, res) => {
    const host = String(req.headers.host ?? "localhost").replace(/:\d+$/, "");
    res.writeHead(308, { Location: `https://${host}${PORT === 443 ? "" : `:${PORT}`}${req.url}` });
    res.end();
  }).listen(Number(process.env.NYAYA_HTTP_REDIRECT_PORT));
}
