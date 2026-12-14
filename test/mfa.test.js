// Two-step sign-in (authenticator codes), the office requirement, the
// server-side gate for temporary passwords and setup, and admin reset.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEMO_PASSWORD, SUP } from "./helpers.js";
import { totp, hotp, base32Decode, stepAt } from "../server/mfa.js";

const PORT = 9300 + Math.floor(Math.random() * 100);
const BASE = `http://localhost:${PORT}`;
let server;
let dataDir;
// The supervisor's session after setting up two-step sign-in (office test),
// reused by later tests so they need not sign in with a fresh code.
let supCookie = null;

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "nyaya-mfa-"));
  server = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "server/index.js"], { env: { ...process.env, PORT: String(PORT), NYAYA_DATA_DIR: dataDir, NYAYA_OFFLINE: "1", NYAYA_REQUIRE_MFA: "", NYAYA_CLAUDE_FEATURES: "" }, stdio: ["ignore", "pipe", "pipe"] });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("server did not start")), 30000);
    server.stdout.on("data", (b) => { if (String(b).includes("Nyaya API on")) { clearTimeout(t); resolve(); } });
    server.on("exit", (code) => code && reject(new Error(`server exited ${code}`)));
  });
});

after(async () => {
  if (server && server.exitCode == null) await new Promise((r) => { server.once("exit", r); server.kill(); });
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

// A code for the step `offset` steps from now. Waits out the last seconds of
// a step so a code is not computed just before the server's clock moves on.
async function code(secret, offset = 0) {
  if ((Date.now() / 1000) % 30 > 27) await new Promise((r) => setTimeout(r, 3500));
  return hotp(base32Decode(secret), stepAt() + offset);
}

async function post(url, body, cookie) {
  const res = await fetch(BASE + url, { method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "nyaya", ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body ?? {}) });
  const set = res.headers.get("set-cookie");
  return { status: res.status, data: await res.json(), cookie: set ? set.split(";")[0] : null };
}
async function get(url, cookie) {
  const res = await fetch(BASE + url, { headers: cookie ? { Cookie: cookie } : {} });
  return { status: res.status, data: await res.json(), raw: null };
}
async function patch(url, body, cookie) {
  const res = await fetch(BASE + url, { method: "PATCH", headers: { "Content-Type": "application/json", "X-Requested-With": "nyaya", Cookie: cookie }, body: JSON.stringify(body) });
  return { status: res.status, data: await res.json() };
}
const login = (username, password = DEMO_PASSWORD) => post("/api/auth/login", { username, password });

// Sets up two-step sign-in for a signed-in person; returns the secret and codes.
async function enroll(cookie, offset = 0) {
  const s = await post("/api/auth/mfa/setup", {}, cookie);
  assert.equal(s.status, 200, JSON.stringify(s.data));
  assert.match(s.data.qr, /^<svg/);
  assert.match(s.data.uri, /^otpauth:\/\/totp\/Nyaya:/);
  const secret = s.data.secret.replace(/\s/g, "");
  assert.equal((await post("/api/auth/mfa/enable", { code: "000000" }, cookie)).status, 400, "a wrong code does not turn it on");
  const e = await post("/api/auth/mfa/enable", { code: await code(secret, offset) }, cookie);
  assert.equal(e.status, 200, JSON.stringify(e.data));
  assert.equal(e.data.recoveryCodes.length, 10);
  assert.equal(e.data.me.mfaEnabled, true);
  return { secret, recovery: e.data.recoveryCodes };
}

test("RFC 6238 test values", () => {
  const key = Buffer.from("12345678901234567890");
  assert.equal(hotp(key, Math.floor(59 / 30), 8), "94287082");
  assert.equal(hotp(key, Math.floor(1111111109 / 30), 8), "07081804");
  assert.equal(hotp(key, Math.floor(2000000000 / 30), 8), "69279037");
  assert.match(totp("JBSWY3DPEHPK3PXP"), /^\d{6}$/);
});

test("two-step sign-in: the password alone is not enough; codes work once; recovery codes work once", async () => {
  const a = await login("sliu");
  const b = await login("sliu");
  assert.equal(a.data.mfaEnabled, false);
  const { secret, recovery } = await enroll(a.cookie);
  assert.equal((await get("/api/auth/me", b.cookie)).status, 401, "other sessions end when two-step sign-in is turned on");
  assert.equal((await get("/api/auth/me", a.cookie)).status, 200, "the session that turned it on continues");
  await post("/api/auth/logout", {}, a.cookie);

  // Password right: a ticket, no session.
  const step1 = await login("sliu");
  assert.equal(step1.status, 200);
  assert.equal(step1.data.mfaRequired, true);
  assert.equal(step1.cookie, null, "no session cookie before the code");
  assert.equal(step1.data.id, undefined, "nothing about the account is returned yet");
  assert.equal((await get("/api/cases", `nyaya_session=${step1.data.ticket}`)).status, 401, "the ticket is not a session");
  const wrong = await post("/api/auth/mfa", { ticket: step1.data.ticket, code: "123456" });
  assert.equal(wrong.status, 401);
  assert.match(wrong.data.error, /code is not right/);
  const used = await code(secret, 1); // enable used the current step
  const ok = await post("/api/auth/mfa", { ticket: step1.data.ticket, code: used });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.ok(ok.cookie);
  assert.equal((await get("/api/cases", ok.cookie)).status, 200);
  assert.equal((await post("/api/auth/mfa", { ticket: step1.data.ticket, code: used })).status, 401, "a ticket signs in once");

  // The same code again (replay) is refused.
  const step2 = await login("sliu");
  assert.equal((await post("/api/auth/mfa", { ticket: step2.data.ticket, code: used })).status, 401, "a code works once");
  // A recovery code works, once.
  const rc = await post("/api/auth/mfa", { ticket: step2.data.ticket, code: recovery[0].toUpperCase() });
  assert.equal(rc.status, 200, JSON.stringify(rc.data));
  assert.equal(rc.data.mfaRecoveryLeft, 9);
  const step3 = await login("sliu");
  assert.equal((await post("/api/auth/mfa", { ticket: step3.data.ticket, code: recovery[0] })).status, 401, "a recovery code works once");
  assert.equal((await post("/api/auth/mfa", { ticket: "made-up", code: used })).status, 401);

  const log = (await get("/api/office/audit?auth=1", (await loginAs(SUP.username)).cookie)).data;
  const acts = (Array.isArray(log) ? log : log.entries ?? []).filter((e) => e.target === "USR-sliu").map((e) => e.action);
  for (const a2 of ["auth.mfa_enabled", "auth.password_ok", "auth.signed_in", "auth.recovery_code_used", "auth.failed"]) assert.ok(acts.includes(a2), a2);
});

async function loginAs(username) {
  const r = await login(username);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r;
}

test("five wrong codes lock the account, even with the right password afterwards", async () => {
  const s = await loginAs("kdavis");
  const { secret } = await enroll(s.cookie);
  await post("/api/auth/logout", {}, s.cookie);
  const t = (await login("kdavis")).data.ticket;
  let last;
  for (let i = 0; i < 5; i++) last = await post("/api/auth/mfa", { ticket: t, code: String(100000 + i) });
  assert.equal(last.status, 401);
  assert.match(last.data.error, /locked/);
  assert.equal(last.data.restart, true, "the ticket is gone");
  const again = await login("kdavis");
  assert.equal(again.status, 401);
  assert.match(again.data.error, /locked|Too many/);
  assert.ok(secret);
});

test("an office can require it: until set up, a session reaches only the setup; admin reset; turning it off", async () => {
  const sup = await loginAs(SUP.username);
  assert.equal((await patch("/api/admin/office", { requireMfa: true }, sup.cookie)).status, 200);
  // The administrator is gated too until they set it up.
  const gatedSup = await get("/api/cases", sup.cookie);
  assert.equal(gatedSup.status, 403);
  assert.equal(gatedSup.data.gate, "mfa");
  await enroll(sup.cookie);
  supCookie = sup.cookie;
  assert.equal((await get("/api/cases", sup.cookie)).status, 200);

  const tb = await loginAs("tbrooks");
  assert.equal(tb.data.gate, "mfa");
  assert.equal(tb.data.mfaRequired, true);
  const blocked = await get("/api/cases", tb.cookie);
  assert.equal(blocked.status, 403);
  assert.match(blocked.data.error, /two-step/);
  assert.equal((await get("/api/cases/CASE-hale", tb.cookie)).status, 403);
  assert.equal((await get("/api/auth/me", tb.cookie)).status, 200);
  const { secret } = await enroll(tb.cookie, -1);
  assert.equal((await get("/api/cases", tb.cookie)).status, 200, "set up: everything is reachable");

  // Required: cannot be turned off by the person; codes can be replaced with a current code.
  assert.equal((await post("/api/auth/mfa/disable", { password: DEMO_PASSWORD, code: await code(secret) }, tb.cookie)).status, 403);
  assert.equal((await post("/api/auth/mfa/recovery-codes", { code: "000000" }, tb.cookie)).status, 400);
  const fresh = await post("/api/auth/mfa/recovery-codes", { code: await code(secret) }, tb.cookie);
  assert.equal(fresh.status, 200, JSON.stringify(fresh.data));
  assert.equal(fresh.data.recoveryCodes.length, 10);

  // A lost phone: the administrator resets it; the person sets it up again.
  assert.equal((await patch("/api/admin/users/USR-jwhitfield", { resetMfa: true }, sup.cookie)).status, 400, "not your own account");
  const reset = await patch("/api/admin/users/USR-tbrooks", { resetMfa: true }, sup.cookie);
  assert.equal(reset.status, 200);
  assert.equal(reset.data.mfaEnabled, false);
  assert.equal((await get("/api/auth/me", tb.cookie)).status, 401, "reset signs the person out");
  const back = await loginAs("tbrooks");
  assert.equal(back.data.gate, "mfa", "password only, then setup again");
  const officeLog = (await get("/api/office/audit", sup.cookie)).data;
  assert.ok((Array.isArray(officeLog) ? officeLog : officeLog.entries ?? []).some((e) => e.action === "user.updated" && e.detail?.twoStepReset));

  // Turning the requirement off lifts the gate for people without it.
  assert.equal((await patch("/api/admin/office", { requireMfa: false }, sup.cookie)).status, 200);
  assert.equal((await get("/api/cases", back.cookie)).status, 200);
});

test("a temporary password must be replaced before anything else", async () => {
  assert.ok(supCookie, "runs after the office test");
  const created = await post("/api/admin/users", { username: "newperson", name: "New Person", role: "Paralegal", password: "temporary-river-lamp-9" }, supCookie);
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const np = await login("newperson", "temporary-river-lamp-9");
  assert.equal(np.data.gate, "password");
  const blocked = await get("/api/cases", np.cookie);
  assert.equal(blocked.status, 403);
  assert.equal(blocked.data.gate, "password");
  assert.equal((await post("/api/auth/password", { current: "temporary-river-lamp-9", next: "my-own-quiet-harbor-7" }, np.cookie)).status, 200);
  const again = await login("newperson", "my-own-quiet-harbor-7");
  assert.equal(again.data.gate, null, "the office no longer requires two-step sign-in (turned off above)");
  assert.equal((await get("/api/cases", again.cookie)).status, 200);
});

test("two-step secrets and recovery codes never leave the server", async () => {
  assert.ok(supCookie, "runs after the office test");
  const a = await loginAs("amendoza");
  const { secret, recovery } = await enroll(a.cookie);
  for (const c of [a.cookie, supCookie]) {
    for (const u of ["/api/auth/me", "/api/admin/users", "/api/office/users", "/api/office/audit", "/api/cases/CASE-hale/audit", "/api/admin/sessions"]) {
      const res = await fetch(BASE + u, { headers: { Cookie: c } });
      const text = await res.text();
      for (const bad of [secret, recovery[1], "mfaSecret", "mfaRecovery\"", "passwordHash", "mfaPending"]) assert.ok(!text.includes(bad), `${u} leaks ${bad.slice(0, 12)}`);
    }
  }
});