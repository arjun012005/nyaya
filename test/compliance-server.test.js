// Compliance controls on a running server: the CJIS profile's refusal to
// start, HTTPS (TLS 1.2+, HSTS, secure cookie, redirect), audit forwarding to
// a syslog receiver and a file, security alerts to a webhook, backups and the
// access review from the administration API, and the request rate limit.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import http from "node:http";
import https from "node:https";
import tls from "node:tls";
import crypto from "node:crypto";
import { DEMO_PASSWORD } from "./helpers.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nyaya-cs-"));
const children = [];
const listeners = [];
const sockets = new Set();

const base = (extra) => ({ ...process.env, NYAYA_OFFLINE: "1", NYAYA_CLAUDE_FEATURES: "", NYAYA_REQUIRE_MFA: "", NYAYA_COMPLIANCE: "", NYAYA_FIPS: "", NYAYA_BACKUP_HOURS: "0", ...extra });
function start(env) {
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "server/index.js"], { env: base(env), stdio: ["ignore", "pipe", "pipe"] });
  children.push(child);
  let out = "";
  child.stdout.on("data", (b) => { out += b; });
  child.stderr.on("data", (b) => { out += b; });
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`server did not start: ${out}`)), 30000);
    child.stdout.on("data", () => { if (out.includes("Nyaya API on")) { clearTimeout(t); resolve(child); } });
    child.on("exit", (code) => { clearTimeout(t); if (code) reject(Object.assign(new Error(`server exited ${code}`), { output: out, code })); });
  });
}
// A killed process has a signalCode and no exitCode, so check both.
const stop = (child) => new Promise((resolve) => { if (child.exitCode != null || child.signalCode != null) return resolve(); child.once("exit", resolve); child.kill(); });

after(async () => {
  for (const c of children) await stop(c);
  for (const s of sockets) s.destroy();
  for (const l of listeners) { l.closeAllConnections?.(); l.close(); }
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const port = () => 9500 + Math.floor(Math.random() * 400);
const dataDir = (name) => { const d = path.join(tmp, name); fs.mkdirSync(d, { recursive: true }); return d; };

test("the CJIS profile refuses to start until the mandatory controls are in place", async () => {
  const err = await start({ PORT: String(port()), NYAYA_DATA_DIR: dataDir("cjis"), NYAYA_COMPLIANCE: "cjis" }).then(() => null, (e) => e);
  assert.ok(err, "the server must not start");
  assert.equal(err.code, 1);
  for (const want of [/FIPS/, /HTTPS is not set up/, /data key is in the data folder/, /Audit forwarding is not set up/, /Backups are not set up/]) assert.match(err.output, want);
  assert.ok(!fs.existsSync(path.join(tmp, "cjis", "nyaya.db")), "nothing is created before the checks pass");
});

test("HTTPS: TLS 1.2 or later only, HSTS, secure session cookie, HTTP redirects", { skip: spawnSync("openssl", ["version"]).status !== 0 && "openssl not available" }, async () => {
  const cert = path.join(tmp, "cert.pem");
  const key = path.join(tmp, "key.pem");
  // Its own minimal config, so a machine-wide OPENSSL_CONF does not interfere.
  const conf = path.join(tmp, "openssl.cnf");
  fs.writeFileSync(conf, "[req]\ndistinguished_name = dn\nprompt = no\n[dn]\nCN = localhost\n");
  const r = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "1", "-config", conf, "-subj", "/CN=localhost"], { encoding: "utf8", env: { ...process.env, OPENSSL_CONF: conf } });
  assert.equal(r.status, 0, r.stderr);
  const p = port();
  const redirect = p + 1;
  const child = await start({ PORT: String(p), NYAYA_DATA_DIR: dataDir("tls"), NYAYA_TLS_CERT: cert, NYAYA_TLS_KEY: key, NYAYA_HTTP_REDIRECT_PORT: String(redirect) });
  const ca = fs.readFileSync(cert);
  const req = (method, url, body) => new Promise((resolve, reject) => {
    const q = https.request({ host: "localhost", port: p, path: url, method, ca, headers: { "Content-Type": "application/json", "X-Requested-With": "nyaya" } }, (res) => {
      let data = "";
      res.on("data", (c) => { data += c; });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    q.on("error", reject);
    q.end(body ? JSON.stringify(body) : undefined);
  });
  const status = await req("GET", "/api/status");
  assert.equal(status.status, 200);
  assert.match(status.headers["strict-transport-security"], /max-age=31536000/);
  const login = await req("POST", "/api/auth/login", { username: "amendoza", password: DEMO_PASSWORD });
  assert.equal(login.status, 200);
  assert.match(login.headers["set-cookie"][0], /;\s*Secure/i);
  // Old protocol versions are refused.
  const old = await new Promise((resolve) => {
    const s = tls.connect({ host: "localhost", port: p, ca, maxVersion: "TLSv1.1", minVersion: "TLSv1" }, () => { s.end(); resolve("connected"); });
    s.on("error", (e) => resolve(e.code || e.message));
  });
  assert.notEqual(old, "connected", "TLS 1.1 must be refused");
  const t12 = await new Promise((resolve) => {
    const s = tls.connect({ host: "localhost", port: p, ca, maxVersion: "TLSv1.2" }, () => { const c = s.getCipher(); s.end(); resolve(c); });
    s.on("error", (e) => resolve(e.message));
  });
  assert.match(t12.name, /GCM/, "TLS 1.2 uses AES-GCM suites only");
  const plain = await new Promise((resolve) => http.get({ host: "localhost", port: redirect, path: "/x?y=1", headers: { Host: "nyaya.example" } }, (res) => { res.resume(); resolve(res); }));
  assert.equal(plain.statusCode, 308);
  assert.equal(plain.headers.location, `https://nyaya.example:${p}/x?y=1`);
  await stop(child);
});

// A syslog receiver (octet-counted frames) and an alert webhook.
let syslogLines = [];
let alerts = [];
let syslogPort;
let hookPort;
before(async () => {
  const sys = net.createServer((sock) => {
    sockets.add(sock);
    sock.on("close", () => sockets.delete(sock));
    sock.on("error", () => {}); // the sender is killed at the end of a test
    let buf = "";
    sock.on("data", (d) => {
      buf += d;
      for (;;) {
        const m = buf.match(/^(\d+) /);
        if (!m || buf.length < m[0].length + Number(m[1])) break;
        syslogLines.push(buf.slice(m[0].length, m[0].length + Number(m[1])));
        buf = buf.slice(m[0].length + Number(m[1]));
      }
    });
  });
  await new Promise((r) => sys.listen(0, "127.0.0.1", r));
  syslogPort = sys.address().port;
  const hook = http.createServer((req, res) => { let b = ""; req.on("data", (c) => { b += c; }); req.on("end", () => { alerts.push(JSON.parse(b)); res.end("ok"); }); });
  await new Promise((r) => hook.listen(0, "127.0.0.1", r));
  hookPort = hook.address().port;
  listeners.push(sys, hook);
});

const until = async (fn, ms = 10000) => { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };

test("audit forwarding, alerts, backups and the access review", async () => {
  const p = port();
  const BASE = `http://localhost:${p}`;
  const keyFile = path.join(tmp, "outside.key");
  fs.writeFileSync(keyFile, crypto.randomBytes(32).toString("hex"));
  const exportFile = path.join(tmp, "worm", "audit.jsonl");
  const backups = path.join(tmp, "backups");
  const child = await start({
    PORT: String(p), NYAYA_DATA_DIR: dataDir("fw"), NYAYA_DATA_KEY_FILE: keyFile,
    NYAYA_SYSLOG: `tcp://127.0.0.1:${syslogPort}`, NYAYA_AUDIT_EXPORT_FILE: exportFile,
    NYAYA_ALERT_WEBHOOK: `http://127.0.0.1:${hookPort}/hook`, NYAYA_ALERT_FAILED_SIGNINS: "4", NYAYA_BACKUP_DIR: backups,
  });
  const post = async (url, body, cookie) => { const r = await fetch(BASE + url, { method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "nyaya", ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body ?? {}) }); return { status: r.status, data: await r.json().catch(() => null), cookie: r.headers.get("set-cookie")?.split(";")[0] }; };
  const get = async (url, cookie) => { const r = await fetch(BASE + url, { headers: { Cookie: cookie } }); return { status: r.status, text: await r.text(), headers: r.headers }; };

  // The whole history (the demo seed) is sent, then each new entry.
  assert.ok(await until(() => fs.existsSync(exportFile) && syslogLines.length > 10), "history forwarded");
  const sup = await post("/api/auth/login", { username: "jwhitfield", password: DEMO_PASSWORD });
  assert.equal(sup.status, 200);
  assert.ok(await until(() => syslogLines.some((l) => l.includes('"action":"auth.signed_in"') && l.includes("jwhitfield"))), "a sign-in reaches the SIEM");
  const line = syslogLines.find((l) => l.includes('"action":"auth.signed_in"'));
  assert.match(line, /^<110>1 \d{4}-\d\d-\d\dT[\d:.]+Z \S+ nyaya \d+ auth\.signed_in - \{/, "RFC 5424, facility log audit");
  const fileEntries = fs.readFileSync(exportFile, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(fileEntries.map((e) => e.seq), fileEntries.map((_, i) => i + 1), "every entry once, in order");
  assert.ok(fileEntries.every((e) => e.hash), "entries carry their chain hash");

  // Five wrong passwords: a lockout alert and a burst alert.
  for (let i = 0; i < 5; i++) await post("/api/auth/login", { username: "kdavis", password: `wrong-${i}` });
  assert.ok(await until(() => alerts.some((a) => a.title === "Account locked")), "lockout alert sent");
  assert.ok(alerts.some((a) => a.title === "Many failed sign-ins"));
  assert.ok(await until(() => syslogLines.some((l) => l.startsWith("<108>") && l.includes("security.alert"))), "alerts are forwarded as warnings");

  // Compliance report, backup, access review (administrators only).
  const da = await post("/api/auth/login", { username: "amendoza", password: DEMO_PASSWORD });
  assert.equal((await get("/api/admin/compliance", da.cookie)).status, 403);
  assert.equal((await post("/api/admin/backup", {}, da.cookie)).status, 403);
  assert.equal((await get("/api/admin/access-review.csv", da.cookie)).status, 403);
  const b = await post("/api/admin/backup", {}, sup.cookie);
  assert.equal(b.status, 200, JSON.stringify(b.data));
  assert.equal(b.data.verified, true);
  assert.ok(fs.existsSync(path.join(backups, b.data.folder, "manifest.json")));
  const csv = await get("/api/admin/access-review.csv", sup.cookie);
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get("content-type"), /text\/csv/);
  assert.match(csv.text, /^Username,Name,Role/);
  assert.ok(csv.text.includes("amendoza"));
  assert.ok(!csv.text.includes("rokonkwo"), "only the administrator's own office");
  assert.equal((await post("/api/admin/access-review", { note: "yearly review" }, sup.cookie)).status, 200);
  const rep = JSON.parse((await get("/api/admin/compliance", sup.cookie)).text);
  const by = Object.fromEntries(rep.controls.map((c) => [c.ref, c]));
  assert.equal(by["SC-12"].status, "ok");
  assert.equal(by["CP-9"].status, "ok");
  assert.equal(by["AC-2(j)"].status, "ok");
  assert.equal(by["AU-6, SI-4"].status, "ok");
  assert.equal(by["AU-4, AU-9(2), AU-11"].status, "ok", by["AU-4, AU-9(2), AU-11"].detail);
  assert.ok(rep.alerts.some((a) => a.title === "Account locked"));
  assert.ok(!JSON.stringify(rep).includes(fs.readFileSync(keyFile, "utf8")), "the key is never shown");

  // The office switches off outside services.
  const r = await fetch(`${BASE}/api/admin/office`, { method: "PATCH", headers: { "Content-Type": "application/json", "X-Requested-With": "nyaya", Cookie: sup.cookie }, body: JSON.stringify({ outsideServices: false }) });
  assert.equal(r.status, 200);
  const st = JSON.parse((await get("/api/status", sup.cookie)).text);
  assert.equal(st.ai.mode, "offline");
  assert.match(st.ai.reason, /switched off outside AI/);

  // The SIEM goes down: entries wait, then catch up.
  await stop(child);
  assert.ok(!fs.existsSync(path.join(tmp, "fw", "nyaya.key")), "no key file in the data folder");
});

test("restore: checks a backup, refuses a damaged one, and replaces the data with --apply", async () => {
  const backups = path.join(tmp, "backups");
  const folder = path.join(backups, fs.readdirSync(backups)[0]);
  const env = base({ PORT: String(port()), NYAYA_DATA_DIR: path.join(tmp, "fw"), NYAYA_DATA_KEY_FILE: path.join(tmp, "outside.key") });
  const run = (...args) => spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", "server/restore.js", ...args], { env, encoding: "utf8" });
  const check = run(folder);
  assert.equal(check.status, 0, check.stderr);
  assert.match(check.stdout, /Backup checked: \d+ records/);
  const applied = run(folder, "--apply");
  assert.equal(applied.status, 0, applied.stderr);
  assert.match(applied.stdout, /Restored\. .* Audit chain: verified/);
  const db = path.join(folder, "nyaya.db");
  const bytes = fs.readFileSync(db);
  bytes[bytes.length - 100] ^= 1;
  fs.writeFileSync(db, bytes);
  const bad = run(folder);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /failed its check/);
});

test("the API rate limit answers 429 with Retry-After", async () => {
  const p = port();
  const child = await start({ PORT: String(p), NYAYA_DATA_DIR: dataDir("rate"), NYAYA_RATE_LIMIT: "60" });
  let last;
  for (let i = 0; i < 61; i++) last = await fetch(`http://localhost:${p}/api/status`);
  assert.equal(last.status, 429);
  assert.ok(Number(last.headers.get("retry-after")) > 0);
  await stop(child);
});

test("concurrent session limit: a new sign-in ends the oldest sessions beyond it (AC-10)", async () => {
  const p = port();
  const child = await start({ PORT: String(p), NYAYA_DATA_DIR: dataDir("sessions"), NYAYA_MAX_SESSIONS: "2" });
  const B = `http://localhost:${p}`;
  const login = async () => {
    const r = await fetch(`${B}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "nyaya" }, body: JSON.stringify({ username: "kdavis", password: DEMO_PASSWORD }) });
    return r.headers.getSetCookie().map((c) => c.split(";")[0]).find((c) => c.startsWith("nyaya_session="));
  };
  const me = async (cookie) => (await fetch(`${B}/api/auth/me`, { headers: { Cookie: cookie } })).status;
  const first = await login();
  await new Promise((r) => setTimeout(r, 20));
  const second = await login();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(await me(second), 200);
  const third = await login();
  assert.equal(await me(first), 401, "the oldest session ended");
  assert.equal(await me(second), 200);
  assert.equal(await me(third), 200);
  const admin = await (async () => {
    const r = await fetch(`${B}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "nyaya" }, body: JSON.stringify({ username: "jwhitfield", password: DEMO_PASSWORD }) });
    return r.headers.getSetCookie().map((c) => c.split(";")[0]).find((c) => c.startsWith("nyaya_session="));
  })();
  const log = await (await fetch(`${B}/api/office/audit?auth=1`, { headers: { Cookie: admin, "X-Requested-With": "nyaya" } })).json();
  assert.ok(log.some((e) => e.action === "auth.sessions_limited" && e.detail.limit === 2));
  const rep = await (await fetch(`${B}/api/admin/compliance`, { headers: { Cookie: admin, "X-Requested-With": "nyaya" } })).json();
  assert.equal(rep.controls.find((c) => c.ref === "AC-10").status, "ok");
  await stop(child);
});
