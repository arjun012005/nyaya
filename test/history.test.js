// Change history, restore, table archiving and the tamper-evident audit log.
// Runs the real server, offline, on a temporary data folder.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";

const PORT = 8900 + Math.floor(Math.random() * 100);
const BASE = `http://localhost:${PORT}`;
import { DDA, PARA, as } from "./helpers.js";
let server;
let dataDir;

async function call(method, url, body, who = DDA) {
  const res = await fetch(BASE + url, {
    method,
    headers: { "Content-Type": "application/json", ...(await as(BASE, who)) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json() };
}

function start() {
  server = spawn(process.execPath, ["server/index.js"], { env: { ...process.env, PORT: String(PORT), NYAYA_DATA_DIR: dataDir, NYAYA_OFFLINE: "1" }, stdio: ["ignore", "pipe", "pipe"] });
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("server did not start")), 30000);
    server.stdout.on("data", (b) => { if (String(b).includes("Nyaya API on")) { clearTimeout(t); resolve(); } });
    server.on("exit", (code) => code && reject(new Error(`server exited ${code}`)));
  });
}

function stop() {
  return new Promise((resolve) => { server.once("exit", resolve); server.kill(); });
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "nyaya-hist-"));
  await start();
});

after(async () => {
  // Wait for the server to exit so Windows releases the database file.
  if (server && server.exitCode == null) await new Promise((r) => { server.once("exit", r); server.kill(); });
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test("history and restore across case items", async () => {
  const c = (await call("GET", "/api/cases")).data.find((x) => x.mode === "prosecution");
  const rec = (await call("GET", `/api/cases/${c.id}`)).data;

  // Timeline event: change, read history, restore.
  const ev = rec.events[0];
  await call("PATCH", `/api/events/${ev.id}`, { title: "Wrong title", state: "rejected" }, PARA);
  let h = (await call("GET", `/api/items/${ev.id}/history`)).data;
  const change = h.entries.find((e) => e.action === "event.updated");
  assert.equal(change.actor, PARA.name);
  assert.deepEqual(change.restore, { title: ev.title, state: ev.state });
  assert.equal(h.current.title, "Wrong title");
  const r = await call("POST", `/api/audit/${change.id}/restore`, { note: "Edited by mistake" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.title, ev.title);
  assert.equal(r.data.state, ev.state);
  h = (await call("GET", `/api/items/${ev.id}/history`)).data;
  assert.equal(h.entries[0].action, "event.restored");
  assert.equal(h.entries[0].detail.note, "Edited by mistake");
  assert.equal(h.entries[0].detail.restoredFrom, change.id);
  assert.equal((await call("POST", `/api/audit/${change.id}/restore`, {})).status, 400, "already has these values");
  // A restore can itself be undone.
  assert.ok(h.entries[0].restore);

  // Disclosure: only an attorney may restore a decision.
  const dq = rec.disclosures[0];
  await call("PATCH", `/api/disclosures/${dq.id}`, { status: "do_not_disclose", rationale: "Not material" });
  const dEntry = (await call("GET", `/api/items/${dq.id}/history`)).data.entries.find((e) => e.action === "disclosure.decided");
  assert.equal((await call("POST", `/api/audit/${dEntry.id}/restore`, {}, PARA)).status, 403);
  const dr = await call("POST", `/api/audit/${dEntry.id}/restore`, {});
  assert.equal(dr.data.status, dq.status);

  // Assertion edit restored, with the step in the assertion's own history.
  const a = rec.assertions[0];
  await call("PATCH", `/api/assertions/${a.id}`, { action: "edit", text: "Changed text" });
  const aEntry = (await call("GET", `/api/items/${a.id}/history`)).data.entries.find((e) => e.action === "assertion.edited");
  const ar = await call("POST", `/api/audit/${aEntry.id}/restore`, {});
  assert.equal(ar.data.text, a.text);
  assert.equal(ar.data.history.at(-1).action, "restored");

  // Creation entries cannot be restored; unknown kinds have no history.
  const created = (await call("GET", `/api/items/${c.id}/history`)).data.entries.find((e) => e.action === "case.created");
  assert.equal(created.restore, null);
  assert.equal((await call("GET", "/api/items/SRC-x/history")).status, 400);
});

test("review tables are archived, not deleted, and can be restored", async () => {
  const c = (await call("GET", "/api/cases")).data.find((x) => x.mode === "prosecution");
  const t = (await call("POST", `/api/cases/${c.id}/tables`, { template: "blank", title: "Scratch", columns: [{ label: "Who", question: "Who is named?" }] })).data;
  await call("PATCH", `/api/tables/${t.id}`, { removeColumn: t.columns[0].id });
  const colEntry = (await call("GET", `/api/items/${t.id}/history`)).data.entries.find((e) => e.action === "table.updated");
  assert.equal((await call("POST", `/api/audit/${colEntry.id}/restore`, {})).data.columns.length, 1, "removed column restored");

  assert.equal((await call("DELETE", `/api/tables/${t.id}`)).status, 200);
  let rec = (await call("GET", `/api/cases/${c.id}`)).data;
  assert.ok(!rec.tables.some((x) => x.id === t.id));
  assert.ok(rec.archivedTables.some((x) => x.id === t.id));
  assert.ok(!(await call("GET", `/api/cases/${c.id}/document-templates`)).data.tables.some((x) => x.id === t.id), "archived table not offered for drafting");
  assert.equal((await call("POST", `/api/tables/${t.id}/fill`)).status, 400, "archived table cannot be changed");
  await call("POST", `/api/tables/${t.id}/unarchive`);
  rec = (await call("GET", `/api/cases/${c.id}`)).data;
  assert.ok(rec.tables.some((x) => x.id === t.id));
});

// Read and rewrite audit rows directly in the encrypted database, as someone
// with access to the server's files and key might.
function auditRows(dir) {
  const key = Buffer.from(fs.readFileSync(path.join(dir, "nyaya.key"), "utf8").trim(), "hex");
  const db = new DatabaseSync(path.join(dir, "nyaya.db"));
  const open = (b) => {
    b = Buffer.from(b);
    const d = crypto.createDecipheriv("aes-256-gcm", key, b.subarray(6, 18));
    d.setAuthTag(b.subarray(18, 34));
    return JSON.parse(Buffer.concat([d.update(b.subarray(34)), d.final()]).toString("utf8"));
  };
  const seal = (obj) => {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv("aes-256-gcm", key, iv);
    const body = Buffer.concat([c.update(Buffer.from(JSON.stringify(obj))), c.final()]);
    return Buffer.concat([Buffer.from("NYENC1"), iv, c.getAuthTag(), body]);
  };
  const rows = db.prepare("SELECT n, data FROM records WHERE collection = 'audit' ORDER BY n").all().map((r) => ({ n: r.n, e: open(r.data) })).sort((a, b) => a.e.seq - b.e.seq); // log order
  return {
    rows,
    write: (r) => db.prepare("UPDATE records SET data = ? WHERE n = ?").run(seal(r.e), r.n),
    remove: (r) => db.prepare("DELETE FROM records WHERE n = ?").run(r.n),
    close: () => db.close(),
  };
}

test("audit log is hash-chained and detects edits and truncation", async () => {
  let v = (await call("GET", "/api/audit/verify")).data;
  assert.equal(v.ok, true, JSON.stringify(v));
  assert.match(v.head, /^[0-9a-f]{64}$/);
  const cp = (await call("GET", "/api/audit/checkpoint")).data;
  assert.equal((await call("POST", "/api/audit/compare", cp)).data.ok, true);

  // Change one recorded entry on disk.
  await stop();
  let a = auditRows(dataDir);
  const target = a.rows.findIndex((r) => r.e.action === "event.updated");
  a.rows[target].e.actor = "Someone else";
  a.write(a.rows[target]);
  a.close();
  await start();
  v = (await call("GET", "/api/audit/verify")).data;
  assert.equal(v.ok, false);
  assert.match(v.problem, /changed after it was recorded/);
  assert.equal(v.at.index, target + 1);
  assert.equal((await call("POST", "/api/audit/compare", cp)).data.ok, true, "fingerprints themselves untouched");

  // A thorough forger recomputes every fingerprint after the edit, so the
  // chain checks out again; only a checkpoint kept outside Nyaya shows it.
  await stop();
  a = auditRows(dataDir);
  let prev = target ? a.rows[target - 1].e.hash : "0".repeat(64);
  for (const r of a.rows.slice(target)) {
    const e = r.e;
    e.prevHash = prev;
    e.hash = crypto.createHash("sha256").update(prev + JSON.stringify({ seq: e.seq, id: e.id, caseId: e.caseId, at: e.at, actor: e.actor, role: e.role, action: e.action, target: e.target, detail: e.detail ?? {} })).digest("hex");
    prev = e.hash;
    a.write(r);
  }
  a.close();
  fs.writeFileSync(path.join(dataDir, "audit-head.json"), JSON.stringify({ count: a.rows.length, hash: prev }));
  await start();
  v = (await call("GET", "/api/audit/verify")).data;
  assert.equal(v.ok, true, "a full rewrite passes the chain check");
  const cmp = (await call("POST", "/api/audit/compare", cp)).data;
  assert.equal(cmp.ok, false, "but not the checkpoint");
  assert.match(cmp.problem, /rewritten/);

  // Remove the newest entries instead.
  await stop();
  a = auditRows(dataDir);
  for (const r of a.rows.slice(-3)) a.remove(r);
  a.close();
  await start();
  v = (await call("GET", "/api/audit/verify")).data;
  assert.equal(v.ok, false);
  assert.match(v.problem, /ends early/);
});