// Record store on SQLite (node:sqlite, built into Node 22), with every record
// and every evidence file encrypted at rest (AES-256-GCM).
//
// Records are held in memory for reads and written through to SQLite inside a
// transaction. Code elsewhere may change a record object and then call
// update() or save(); save() writes every record whose content changed.
//
// The encryption key comes from NYAYA_DATA_KEY (32 bytes, hex or base64). If
// it is not set, a key file is created next to the data, which protects
// copies of the database but not a copy of the whole data folder: set
// NYAYA_DATA_KEY (from a secrets manager) for real use.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";

const here = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = process.env.NYAYA_DATA_DIR ? path.resolve(process.env.NYAYA_DATA_DIR) : path.resolve(here, "..", "data");
export const FILES_DIR = path.join(DATA_DIR, "files");
const DB_FILE = path.join(DATA_DIR, "nyaya.db");
const LEGACY_JSON = path.join(DATA_DIR, "db.json");
const KEY_FILE = path.join(DATA_DIR, "nyaya.key");
// The newest audit fingerprint is also kept outside the database, so removing
// the last entries of the log (which leaves the chain itself intact) is detected.
const HEAD_PATH = path.join(DATA_DIR, "audit-head.json");

const COLLECTIONS = [
  "offices", "users", "sessions",
  "cases", "sources", "passages", "assertions", "events", "issues", "contradictions", "disclosures",
  "audit", "qa", "tables", "documents", "revisions", "office_templates", "precedents", "incoming",
  "threads", "messages", "ledger",
  "chargeAnalyses", "lawCache",
];

const PREFIX = {
  offices: "OFF", users: "USR", sessions: "SES",
  cases: "CASE", sources: "SRC", passages: "P", assertions: "AS", events: "EV", issues: "ISS", contradictions: "CX", disclosures: "DQ",
  audit: "AU", qa: "QA", tables: "RT", documents: "DOC", revisions: "REV", office_templates: "TPL", precedents: "PRE", incoming: "IN",
  threads: "TH", messages: "MSG", ledger: "LG",
};

let db = null; // { collection: [records] } in memory
let sql = null;
let key = null;
let keySource = null;
let meta = {};
const written = new Map(); // `${collection}\u0000${id}` -> JSON last written

// ---------------------------------------------------------------------------
// Encryption

export function parseKey(raw, name = "NYAYA_DATA_KEY") {
  const s = String(raw ?? "").trim();
  const k = /^[0-9a-f]{64}$/i.test(s) ? Buffer.from(s, "hex") : Buffer.from(s, "base64");
  if (k.length !== 32) throw new Error(`${name} must be 32 bytes, as 64 hex characters or base64.`);
  return k;
}

// Runs a key command (e.g. a cloud key manager's CLI) and returns its output.
// The command line is split on spaces; arguments cannot contain spaces.
function runKeyCommand(cmd, name) {
  const [exe, ...args] = String(cmd).trim().split(/\s+/);
  try {
    return execFileSync(exe, args, { encoding: "utf8", timeout: 30000, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, shell: process.platform === "win32" && !/\.(exe|com)$/i.test(exe) });
  } catch (err) {
    throw new Error(`${name} failed: ${String(err.stderr || err.message).trim().slice(0, 300)}`);
  }
}

// Where the key comes from, in order of preference:
//   NYAYA_DATA_KEY_COMMAND  a command that prints the key: a key manager (AWS
//                           KMS, Azure Key Vault, Google Cloud KMS, HashiCorp
//                           Vault) or an HSM client. The key is never on disk.
//   NYAYA_DATA_KEY_FILE     a file outside the data folder (e.g. a mounted secret).
//   NYAYA_DATA_KEY          the environment.
//   data/nyaya.key          created automatically: for trying Nyaya only.
export function keyLocation() {
  if (process.env.NYAYA_DATA_KEY_COMMAND) return { source: "key command", external: true };
  if (process.env.NYAYA_DATA_KEY_FILE) {
    const f = path.resolve(process.env.NYAYA_DATA_KEY_FILE);
    const inside = f.startsWith(DATA_DIR + path.sep);
    return { source: "key file outside the data folder", external: !inside, problem: inside ? "NYAYA_DATA_KEY_FILE is inside the data folder." : null };
  }
  if (process.env.NYAYA_DATA_KEY?.trim()) return { source: "environment", external: true };
  return { source: "key file in the data folder", external: false };
}

function loadKey() {
  if (process.env.NYAYA_DATA_KEY_COMMAND) {
    keySource = "key command";
    return parseKey(runKeyCommand(process.env.NYAYA_DATA_KEY_COMMAND, "NYAYA_DATA_KEY_COMMAND"), "The output of NYAYA_DATA_KEY_COMMAND");
  }
  if (process.env.NYAYA_DATA_KEY_FILE) {
    keySource = "key file outside the data folder";
    return parseKey(fs.readFileSync(path.resolve(process.env.NYAYA_DATA_KEY_FILE), "utf8"), "NYAYA_DATA_KEY_FILE");
  }
  const raw = process.env.NYAYA_DATA_KEY?.trim();
  if (raw) {
    keySource = "environment";
    return parseKey(raw);
  }
  if (!fs.existsSync(KEY_FILE)) fs.writeFileSync(KEY_FILE, crypto.randomBytes(32).toString("hex"), { mode: 0o600 });
  keySource = "key file";
  return Buffer.from(fs.readFileSync(KEY_FILE, "utf8").trim(), "hex");
}

// A new key, from NYAYA_NEW_DATA_KEY_COMMAND, NYAYA_NEW_DATA_KEY_FILE or
// NYAYA_NEW_DATA_KEY (for rotation).
export function loadNewKey() {
  if (process.env.NYAYA_NEW_DATA_KEY_COMMAND) return parseKey(runKeyCommand(process.env.NYAYA_NEW_DATA_KEY_COMMAND, "NYAYA_NEW_DATA_KEY_COMMAND"), "The new key");
  if (process.env.NYAYA_NEW_DATA_KEY_FILE) return parseKey(fs.readFileSync(path.resolve(process.env.NYAYA_NEW_DATA_KEY_FILE), "utf8"), "NYAYA_NEW_DATA_KEY_FILE");
  if (process.env.NYAYA_NEW_DATA_KEY) return parseKey(process.env.NYAYA_NEW_DATA_KEY, "NYAYA_NEW_DATA_KEY");
  return null;
}

const MAGIC = Buffer.from("NYENC1");

export function encrypt(buf) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([MAGIC, iv, c.getAuthTag(), body]);
}

export function decrypt(buf) {
  if (!buf.subarray(0, MAGIC.length).equals(MAGIC)) return buf; // written before encryption
  const iv = buf.subarray(6, 18);
  const tag = buf.subarray(18, 34);
  const d = crypto.createDecipheriv("aes-256-gcm", key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(buf.subarray(34)), d.final()]);
}

const seal = (obj) => encrypt(Buffer.from(JSON.stringify(obj), "utf8"));
const open = (blob) => JSON.parse(decrypt(Buffer.from(blob)).toString("utf8"));

// Evidence and precedent files, encrypted.
export function writeFile(name, buffer) {
  const p = path.join(FILES_DIR, name);
  if (!fs.existsSync(p)) fs.writeFileSync(p, encrypt(buffer));
}

export function readFile(name) {
  return decrypt(fs.readFileSync(path.join(FILES_DIR, name)));
}

export function fileExists(name) {
  return fs.existsSync(path.join(FILES_DIR, name));
}

export function removeFile(name) {
  const p = path.join(FILES_DIR, name);
  if (fs.existsSync(p)) fs.rmSync(p);
}

function encryptLegacyFiles() {
  for (const f of fs.readdirSync(FILES_DIR)) {
    const p = path.join(FILES_DIR, f);
    const b = fs.readFileSync(p);
    if (!b.subarray(0, MAGIC.length).equals(MAGIC)) fs.writeFileSync(p, encrypt(b));
  }
}

export function encryptionStatus() {
  return { records: "AES-256-GCM", files: "AES-256-GCM", key: keySource, database: "SQLite", fips: crypto.getFips() === 1 };
}

// ---------------------------------------------------------------------------
// Load / save

function empty() {
  return Object.fromEntries(COLLECTIONS.map((c) => [c, []]));
}

function openDb() {
  if (sql?.isOpen) sql.close();
  sql = new DatabaseSync(DB_FILE);
  sql.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS records (
      n INTEGER PRIMARY KEY AUTOINCREMENT,
      collection TEXT NOT NULL,
      id TEXT NOT NULL,
      case_id TEXT,
      data BLOB NOT NULL,
      UNIQUE (collection, id)
    );
    CREATE INDEX IF NOT EXISTS records_case ON records (collection, case_id);
    CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, data BLOB NOT NULL);
  `);
}

const keyOf = (collection, id) => `${collection}\u0000${id}`;

export function load() {
  fs.mkdirSync(FILES_DIR, { recursive: true });
  key = loadKey();
  const fresh = !fs.existsSync(DB_FILE);
  openDb();
  db = empty();
  written.clear();
  meta = {};
  // Check the key before reading anything.
  const check = sql.prepare("SELECT data FROM meta WHERE k = 'keycheck'").get();
  if (check) {
    try { open(check.data); } catch { throw new Error("The data encryption key does not match this database (NYAYA_DATA_KEY or data/nyaya.key)."); }
  } else {
    sql.prepare("INSERT INTO meta (k, data) VALUES ('keycheck', ?)").run(seal({ ok: true }));
  }
  const m = sql.prepare("SELECT data FROM meta WHERE k = 'meta'").get();
  if (m) meta = open(m.data);
  for (const row of sql.prepare("SELECT collection, id, data FROM records ORDER BY n").iterate()) {
    if (!db[row.collection]) db[row.collection] = [];
    const rec = open(row.data);
    db[row.collection].push(rec);
    written.set(keyOf(row.collection, row.id), JSON.stringify(rec));
  }
  // The log's order is its sequence numbers (sealDemoLog can renumber rows
  // after they were first written). Entries from before the chain keep their
  // stored order.
  if (db.audit?.length && db.audit.every((e) => e.seq)) db.audit.sort((a, b) => a.seq - b.seq);
  if (fresh && fs.existsSync(LEGACY_JSON)) migrateJson();
  encryptLegacyFiles();
  sealUnchained();
  return db;
}

// One-time import of the old data/db.json. The plaintext file is renamed, not
// deleted, so nothing is lost if the import is wrong; delete it once checked.
function migrateJson() {
  const old = JSON.parse(fs.readFileSync(LEGACY_JSON, "utf8"));
  for (const c of COLLECTIONS) db[c] = Array.isArray(old[c]) ? old[c] : [];
  if (old.auditChainSealedAt) meta.auditChainSealedAt = old.auditChainSealedAt;
  save();
  fs.renameSync(LEGACY_JSON, `${LEGACY_JSON}.migrated`);
  console.log("Imported data/db.json into the encrypted database. The old plaintext file is data/db.json.migrated: delete it once you have checked the data.");
}

export function reset() {
  if (pending) { clearTimeout(pending); pending = null; }
  if (sql?.isOpen) sql.close();
  for (const f of [DB_FILE, `${DB_FILE}-wal`, `${DB_FILE}-shm`, HEAD_PATH]) if (fs.existsSync(f)) fs.rmSync(f);
  if (fs.existsSync(FILES_DIR)) fs.rmSync(FILES_DIR, { recursive: true, force: true });
  fs.mkdirSync(FILES_DIR, { recursive: true });
  openDb();
  sql.prepare("INSERT INTO meta (k, data) VALUES ('keycheck', ?)").run(seal({ ok: true }));
  db = empty();
  written.clear();
  meta = {};
  freshLog = true;
  save();
}

// Copy of the database file, e.g. before a reseed.
export function backup(to) {
  sql.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  fs.copyFileSync(DB_FILE, to);
}

// A complete backup in a new folder: the database, every evidence file and
// the audit head, all still encrypted, plus a manifest of SHA-256 hashes.
// Returns the manifest.
export function fullBackup(dir) {
  flush();
  sql.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  fs.mkdirSync(path.join(dir, "files"), { recursive: true });
  const hash = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
  const manifest = { format: "nyaya-backup-1", at: new Date().toISOString(), files: {} };
  fs.copyFileSync(DB_FILE, path.join(dir, "nyaya.db"));
  manifest.files["nyaya.db"] = hash(path.join(dir, "nyaya.db"));
  if (fs.existsSync(HEAD_PATH)) { fs.copyFileSync(HEAD_PATH, path.join(dir, "audit-head.json")); manifest.files["audit-head.json"] = hash(HEAD_PATH); }
  for (const f of fs.readdirSync(FILES_DIR)) {
    fs.copyFileSync(path.join(FILES_DIR, f), path.join(dir, "files", f));
    manifest.files[`files/${f}`] = hash(path.join(dir, "files", f));
  }
  manifest.records = sql.prepare("SELECT COUNT(*) AS n FROM records").get().n;
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest, null, 1));
  return manifest;
}

// A restore test without touching live data: checks every file against the
// manifest and decrypts every record and every evidence file in the backup
// with the current key.
export function verifyBackup(dir) {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
  for (const [name, want] of Object.entries(manifest.files)) {
    const got = crypto.createHash("sha256").update(fs.readFileSync(path.join(dir, name))).digest("hex");
    if (got !== want) throw new Error(`${name} does not match the backup manifest.`);
  }
  const copy = new DatabaseSync(path.join(dir, "nyaya.db"), { readOnly: true });
  try {
    const check = copy.prepare("SELECT data FROM meta WHERE k = 'keycheck'").get();
    if (check) open(check.data);
    let n = 0;
    for (const row of copy.prepare("SELECT data FROM records").iterate()) { open(row.data); n += 1; }
    if (n !== manifest.records) throw new Error(`The backup has ${n} records; the manifest says ${manifest.records}.`);
    for (const name of Object.keys(manifest.files).filter((f) => f.startsWith("files/"))) decrypt(fs.readFileSync(path.join(dir, name)));
    return { ok: true, records: n, files: Object.keys(manifest.files).filter((f) => f.startsWith("files/")).length };
  } finally {
    copy.close();
  }
}

// Key rotation: re-encrypts every record, the key check and every evidence
// file with a new key, in place. Run with the server stopped, after a backup.
export function rekey(newKey) {
  load();
  const old = key;
  const rows = sql.prepare("SELECT n, data FROM records").all();
  const metaRows = sql.prepare("SELECT k, data FROM meta").all();
  const files = fs.readdirSync(FILES_DIR);
  const plainFiles = files.map((f) => [f, decrypt(fs.readFileSync(path.join(FILES_DIR, f)))]);
  const plainRows = rows.map((r) => [r.n, decrypt(Buffer.from(r.data))]);
  const plainMeta = metaRows.map((r) => [r.k, decrypt(Buffer.from(r.data))]);
  key = newKey;
  try {
    sql.exec("BEGIN");
    const upd = sql.prepare("UPDATE records SET data = ? WHERE n = ?");
    for (const [n, plain] of plainRows) upd.run(encrypt(plain), n);
    const updMeta = sql.prepare("UPDATE meta SET data = ? WHERE k = ?");
    for (const [k, plain] of plainMeta) updMeta.run(encrypt(plain), k);
    sql.exec("COMMIT");
  } catch (err) {
    sql.exec("ROLLBACK");
    key = old;
    throw err;
  }
  for (const [f, plain] of plainFiles) fs.writeFileSync(path.join(FILES_DIR, f), encrypt(plain));
  return { records: plainRows.length, files: plainFiles.length };
}

let pending = null;
const UPSERT = "INSERT INTO records (collection, id, case_id, data) VALUES (?, ?, ?, ?) ON CONFLICT (collection, id) DO UPDATE SET data = excluded.data, case_id = excluded.case_id";

// Write every record that changed since it was last written, and remove rows
// for records that are gone, in one transaction.
export function save() {
  if (pending) { clearTimeout(pending); pending = null; }
  const upsert = sql.prepare(UPSERT);
  const del = sql.prepare("DELETE FROM records WHERE collection = ? AND id = ?");
  const live = new Set();
  sql.exec("BEGIN");
  try {
    for (const c of COLLECTIONS) {
      for (const rec of db[c]) {
        const k = keyOf(c, rec.id);
        live.add(k);
        const json = JSON.stringify(rec);
        if (written.get(k) === json) continue;
        upsert.run(c, rec.id, rec.caseId ?? null, seal(rec));
        written.set(k, json);
      }
    }
    for (const k of [...written.keys()]) {
      if (live.has(k)) continue;
      const [c, id] = k.split("\u0000");
      del.run(c, id);
      written.delete(k);
    }
    sql.prepare("INSERT INTO meta (k, data) VALUES ('meta', ?) ON CONFLICT (k) DO UPDATE SET data = excluded.data").run(seal(meta));
    sql.exec("COMMIT");
  } catch (e) {
    sql.exec("ROLLBACK");
    throw e;
  }
  const last = db.audit.at(-1);
  if (last?.hash) fs.writeFileSync(HEAD_PATH, JSON.stringify({ count: db.audit.length, hash: last.hash, at: last.at }));
}

// Write one record now; anything else changed in passing is picked up by a
// full save shortly after.
function saveOne(collection, rec) {
  const k = keyOf(collection, rec.id);
  const json = JSON.stringify(rec);
  if (written.get(k) !== json) {
    sql.prepare(UPSERT).run(collection, rec.id, rec.caseId ?? null, seal(rec));
    written.set(k, json);
  }
  pending ??= setTimeout(() => { pending = null; save(); }, 250);
}

// Write anything outstanding (on shutdown).
export function flush() {
  if (sql && db) save();
}

// Write anything outstanding and close the database file (tests, and so
// Windows can delete or replace the file afterwards).
export function close() {
  if (sql?.isOpen) {
    if (db) save();
    sql.close();
  }
  if (pending) { clearTimeout(pending); pending = null; }
}

export function isEmpty() {
  // A new installation: no cases and no offices (setup creates an office first).
  return db.cases.length === 0 && db.offices.length === 0;
}

export function getMeta(k) { return meta[k]; }
export function setMeta(k, v) { meta[k] = v; save(); }

// ---------------------------------------------------------------------------
// Records

export function newId(collection) {
  return `${PREFIX[collection]}-${crypto.randomBytes(4).toString("hex")}`;
}

export function all(collection, filter = {}) {
  return db[collection].filter((r) => Object.entries(filter).every(([k, v]) => r[k] === v));
}

export function get(collection, id) {
  return db[collection].find((r) => r.id === id) ?? null;
}

export function insert(collection, record, { persist = true } = {}) {
  const rec = { ...record, id: record.id ?? newId(collection) };
  db[collection].push(rec);
  if (persist) { if (collection === "audit") save(); else saveOne(collection, rec); }
  return rec;
}

// The audit log is append-only (AU-9) and outlives case disposal (AU-11):
// no code path may change or delete an entry.
const appendOnly = (collection) => { if (collection === "audit") throw new Error("The audit log is append-only."); };

export function update(collection, id, patch) {
  appendOnly(collection);
  const rec = get(collection, id);
  if (!rec) return null;
  Object.assign(rec, patch);
  saveOne(collection, rec);
  return rec;
}

export function remove(collection, predicate) {
  appendOnly(collection);
  const before = db[collection].length;
  db[collection] = db[collection].filter((r) => !predicate(r));
  save();
  return before - db[collection].length;
}

// ---------------------------------------------------------------------------
// Append-only, hash-chained audit log. Never changed or deleted through the
// API. Each entry's fingerprint covers its content and the previous entry's
// fingerprint, so changing, inserting or removing any entry breaks the chain
// from that point on. verifyAudit() recomputes it.
const GENESIS = "0".repeat(64);

function entryHash(e, prevHash) {
  const body = { seq: e.seq, id: e.id, caseId: e.caseId, at: e.at, actor: e.actor, role: e.role, action: e.action, target: e.target, detail: e.detail ?? {} };
  return crypto.createHash("sha256").update(prevHash + JSON.stringify(body)).digest("hex");
}

function chain(e) {
  const i = db.audit.indexOf(e);
  const prev = i > 0 ? db.audit[i - 1] : null;
  e.seq = prev ? prev.seq + 1 : 1;
  e.prevHash = prev?.hash ?? GENESIS;
  e.hash = entryHash(e, e.prevHash);
}

// Demo setup only: right after reset(), the seeded cases write back-dated
// history (and adjust its timestamps). Once that is done the whole freshly
// built log is put in time order and fingerprinted once. Refused for a log
// that did not start from reset() in this process.
let freshLog = false;
export function sealDemoLog() {
  if (!freshLog) throw new Error("sealDemoLog is only for a log built right after reset().");
  db.audit.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  for (const e of db.audit) {
    delete e.hash;
    e.detail = JSON.parse(JSON.stringify(e.detail ?? {}));
  }
  for (const e of db.audit) chain(e);
  freshLog = false;
  save();
}

// Entries written before the chain existed are sealed once, in order.
function sealUnchained() {
  const firstOpen = db.audit.findIndex((e) => !e.hash);
  if (firstOpen === -1) return;
  if (db.audit.slice(firstOpen).some((e) => e.hash)) return; // never re-seal inside an existing chain
  for (const e of db.audit.slice(firstOpen)) {
    e.detail = JSON.parse(JSON.stringify(e.detail ?? {}));
    chain(e);
  }
  meta.auditChainSealedAt ??= new Date().toISOString();
  save();
}

export function audit(caseId, actor, action, target, detail = {}, { persist = true } = {}) {
  const e = {
    id: newId("audit"),
    caseId,
    at: new Date().toISOString(),
    actor: actor?.name ?? "system",
    role: actor?.role ?? "system",
    action,
    target,
    // A copy, so later changes to the objects passed in cannot alter it.
    detail: JSON.parse(JSON.stringify(detail ?? {})),
  };
  db.audit.push(e);
  chain(e);
  if (persist) save();
  for (const fn of auditListeners) {
    try { fn(e); } catch (err) { console.error("audit listener failed:", err.message); }
  }
  return e;
}

// Called with every new audit entry (forwarding to a SIEM, security alerts).
const auditListeners = [];
export function onAudit(fn) { auditListeners.push(fn); }

export function verifyAudit() {
  let prevHash = GENESIS;
  const n = db.audit.length;
  for (let i = 0; i < n; i++) {
    const e = db.audit[i];
    const where = { index: i + 1, id: e.id, at: e.at, action: e.action, caseId: e.caseId };
    if (!e.hash) return { ok: false, entries: n, problem: "An entry has no fingerprint, so it was added outside Nyaya.", at: where };
    if (e.seq !== i + 1) return { ok: false, entries: n, problem: "Entries are missing or out of order.", at: where };
    if (e.prevHash !== prevHash) return { ok: false, entries: n, problem: "This entry does not follow the one before it: an entry was removed or inserted here.", at: where };
    if (entryHash(e, prevHash) !== e.hash) return { ok: false, entries: n, problem: "This entry was changed after it was recorded.", at: where };
    prevHash = e.hash;
  }
  let head = null;
  try { head = JSON.parse(fs.readFileSync(HEAD_PATH, "utf8")); } catch { /* no head yet */ }
  if (head && (head.count > n || (head.count === n && head.hash !== prevHash))) {
    return { ok: false, entries: n, problem: `The log ends early: ${head.count} entries were recorded, ${n} remain.`, at: null };
  }
  return { ok: true, entries: n, head: prevHash, sealedAt: meta.auditChainSealedAt ?? null };
}

// Does the log still contain a checkpoint taken earlier (entry count and the
// fingerprint of the newest entry at that time)?
export function matchCheckpoint({ entries, head }) {
  const e = db.audit[Number(entries) - 1];
  if (!e) return { ok: false, problem: `The checkpoint covers ${entries} entries but the log now has ${db.audit.length}.` };
  if (e.hash !== head) return { ok: false, problem: `Entry ${entries} no longer has the fingerprint recorded in the checkpoint: the log was rewritten up to that point.` };
  return { ok: true };
}
