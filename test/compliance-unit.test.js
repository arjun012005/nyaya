// Compliance building blocks, in-process on a throwaway data folder:
// approved password hashing, inactive accounts, key rotation, verified
// backups, the access review export and the outside-services gate.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nyaya-cu-"));
const keyDir = fs.mkdtempSync(path.join(os.tmpdir(), "nyaya-cu-key-"));
const backups = fs.mkdtempSync(path.join(os.tmpdir(), "nyaya-cu-bak-"));
const keyFile = path.join(keyDir, "data.key");
fs.writeFileSync(keyFile, crypto.randomBytes(32).toString("hex"));
Object.assign(process.env, { NYAYA_DATA_DIR: dir, NYAYA_DATA_KEY_FILE: keyFile, NYAYA_BACKUP_DIR: backups, NYAYA_PASSWORD_HASH: "pbkdf2", NYAYA_PBKDF2_ITERATIONS: "100000", NYAYA_INACTIVE_DAYS: "90" });
delete process.env.NYAYA_DATA_KEY;
delete process.env.NYAYA_DATA_KEY_COMMAND;

const store = await import("../server/store.js");
const auth = await import("../server/auth.js");
const compliance = await import("../server/compliance.js");

after(() => {
  try { store.close(); } catch { /* closed */ }
  for (const d of [dir, keyDir, backups]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

store.load();
store.reset();
const office = store.insert("offices", { name: "Test County DA", demo: false, settings: {} });
const demo = store.insert("offices", { name: "Demo", demo: true, settings: {} });
const days = (n) => new Date(Date.now() - n * 86400e3).toISOString();
const mk = (username, extra = {}) => store.insert("users", { officeId: office.id, username, name: username, role: "Paralegal", admin: false, active: true, passwordHash: auth.hashPassword("correct-horse-battery-9"), createdAt: days(400), ...extra });

test("the key comes from a file outside the data folder", () => {
  assert.deepEqual(store.keyLocation(), { source: "key file outside the data folder", external: true, problem: null });
  assert.equal(store.encryptionStatus().key, "key file outside the data folder");
  assert.ok(!fs.existsSync(path.join(dir, "nyaya.key")), "no key file is created in the data folder");
});

test("approved password hashing (PBKDF2-SHA256), with old scrypt hashes upgraded", () => {
  const h = auth.hashPassword("correct-horse-battery-9");
  assert.match(h, /^pbkdf2-sha256\$100000\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
  assert.equal(auth.checkPassword("correct-horse-battery-9", h), true);
  assert.equal(auth.checkPassword("wrong-horse-battery-9", h), false);
  assert.equal(auth.needsRehash(h), false);
  const salt = crypto.randomBytes(16);
  const old = `scrypt$${salt.toString("hex")}$${crypto.scryptSync("old-pass-phrase-1", salt, 32, { N: 16384, r: 8, p: 1 }).toString("hex")}`;
  assert.equal(auth.checkPassword("old-pass-phrase-1", old), true, "existing passwords still work");
  assert.equal(auth.needsRehash(old), true);
  for (const bad of ["", "pbkdf2-sha256$1$aa$bb", "pbkdf2-sha256$99999999999$aa$bb", "md5$x$y", null]) assert.equal(auth.checkPassword("x", bad), false);
  // Signing in replaces the old hash.
  const u = mk("upgrader", { passwordHash: old });
  assert.ok(auth.attemptLogin("upgrader", "old-pass-phrase-1").user);
  assert.match(store.get("users", u.id).passwordHash, /^pbkdf2-sha256\$/);
});

test("accounts unused for 90 days are disabled, except an office's last administrator and demo offices", () => {
  const admin = mk("onlyadmin", { admin: true, lastLoginAt: days(200) });
  const stale = mk("stale", { lastLoginAt: days(91) });
  const fresh = mk("fresh", { lastLoginAt: days(10) });
  const never = mk("neverused", { createdAt: days(100) });
  const newbie = mk("newbie", { createdAt: days(5) });
  const demoUser = store.insert("users", { officeId: demo.id, username: "demouser", name: "D", role: "x", active: true, createdAt: days(500) });
  store.insert("sessions", { id: "SES-stale", userId: stale.id, lastSeen: Date.now(), expiresAt: Date.now() + 1e6 });
  const r = compliance.disableInactive();
  assert.ok(r.disabled.includes(stale.id) && r.disabled.includes(never.id));
  assert.ok(r.kept.includes(admin.id), "the last administrator is kept (and reported)");
  for (const u of [fresh, newbie, admin, demoUser]) assert.equal(store.get("users", u.id).active, true);
  assert.equal(store.get("users", stale.id).active, false);
  assert.equal(store.get("users", stale.id).disabledReason, "inactive");
  assert.equal(store.all("sessions").filter((s) => s.userId === stale.id).length, 0, "their sessions end");
  assert.ok(store.all("audit").some((e) => e.action === "user.disabled_inactive" && e.target === stale.id));
  assert.equal(auth.attemptLogin("stale", "correct-horse-battery-9").error, "Wrong username or password.");
});

test("access review export: every account, its access, and no spreadsheet formulas", () => {
  store.insert("cases", { officeId: office.id, title: "People v. Test", caseNumber: "=HYPERLINK(\"x\")", members: [{ userId: store.all("users").find((u) => u.username === "fresh").id, access: "view" }] });
  const csv = compliance.accessReviewCsv(office.id);
  const lines = csv.trim().split("\r\n");
  assert.equal(lines[0], "Username,Name,Role,Administrator,Active,Two-step,Last sign-in,Created,Cases (access)");
  assert.ok(lines.some((l) => l.startsWith("stale,") && l.includes("no (inactive)")));
  assert.ok(csv.includes("'=HYPERLINK"), "formula-like values are neutralised");
  assert.ok(!csv.includes("demouser"), "only this office");
});

test("a backup is complete, restore-tested, and a damaged copy is caught", async () => {
  store.writeFile("evidence-1.bin", Buffer.from("witness statement"));
  const r = await compliance.runBackup("test");
  assert.equal(r.verified, true);
  assert.ok(r.records > 5);
  assert.equal(r.files, 1);
  const folder = path.join(backups, r.folder);
  const manifest = JSON.parse(fs.readFileSync(path.join(folder, "manifest.json"), "utf8"));
  assert.ok(manifest.files["files/evidence-1.bin"]);
  assert.ok(!fs.readFileSync(path.join(folder, "files", "evidence-1.bin")).includes("witness"), "files stay encrypted in the backup");
  assert.deepEqual(store.verifyBackup(folder).ok, true);
  const f = path.join(folder, "files", "evidence-1.bin");
  const b = fs.readFileSync(f);
  b[b.length - 1] ^= 1;
  fs.writeFileSync(f, b);
  assert.throws(() => store.verifyBackup(folder), /does not match the backup manifest/);
  assert.ok(store.all("audit").some((e) => e.action === "backup.completed"));
});

test("key rotation re-encrypts everything; the old key no longer opens the data", () => {
  const before = store.all("users").length;
  const next = crypto.randomBytes(32);
  store.flush();
  const r = store.rekey(next);
  assert.ok(r.records >= before && r.files === 1);
  store.close();
  fs.writeFileSync(keyFile, next.toString("hex"));
  store.load();
  assert.equal(store.all("users").length, before);
  assert.equal(store.readFile("evidence-1.bin").toString(), "witness statement");
  assert.equal(store.verifyAudit().ok, true);
  store.close();
  fs.writeFileSync(keyFile, crypto.randomBytes(32).toString("hex"));
  assert.throws(() => store.load(), /key does not match/);
  fs.writeFileSync(keyFile, next.toString("hex"));
  store.load();
});

test("outside services: internal hosts are always allowed; an office can switch them off", () => {
  for (const h of ["localhost:8000", "127.0.0.1", "10.2.3.4", "192.168.1.9:9000", "172.20.0.5", "whisper", "asr.corp"]) assert.equal(compliance.isInternalHost(h), true, h);
  for (const h of ["api.openai.com", "8.8.8.8", "172.32.0.1", "example.com"]) assert.equal(compliance.isInternalHost(h), false, h);
  assert.equal(compliance.outsideServicesAllowed().allowed, true);
  store.update("offices", office.id, { settings: { outsideServices: false } });
  const u = store.all("users").find((x) => x.username === "fresh");
  auth.als.run({ user: u }, () => {
    const g = compliance.outsideServicesAllowed();
    assert.equal(g.allowed, false);
    assert.match(g.reason, /switched off/);
    assert.equal(compliance.outsideServicesAllowed("localhost:8000").allowed, true, "self-hosted transcription still works");
  });
});

test("the compliance report flags what is missing", () => {
  const r = compliance.report(office.id);
  const by = Object.fromEntries(r.controls.map((c) => [c.ref, c]));
  assert.equal(by["SC-12"].status, "ok");
  assert.equal(by["SC-8"].status, "fail", "no HTTPS here");
  assert.equal(by["SC-13"].status, "fail", "no FIPS provider here");
  assert.equal(by["CP-9"].status, "ok");
  assert.equal(by["AU-4, AU-9(2), AU-11"].status, "fail", "no forwarding set up");
  assert.equal(by["AC-2(j)"].status, "warn", "no access review yet");
  assert.ok(r.controls.filter((c) => c.status === "agency").length >= 5);
});

test("command-line virus scanner (e.g. Microsoft Defender): clean, threat, and scanner failure", async () => {
  const scan = await import("../server/scan.js");
  assert.deepEqual(scan.splitCommand('"C:\\Program Files\\Windows Defender\\MpCmdRun.exe" -Scan -ScanType 3 -File {file}'), ["C:\\Program Files\\Windows Defender\\MpCmdRun.exe", "-Scan", "-ScanType", "3", "-File", "{file}"]);
  // A stand-in scanner: exit 2 and print a threat name when the marker is present.
  const script = path.join(keyDir, "fake-scanner.cjs");
  fs.writeFileSync(script, "const t=require('fs').readFileSync(process.argv[2],'utf8'); if (t.includes('BAD-MARKER')) { console.log('Threat : Test/Marker'); process.exit(2); } if (t.includes('CRASH')) process.exit(7); process.exit(0);");
  process.env.NYAYA_SCAN_COMMAND = `"${process.execPath}" "${script}" {file}`;
  try {
    assert.deepEqual(await scan.scanBuffer(Buffer.from("fine"), "a.txt"), { clean: true, scanned: true });
    assert.deepEqual(await scan.scanBuffer(Buffer.from("xx BAD-MARKER xx"), "b.pdf"), { clean: false, threat: "Test/Marker", scanned: true });
    await assert.rejects(scan.scanBuffer(Buffer.from("CRASH"), "c.txt"), /the virus scanner failed \(7\)/);
    const leftovers = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith("nyaya-scan-"));
    for (const d of leftovers) assert.equal(fs.readdirSync(path.join(os.tmpdir(), d)).length, 0, "scanned copies are deleted");
  } finally {
    delete process.env.NYAYA_SCAN_COMMAND;
  }
});

test("audit entries outlive case disposal and cannot be changed or deleted (AU-9, AU-11)", async () => {
  const { CASE_CONTENT } = await import("../server/offices.js");
  assert.ok(!CASE_CONTENT.includes("audit"), "disposal never touches the audit log");
  const c = store.all("cases")[0];
  store.audit(c.id, { name: "Test", role: "admin" }, "test.marker", c.id, {});
  const before = store.all("audit", { caseId: c.id }).length;
  assert.ok(before > 0);
  // What disposal does to a case's content.
  for (const col of CASE_CONTENT) store.remove(col, (r) => r.caseId === c.id);
  assert.equal(store.all("audit", { caseId: c.id }).length, before, "the case's audit trail is kept");
  assert.throws(() => store.remove("audit", () => true), /append-only/);
  assert.throws(() => store.update("audit", store.all("audit")[0].id, { action: "x" }), /append-only/);
  assert.equal(store.verifyAudit().ok, true);
});
