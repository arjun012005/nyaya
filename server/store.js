// Minimal JSON-file store. Every write is persisted immediately so the audit
// trail survives restarts. This is a pilot prototype store, not a production
// database: no tenant isolation, no encryption at rest.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = process.env.NYAYA_DATA_DIR ? path.resolve(process.env.NYAYA_DATA_DIR) : path.resolve(here, "..", "data");
export const FILES_DIR = path.join(DATA_DIR, "files");
const DB_PATH = path.join(DATA_DIR, "db.json");

const COLLECTIONS = [
  "cases",
  "sources",
  "passages",
  "assertions",
  "events",
  "issues",
  "contradictions",
  "disclosures",
  "audit",
  "qa",
  "tables",
  "threads",
  "messages",
  "ledger",
  "users",
  "sessions",
];

let db = null;

function empty() {
  return Object.fromEntries(COLLECTIONS.map((c) => [c, []]));
}

export function load() {
  fs.mkdirSync(FILES_DIR, { recursive: true });
  if (fs.existsSync(DB_PATH)) {
    db = JSON.parse(fs.readFileSync(DB_PATH, "utf8"));
    for (const c of COLLECTIONS) db[c] ??= [];
  } else {
    db = empty();
  }
  return db;
}

// Accounts and sign-in sessions survive a demo reset; everything else goes.
const KEEP_ON_RESET = ["users", "sessions"];
export function reset() {
  const kept = Object.fromEntries(KEEP_ON_RESET.map((c) => [c, db?.[c] ?? []]));
  db = { ...empty(), ...kept };
  if (fs.existsSync(FILES_DIR)) fs.rmSync(FILES_DIR, { recursive: true, force: true });
  fs.mkdirSync(FILES_DIR, { recursive: true });
  save();
}

export function save() {
  const tmp = DB_PATH + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(db, null, 1));
  fs.renameSync(tmp, DB_PATH);
}

export function isEmpty() {
  return db.cases.length === 0;
}

const PREFIX = {
  cases: "CASE",
  sources: "SRC",
  passages: "P",
  assertions: "AS",
  events: "EV",
  issues: "ISS",
  contradictions: "CX",
  disclosures: "DQ",
  audit: "AU",
  qa: "QA",
  tables: "RT",
  threads: "TH",
  messages: "MSG",
  ledger: "LG",
  users: "USR",
  sessions: "SES",
};

export function newId(collection) {
  return `${PREFIX[collection]}-${crypto.randomBytes(4).toString("hex")}`;
}

export function all(collection, filter = {}) {
  return db[collection].filter((r) =>
    Object.entries(filter).every(([k, v]) => r[k] === v),
  );
}

export function get(collection, id) {
  return db[collection].find((r) => r.id === id) ?? null;
}

export function insert(collection, record, { persist = true } = {}) {
  const rec = { ...record, id: record.id ?? newId(collection) };
  db[collection].push(rec);
  if (persist) save();
  return rec;
}

export function update(collection, id, patch) {
  const rec = get(collection, id);
  if (!rec) return null;
  Object.assign(rec, patch);
  save();
  return rec;
}

export function remove(collection, predicate) {
  const before = db[collection].length;
  db[collection] = db[collection].filter((r) => !predicate(r));
  save();
  return before - db[collection].length;
}

// Append-only audit log. Never mutated or deleted through the API.
export function audit(caseId, actor, action, target, detail = {}, { persist = true } = {}) {
  return insert(
    "audit",
    {
      caseId,
      at: new Date().toISOString(),
      actor: actor?.name ?? "system",
      role: actor?.role ?? "system",
      action,
      target,
      detail,
    },
    { persist },
  );
}
