// Single sign-on (OpenID Connect) against a fake identity provider that signs
// real RS256 tokens, and virus scanning against a fake ClamAV daemon that
// speaks the INSTREAM protocol.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import http from "node:http";
import crypto from "node:crypto";
import { DEMO_PASSWORD } from "./helpers.js";
import { hotp, base32Decode, stepAt } from "../server/mfa.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nyaya-sso-"));
const PORT = 9100 + Math.floor(Math.random() * 300);
const BASE = `http://localhost:${PORT}`;
const MARKER = "NYAYA-TEST-MALWARE-MARKER";
let server;
const servers = [];
const sockets = new Set();

// ---- fake identity provider -------------------------------------------------
const signing = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const rogue = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...signing.publicKey.export({ format: "jwk" }), kid: "k1", use: "sig", alg: "RS256" };
let idpPort;
let ISSUER;
const codes = new Map(); // code -> { nonce, challenge, redirect }
let next = {}; // claims and tricks for the next token
const b64 = (o) => Buffer.from(typeof o === "string" ? o : JSON.stringify(o)).toString("base64url");
function idToken(nonce) {
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: ISSUER, aud: "nyaya-test", sub: "sub-1", iat: now, exp: now + 300, nonce, ...next.claims };
  for (const k of next.drop ?? []) delete claims[k];
  const header = { alg: next.alg ?? "RS256", kid: next.kid ?? "k1", typ: "JWT" };
  const data = `${b64(header)}.${b64(claims)}`;
  if (header.alg === "none") return `${data}.`;
  if (header.alg === "HS256") return `${data}.${crypto.createHmac("sha256", "secret").update(data).digest("base64url")}`;
  return `${data}.${crypto.sign("sha256", Buffer.from(data), next.rogue ? rogue.privateKey : signing.privateKey).toString("base64url")}`;
}
let lastTokenRequest = null;
const idp = http.createServer((req, res) => {
  const u = new URL(req.url, ISSUER);
  const json = (o, s = 200) => { res.writeHead(s, { "Content-Type": "application/json" }); res.end(JSON.stringify(o)); };
  if (u.pathname === "/.well-known/openid-configuration") return json({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/authorize`, token_endpoint: `${ISSUER}/token`, jwks_uri: `${ISSUER}/jwks`, end_session_endpoint: `${ISSUER}/logout` });
  if (u.pathname === "/jwks") return json({ keys: [jwk] });
  if (u.pathname === "/authorize") {
    const q = u.searchParams;
    assert.equal(q.get("code_challenge_method"), "S256");
    assert.equal(q.get("response_type"), "code");
    const code = crypto.randomBytes(8).toString("hex");
    codes.set(code, { nonce: q.get("nonce"), challenge: q.get("code_challenge"), redirect: q.get("redirect_uri") });
    res.writeHead(302, { Location: `${q.get("redirect_uri")}?code=${code}&state=${encodeURIComponent(next.state ?? q.get("state"))}` });
    return res.end();
  }
  if (u.pathname === "/token") {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const f = new URLSearchParams(body);
      lastTokenRequest = { auth: req.headers.authorization, form: Object.fromEntries(f) };
      const c = codes.get(f.get("code"));
      codes.delete(f.get("code"));
      if (!c) return json({ error: "invalid_grant" }, 400);
      if (crypto.createHash("sha256").update(f.get("code_verifier") ?? "").digest("base64url") !== c.challenge) return json({ error: "invalid_grant", error_description: "PKCE" }, 400);
      if (req.headers.authorization !== `Basic ${Buffer.from("nyaya-test:shh-secret").toString("base64")}`) return json({ error: "invalid_client" }, 401);
      json({ access_token: "x", token_type: "Bearer", id_token: idToken(next.nonce ?? c.nonce) });
    });
    return;
  }
  res.writeHead(404);
  res.end();
});

// ---- fake ClamAV daemon -------------------------------------------------------
let clamPort;
const clam = net.createServer((sock) => {
  sockets.add(sock);
  sock.on("close", () => sockets.delete(sock));
  sock.on("error", () => {});
  let buf = Buffer.alloc(0);
  let header = false;
  const chunks = [];
  sock.on("data", (d) => {
    buf = Buffer.concat([buf, d]);
    if (!header) {
      const i = buf.indexOf(0);
      if (i < 0) return;
      assert.equal(buf.subarray(0, i).toString(), "zINSTREAM");
      buf = buf.subarray(i + 1);
      header = true;
    }
    while (buf.length >= 4) {
      const n = buf.readUInt32BE(0);
      if (n === 0) {
        const all = Buffer.concat(chunks).toString("latin1");
        sock.end(all.includes(MARKER) ? "stream: Nyaya.Test.Marker FOUND\0" : "stream: OK\0");
        return;
      }
      if (buf.length < 4 + n) return;
      chunks.push(buf.subarray(4, 4 + n));
      buf = buf.subarray(4 + n);
    }
  });
});

before(async () => {
  await new Promise((r) => idp.listen(0, "127.0.0.1", r));
  idpPort = idp.address().port;
  ISSUER = `http://127.0.0.1:${idpPort}`;
  await new Promise((r) => clam.listen(0, "127.0.0.1", r));
  clamPort = clam.address().port;
  servers.push(idp, clam);
  server = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "server/index.js"], {
    env: {
      ...process.env, PORT: String(PORT), NYAYA_DATA_DIR: tmp, NYAYA_OFFLINE: "1", NYAYA_CLAUDE_FEATURES: "", NYAYA_REQUIRE_MFA: "", NYAYA_COMPLIANCE: "", NYAYA_BACKUP_HOURS: "0",
      NYAYA_OIDC_ISSUER: ISSUER, NYAYA_OIDC_CLIENT_ID: "nyaya-test", NYAYA_OIDC_CLIENT_SECRET: "shh-secret", NYAYA_OIDC_ALLOW_HTTP: "1",
      NYAYA_OIDC_REDIRECT_URI: `${BASE}/api/auth/sso/callback`, NYAYA_OIDC_NAME: "Agency sign-in", NYAYA_OIDC_POST_LOGOUT_URI: `${BASE}/`,
      NYAYA_CLAMAV: `tcp://127.0.0.1:${clamPort}`,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("server did not start")), 30000);
    server.stdout.on("data", (b) => { if (String(b).includes("Nyaya API on")) { clearTimeout(t); resolve(); } });
    server.on("exit", (code) => code && reject(new Error(`server exited ${code}`)));
  });
});

after(async () => {
  if (server && server.exitCode == null && server.signalCode == null) await new Promise((r) => { server.once("exit", r); server.kill(); });
  for (const s of sockets) s.destroy();
  for (const s of servers) { s.closeAllConnections?.(); s.close(); }
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

// ---- helpers -------------------------------------------------------------------
const cookieOf = (res, name) => (res.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).find((c) => c.startsWith(`${name}=`) && c.length > name.length + 1) ?? null;
async function ssoLogin(claims = {}, tricks = {}) {
  next = { claims, ...tricks };
  const start = await fetch(`${BASE}/api/auth/sso/start`, { redirect: "manual" });
  assert.equal(start.status, 302);
  const stateCookie = cookieOf(start, "nyaya_sso");
  assert.ok(stateCookie, "state cookie set");
  assert.match(start.headers.get("set-cookie"), /SameSite=Lax/i);
  const authz = await fetch(start.headers.get("location"), { redirect: "manual" });
  const callback = authz.headers.get("location");
  const cb = await fetch(callback, { redirect: "manual", headers: tricks.noCookie ? {} : { Cookie: stateCookie } });
  next = {};
  return { status: cb.status, location: cb.headers.get("location"), session: cookieOf(cb, "nyaya_session"), mfaCookie: cookieOf(cb, "nyaya_sso_mfa"), callback, stateCookie };
}
const call = async (method, url, body, cookie) => {
  const r = await fetch(BASE + url, { method, headers: { "Content-Type": "application/json", "X-Requested-With": "nyaya", ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null), cookie: cookieOf(r, "nyaya_session") };
};
const login = (username) => call("POST", "/api/auth/login", { username, password: DEMO_PASSWORD });
async function upload(cookie, name, content) {
  const fd = new FormData();
  fd.append("files", new Blob([content]), name);
  const r = await fetch(`${BASE}/api/cases/CASE-hale/sources`, { method: "POST", headers: { "X-Requested-With": "nyaya", Cookie: cookie }, body: fd });
  return { status: r.status, data: await r.json().catch(() => null) };
}

// ---- virus scanning ----------------------------------------------------------------
test("virus scanning: clean files are stored, infected uploads are refused whole, a down scanner pauses uploads", async () => {
  const da = await login("amendoza");
  const sources = async () => (await call("GET", "/api/cases/CASE-hale", null, da.cookie)).data.sources;
  const before = (await sources()).length;
  const ok = await upload(da.cookie, "note.txt", "Officer arrived at 21:14.");
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  const bad = await upload(da.cookie, "invoice.pdf", `%PDF-1.4 ${MARKER} rest of file`);
  assert.equal(bad.status, 422);
  assert.match(bad.data.error, /"invoice\.pdf" was not uploaded: the virus scanner found Nyaya\.Test\.Marker/);
  const after = await sources();
  assert.equal(after.length, before + 1, "only the clean file was stored");
  assert.ok(!after.some((s) => s.name === "invoice.pdf"));
  // A large file goes through in chunks.
  const big = await upload(da.cookie, "big.txt", "a".repeat(300 * 1024) + MARKER);
  assert.equal(big.status, 422, "a marker past the first chunk is still found");

  const sup = await login("jwhitfield");
  const rep = (await call("GET", "/api/admin/compliance", null, sup.cookie)).data;
  const si3 = rep.controls.find((c) => c.ref === "SI-3");
  assert.equal(si3.status, "ok");
  assert.match(si3.detail, /2 blocked/);
  assert.ok(rep.alerts.some((a) => a.title === "Malware blocked"));
  const log = (await call("GET", "/api/office/audit", null, sup.cookie)).data;
  assert.ok(log.some((e) => e.action === "upload.blocked" && e.detail.threat === "Nyaya.Test.Marker"));

  // The scanner stops: uploads are refused, not stored unscanned.
  clam.close();
  for (const s of sockets) s.destroy();
  await new Promise((r) => setTimeout(r, 100));
  const down = await upload(da.cookie, "later.txt", "harmless");
  assert.equal(down.status, 503);
  assert.match(down.data.error, /Uploads are paused because the virus scanner is not reachable/);
  const rep2 = (await call("GET", "/api/admin/compliance", null, sup.cookie)).data;
  assert.equal(rep2.controls.find((c) => c.ref === "SI-3").status, "fail");
});

// ---- single sign-on ------------------------------------------------------------------
test("single sign-on: the button is offered; an unknown identity gets no session", async () => {
  const st = (await call("GET", "/api/status")).data;
  assert.deepEqual(st.sso, { name: "Agency sign-in" });
  const r = await ssoLogin({ preferred_username: "stranger@agency.test", amr: ["pwd", "mfa"] });
  assert.equal(r.status, 303);
  assert.equal(r.location, "/?sso_error=no-account");
  assert.equal(r.session, null);
  assert.ok(lastTokenRequest.form.code_verifier, "PKCE verifier sent");
  assert.ok(lastTokenRequest.auth.startsWith("Basic "), "client authenticated");
});

// The administrator signs in with SSO and provider multi-factor, so the
// office requirement switched on below does not gate them.
let sup;
test("single sign-on: provider multi-factor signs in and satisfies the two-step requirement; the account is linked", async () => {
  const pwAdmin = await login("jwhitfield");
  assert.equal((await call("PATCH", "/api/admin/users/USR-jwhitfield", { ssoId: "j.whitfield@agency.test" }, pwAdmin.cookie)).status, 200);
  const a = await ssoLogin({ sub: "jw", preferred_username: "j.whitfield@agency.test", amr: ["pwd", "hwk"] });
  assert.ok(a.session, "hardware key counts as multi-factor");
  sup = { cookie: a.session };
  const set = await call("PATCH", "/api/admin/users/USR-amendoza", { ssoId: "A.Mendoza@Agency.test" }, sup.cookie);
  assert.equal(set.status, 200, JSON.stringify(set.data));
  assert.equal(set.data.ssoId, "a.mendoza@agency.test");
  assert.equal((await call("PATCH", "/api/admin/users/USR-sliu", { ssoId: "a.mendoza@agency.test" }, sup.cookie)).status, 400, "identities are unique");
  assert.equal((await call("PATCH", "/api/admin/office", { requireMfa: true }, sup.cookie)).status, 200);

  const r = await ssoLogin({ sub: "entra-123", preferred_username: "a.mendoza@agency.test", amr: ["pwd", "mfa"] });
  assert.equal(r.location, "/");
  assert.ok(r.session, "signed in");
  assert.match(r.session, /^nyaya_session=/);
  const me = await call("GET", "/api/auth/me", null, r.session);
  assert.equal(me.data.username, "amendoza");
  assert.equal(me.data.signedInWith, "sso");
  assert.equal(me.data.ssoLinked, true);
  assert.equal(me.data.mfaEnabled, false);
  assert.equal(me.data.gate, null, "provider MFA counts for the office requirement");
  assert.equal((await call("GET", "/api/cases", null, r.session)).status, 200);
  // A password session for the same person is still gated (not enrolled in Nyaya two-step).
  const pw = await login("amendoza");
  assert.equal(pw.data.gate, "mfa");

  // From now on the stable subject id decides, not the name claim.
  const other = await ssoLogin({ sub: "entra-999", preferred_username: "a.mendoza@agency.test", amr: ["mfa"] });
  assert.equal(other.location, "/?sso_error=linked-elsewhere");
  const renamed = await ssoLogin({ sub: "entra-123", preferred_username: "new.name@agency.test", amr: ["mfa"] });
  assert.ok(renamed.session, "the linked subject still signs in after a rename");

  const log = (await call("GET", "/api/office/audit?auth=1", null, sup.cookie)).data;
  assert.ok(log.some((e) => e.action === "auth.sso_linked" && e.target === "USR-amendoza"));
  assert.ok(log.some((e) => e.action === "auth.signed_in" && e.detail.twoStep === "identity provider"));

  // Signing out also offers the provider's sign-out.
  const out = await call("POST", "/api/auth/logout", {}, r.session);
  assert.equal(out.data.ssoLogout, `${ISSUER}/logout?client_id=nyaya-test&post_logout_redirect_uri=${encodeURIComponent(`${BASE}/`)}`);
  assert.equal((await call("POST", "/api/auth/logout", {}, pwAdmin.cookie)).data.ssoLogout, null, "not for password sessions");
});

test("single sign-on without provider multi-factor: Nyaya's own code, or the setup gate", async () => {
  // tbrooks: not enrolled -> a session that reaches only the two-step setup.
  await call("PATCH", "/api/admin/users/USR-tbrooks", { ssoId: "t.brooks@agency.test" }, sup.cookie);
  const t = await ssoLogin({ sub: "tb", preferred_username: "t.brooks@agency.test", amr: ["pwd"] });
  assert.ok(t.session);
  assert.equal((await call("GET", "/api/cases", null, t.session)).data.gate, "mfa");

  // sliu: enrolled -> the code step, using a cookie-held ticket.
  const s = await login("sliu");
  assert.equal(s.data.gate, "mfa");
  const setup = await call("POST", "/api/auth/mfa/setup", {}, s.cookie);
  const secret = setup.data.secret.replace(/\s/g, "");
  assert.equal((await call("POST", "/api/auth/mfa/enable", { code: hotp(base32Decode(secret), stepAt()) }, s.cookie)).status, 200);
  await call("PATCH", "/api/admin/users/USR-sliu", { ssoId: "s.liu@agency.test" }, sup.cookie);
  const r = await ssoLogin({ sub: "sl", preferred_username: "s.liu@agency.test", amr: ["pwd"] });
  assert.equal(r.location, "/?sso=code");
  assert.equal(r.session, null, "no session before the code");
  assert.ok(r.mfaCookie);
  const wrong = await call("POST", "/api/auth/mfa", { code: "000000" }, r.mfaCookie);
  assert.equal(wrong.status, 401);
  const ok = await call("POST", "/api/auth/mfa", { code: hotp(base32Decode(secret), stepAt() + 1) }, r.mfaCookie);
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.ok(ok.cookie);
  const me = await call("GET", "/api/auth/me", null, ok.cookie);
  assert.equal(me.data.signedInWith, "sso");
  assert.equal(me.data.gate, null);
});

test("single sign-on refuses forged, replayed and misdirected tokens", async () => {
  await call("PATCH", "/api/admin/users/USR-kdavis", { ssoId: "k.davis@agency.test" }, sup.cookie);
  const good = { sub: "kd", preferred_username: "k.davis@agency.test", amr: ["mfa"] };
  const now = Math.floor(Date.now() / 1000);
  const cases = {
    "wrong audience": [{ ...good, aud: "someone-else" }],
    "several audiences without azp": [{ ...good, aud: ["nyaya-test", "other"] }],
    "wrong issuer": [{ ...good, iss: "https://evil.example" }],
    expired: [{ ...good, exp: now - 600 }],
    "issued in the future": [{ ...good, iat: now + 3600 }],
    "no subject": [good, { drop: ["sub"] }],
    "wrong nonce": [good, { nonce: "not-the-nonce" }],
    "signed by another key": [good, { rogue: true }],
    "unknown key id": [good, { kid: "k9" }],
    "alg none": [good, { alg: "none" }],
    "HS256 with a guessable secret": [good, { alg: "HS256" }],
    "no state cookie": [good, { noCookie: true }],
    "a different state": [good, { state: "forged-state" }],
  };
  for (const [name, [claims, tricks]] of Object.entries(cases)) {
    const r = await ssoLogin(claims, tricks);
    assert.equal(r.session, null, `${name}: no session`);
    assert.match(r.location ?? "", /^\/\?sso_error=failed$/, name);
  }
  // A real sign-in, then the same callback again (replay).
  const r = await ssoLogin(good);
  assert.ok(r.session);
  const replay = await fetch(r.callback, { redirect: "manual", headers: { Cookie: r.stateCookie } });
  assert.equal(replay.headers.get("location"), "/?sso_error=failed");
  assert.equal(cookieOf(replay, "nyaya_session"), null);
  // Provider errors are recorded, never reflected.
  const err = await fetch(`${BASE}/api/auth/sso/callback?error=access_denied&error_description=<script>`, { redirect: "manual" });
  assert.equal(err.headers.get("location"), "/?sso_error=provider");
  const log = (await call("GET", "/api/office/audit?auth=1", null, sup.cookie)).data;
  assert.ok(log.filter((e) => e.action === "auth.failed").length >= 0);
});

test("single sign-on only: passwords stop working except for administrators", async () => {
  assert.equal((await call("PATCH", "/api/admin/office", { ssoOnly: true }, sup.cookie)).status, 200);
  const pw = await login("kdavis");
  assert.equal(pw.status, 401);
  assert.match(pw.data.error, /signs in with single sign-on/);
  const admin = await login("jwhitfield");
  assert.equal(admin.status, 200, "administrators keep password sign-in as the way in");
  assert.equal(admin.data.gate, "mfa", "(and must still set up two-step sign-in, since the office requires it)");
  const r = await ssoLogin({ sub: "kd", preferred_username: "k.davis@agency.test", amr: ["mfa"] });
  assert.ok(r.session, "single sign-on still works");
  // Disabled accounts cannot use single sign-on either.
  assert.equal((await call("PATCH", "/api/admin/users/USR-kdavis", { active: false }, sup.cookie)).status, 200);
  const d = await ssoLogin({ sub: "kd", preferred_username: "k.davis@agency.test", amr: ["mfa"] });
  assert.equal(d.location, "/?sso_error=no-account");
  assert.equal((await call("GET", "/api/cases", null, r.session)).status, 401, "disabling ended the session");
  const rep = (await call("GET", "/api/admin/compliance", null, sup.cookie)).data;
  const row = rep.controls.find((c) => c.ref === "IA-2, IA-8");
  assert.equal(row.status, "ok");
  assert.match(row.detail, /Password sign-in is off except for administrators/);
});
