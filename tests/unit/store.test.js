// store.js reads NYAYA_DATA_DIR when it is first imported, so the env var is
// set before a dynamic import. node --test runs each file in its own process.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tempDir, rmDir } from "../helpers/server.js";

const dir = tempDir("nyaya-unit-store-");
process.env.NYAYA_DATA_DIR = dir;
const store = await import("../../server/store.js");
after(() => rmDir(dir));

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

test("writes persist to db.json and survive a reload", () => {
  store.load();
  const c = store.insert("cases", { title: "Persisted" });
  const onDisk = JSON.parse(fs.readFileSync(path.join(dir, "db.json"), "utf8"));
  assert.ok(onDisk.cases.some((x) => x.id === c.id));
  store.load();
  assert.equal(store.get("cases", c.id).title, "Persisted");
});

test("persist:false defers the write until save()", () => {
  store.load();
  const c = store.insert("cases", { title: "Deferred" }, { persist: false });
  let onDisk = JSON.parse(fs.readFileSync(path.join(dir, "db.json"), "utf8"));
  assert.ok(!onDisk.cases.some((x) => x.id === c.id));
  store.save();
  onDisk = JSON.parse(fs.readFileSync(path.join(dir, "db.json"), "utf8"));
  assert.ok(onDisk.cases.some((x) => x.id === c.id));
  assert.ok(!fs.existsSync(path.join(dir, "db.json.tmp")), "atomic write leaves no tmp file");
});

test("load back-fills collections missing from an older db.json", () => {
  fs.writeFileSync(path.join(dir, "db.json"), JSON.stringify({ cases: [{ id: "CASE-old" }] }));
  const db = store.load();
  assert.deepEqual(db.tables, []);
  assert.deepEqual(db.audit, []);
  assert.equal(store.get("cases", "CASE-old").id, "CASE-old");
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

test("reset empties case collections and the files dir, but keeps accounts", () => {
  store.load();
  store.insert("cases", { title: "gone" });
  const u = store.insert("users", { username: "keep", name: "Keep Me", role: "Paralegal" });
  store.insert("sessions", { tokenHash: "x", userId: u.id });
  fs.writeFileSync(path.join(store.FILES_DIR, "f.txt"), "x");
  store.reset();
  assert.ok(store.isEmpty());
  assert.equal(store.all("cases").length, 0);
  assert.ok(store.get("users", u.id), "users survive a demo reset");
  assert.equal(store.all("sessions").length, 1, "sessions survive a demo reset");
  assert.deepEqual(fs.readdirSync(store.FILES_DIR), []);
});
