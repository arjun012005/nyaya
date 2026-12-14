// Fixes from the review of the compliance module (server/compliance.js):
// re-enabled accounts, CSV line breaks, a bad identity-provider address,
// Windows folder names and oversized syslog entries.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import dgram from "node:dgram";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nyaya-cr-"));
const keyDir = fs.mkdtempSync(path.join(os.tmpdir(), "nyaya-cr-key-"));
const keyFile = path.join(keyDir, "data.key");
fs.writeFileSync(keyFile, crypto.randomBytes(32).toString("hex"));

// A local UDP "SIEM" that collects what Nyaya forwards.
const received = [];
const siem = dgram.createSocket("udp4");
await new Promise((resolve) => siem.bind(0, "127.0.0.1", resolve));
siem.on("message", (m) => received.push(m.toString()));

Object.assign(process.env, {
  NYAYA_DATA_DIR: dir,
  NYAYA_DATA_KEY_FILE: keyFile,
  NYAYA_INACTIVE_DAYS: "90",
  NYAYA_SYSLOG: `udp://127.0.0.1:${siem.address().port}`,
  NYAYA_OIDC_ISSUER: "not a url",
  NYAYA_OIDC_CLIENT_ID: "nyaya",
});
for (const k of ["NYAYA_DATA_KEY", "NYAYA_DATA_KEY_COMMAND", "NYAYA_AUDIT_EXPORT_FILE", "NYAYA_COMPLIANCE"]) delete process.env[k];

const store = await import("../../server/store.js");
const auth = await import("../../server/auth.js");
const compliance = await import("../../server/compliance.js");

after(() => {
  siem.close();
  try { store.close(); } catch { /* closed */ }
  for (const d of [dir, keyDir]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

store.load();
store.reset();
const office = store.insert("offices", { name: "Test County DA", demo: false, settings: {} });
const days = (n) => new Date(Date.now() - n * 86400e3).toISOString();
const mk = (username, extra = {}) => store.insert("users", { officeId: office.id, username, name: username, role: "Paralegal", admin: false, active: true, passwordHash: auth.hashPassword("correct-horse-battery-9"), createdAt: days(400), ...extra });
mk("boss", { admin: true, lastLoginAt: days(1) });

test("an account re-enabled by an administrator is not switched off again by the inactivity check", () => {
  const back = mk("back", { lastLoginAt: days(200), reactivatedAt: days(2) });
  const stale = mk("stale", { lastLoginAt: days(200) });
  const r = compliance.disableInactive();
  assert.ok(!r.disabled.includes(back.id), "re-enabled two days ago: kept");
  assert.ok(r.disabled.includes(stale.id), "unused for 200 days: disabled");
  // Re-enabled long ago and still not used: the clock has run out again.
  const old = mk("old", { lastLoginAt: days(300), reactivatedAt: days(120) });
  assert.ok(compliance.disableInactive().disabled.includes(old.id));
});

test("the user update route starts the inactivity clock again when it re-enables an account", () => {
  const src = fs.readFileSync(path.join(import.meta.dirname, "../../server/index.js"), "utf8");
  assert.match(src, /patch\.active === true && !u\.active\) Object\.assign\(patch, \{ reactivatedAt:/);
});

test("access review CSV quotes values that contain a carriage return", () => {
  mk("cr-user", { name: "Line\rBreak" });
  const csv = compliance.accessReviewCsv(office.id);
  assert.ok(csv.includes('"Line\rBreak"'));
  // Every record still ends with CRLF and has the same number of columns.
  const header = csv.split("\r\n")[0].split(",").length;
  assert.equal(header, 9);
});

test("a badly written identity-provider address is reported, not a crash", () => {
  const r = compliance.report(office.id);
  const sso = r.controls.find((c) => c.control.startsWith("Single sign-on"));
  assert.equal(sso.status, "fail");
  assert.match(sso.detail, /not a valid URL/);
});

test("an audit entry too large for one UDP message is forwarded without its detail, and forwarding carries on", async () => {
  const big = store.audit("system", { name: "Tester", role: "system" }, "test.big", "X", { blob: "x".repeat(120000) });
  const small = store.audit("system", { name: "Tester", role: "system" }, "test.small", "Y", { ok: true });
  await compliance.pumpAudit();
  await new Promise((r) => setTimeout(r, 300));
  const bigMsg = received.find((m) => m.includes(big.id));
  const smallMsg = received.find((m) => m.includes(small.id));
  assert.ok(bigMsg, "the large entry was sent");
  assert.ok(Buffer.byteLength(bigMsg) < 65000);
  assert.match(bigMsg, /"truncated":true/);
  assert.ok(smallMsg && smallMsg.includes('"ok":true'), "the entry after it was sent in full");
  const st = compliance.forwardingStatus()[0];
  assert.equal(st.behind, 0);
  assert.equal(st.lastError, null);
});

test("on Windows a backup folder inside the data folder is caught whatever its letter case", { skip: process.platform !== "win32" && "Windows only" }, async () => {
  // startupProblems only runs under the CJIS profile, which is fixed at import;
  // load a second copy of the module with the profile on.
  process.env.NYAYA_COMPLIANCE = "cjis";
  process.env.NYAYA_BACKUP_DIR = path.join(dir.toUpperCase(), "backups");
  try {
    const cjis = await import(`../../server/compliance.js?cjis=${Date.now()}`);
    assert.ok(cjis.startupProblems().some((p) => p.includes("NYAYA_BACKUP_DIR must be outside the data folder")));
  } finally {
    delete process.env.NYAYA_COMPLIANCE;
    delete process.env.NYAYA_BACKUP_DIR;
  }
});
