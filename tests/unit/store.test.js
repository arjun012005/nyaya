// store.js reads NYAYA_DATA_DIR when it is first imported, so the env var is
// set before a dynamic import. node --test runs each file in its own process.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { tempDir, rmDir } from "../helpers/server.js";

const dir = tempDir("nyaya-unit-store-");
process.env.NYAYA_DATA_DIR = dir;
const store = await import("../../server/store.js");
after(() => { store.close(); rmDir(dir); });

// What is on disk, read through a separate connection: the stored row for a
// record (its data is encrypted, so only the id is compared), or null.
function onDisk(collection, id) {
  const db = new DatabaseSync(path.join(dir, "nyaya.db"), { readOnly: true });
  try {
    return db.prepare("SELECT id, data FROM records WHERE collection = ? AND id = ?").get(collection, id) ?? null;
  } finally {
    db.close();
  }
}

test("DATA_DIR honours NYAYA_DATA_DIR (never data/db.json)", () => {
  assert.equal(store.DATA_DIR, path.resolve(dir));
  assert.equal(store.FILES_DIR, path.join(path.resolve(dir), "files"));
});

test("load creates files dir and empty collections", () => {
  const db = store.load();
  assert.ok(fs.existsSync(store.FILES_DIR));
  for (const c of ["cases", "sources", "passages", "assertions", "events", "issues", "contradictions", "disclosures", "audit", "qa", "tables"]) assert.deepEqual(db[c], [], c);
  assert.ok(store.isEmpty());
});

test("newId uses the collection prefix and 8 hex chars", () => {
  assert.match(store.newId("cases"), /^CASE-[0-9a-f]{8}$/);
  assert.match(store.newId("passages"), /^P-[0-9a-f]{8}$/);
  assert.match(store.newId("tables"), /^RT-[0-9a-f]{8}$/);
  assert.notEqual(store.newId("cases"), store.newId("cases"));
});

test("insert / get / all(filter) / update / remove", () => {
  store.load();
  const a = store.insert("cases", { title: "A", mode: "prosecution" });
  const b = store.insert("cases", { id: "CASE-fixed", title: "B", mode: "professional" });
  assert.equal(b.id, "CASE-fixed");
  assert.equal(store.get("cases", a.id).title, "A");
  assert.equal(store.get("cases", "nope"), null);
  assert.deepEqual(store.all("cases", { mode: "professional" }).map((c) => c.id), ["CASE-fixed"]);
  assert.equal(store.all("cases").length, 2);
  assert.equal(store.update("cases", a.id, { title: "A2" }).title, "A2");
  assert.equal(store.update("cases", "missing", { title: "x" }), null);
  assert.equal(store.remove("cases", (c) => c.id === a.id), 1);
  assert.equal(store.get("cases", a.id), null);
  assert.ok(!store.isEmpty());
});

test("insert does not mutate the caller's object", () => {
  store.load();
  const rec = { title: "C" };
  const out = store.insert("cases", rec);
  assert.equal(rec.id, undefined);
  assert.ok(out.id);
});

test("writes persist to the database, encrypted, and survive a reload", () => {
  store.load();
  const c = store.insert("cases", { title: "Persisted plaintext marker" });
  const row = onDisk("cases", c.id);
  assert.ok(row, "row written");
  assert.ok(!Buffer.from(row.data).toString("latin1").includes("Persisted plaintext marker"), "record is not stored as plain text");
  store.load();
  assert.equal(store.get("cases", c.id).title, "Persisted plaintext marker");
});

test("persist:false defers the write until save()", () => {
  store.load();
  const c = store.insert("cases", { title: "Deferred" }, { persist: false });
  assert.equal(onDisk("cases", c.id), null);
  store.save();
  assert.ok(onDisk("cases", c.id));
});

test("an older plain db.json is imported once, back-filling missing collections", () => {
  store.close();
  for (const f of ["nyaya.db", "nyaya.db-wal", "nyaya.db-shm"]) fs.rmSync(path.join(dir, f), { force: true });
  fs.writeFileSync(path.join(dir, "db.json"), JSON.stringify({ cases: [{ id: "CASE-old" }] }));
  const db = store.load();
  assert.deepEqual(db.tables, []);
  assert.deepEqual(db.audit, []);
  assert.equal(store.get("cases", "CASE-old").id, "CASE-old");
  assert.ok(!fs.existsSync(path.join(dir, "db.json")), "plaintext file moved aside");
  assert.ok(fs.existsSync(path.join(dir, "db.json.migrated")));
  assert.ok(onDisk("cases", "CASE-old"));
});

test("audit records actor, role, action, target and timestamp", () => {
  store.load();
  const e = store.audit("CASE-x", { name: "S. Liu", role: "DA Investigator" }, "thing.done", "T-1", { k: 1 });
  assert.match(e.id, /^AU-/);
  assert.equal(e.actor, "S. Liu");
  assert.equal(e.role, "DA Investigator");
  assert.equal(e.action, "thing.done");
  assert.equal(e.target, "T-1");
  assert.deepEqual(e.detail, { k: 1 });
  assert.ok(!Number.isNaN(Date.parse(e.at)));
  const sys = store.audit("CASE-x", null, "x", "y");
  assert.equal(sys.actor, "system");
  assert.equal(sys.role, "system");
});

// A demo reset starts over completely: the seed recreates the demo offices
// and accounts, and everyone has to sign in again.
test("reset empties every collection, accounts and sessions included, and the files dir", () => {
  store.load();
  store.insert("cases", { title: "gone" });
  const u = store.insert("users", { username: "gone", name: "Gone", role: "Paralegal" });
  store.insert("sessions", { tokenHash: "x", userId: u.id });
  fs.writeFileSync(path.join(store.FILES_DIR, "f.txt"), "x");
  store.reset();
  assert.ok(store.isEmpty());
  assert.equal(store.all("cases").length, 0);
  assert.equal(store.get("users", u.id), null);
  assert.equal(store.all("sessions").length, 0);
  assert.deepEqual(fs.readdirSync(store.FILES_DIR), []);
  assert.equal(onDisk("users", u.id), null);
});