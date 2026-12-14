// Sign-in, sessions and access control.
//
// - Passwords are stored as scrypt hashes with a per-user salt.
// - A session is a random token in an HttpOnly, SameSite=Strict cookie; only
//   its SHA-256 is stored. Sessions end after 12 hours, or 30 minutes idle
//   (CJIS Security Policy session lock; NYAYA_IDLE_MINUTES can shorten it).
// - Five wrong passwords or two-step codes lock the account for 15 minutes.
// - Two-step sign-in (mfa.js): with it on, a correct password only earns a
//   short-lived ticket; the session starts after the authenticator code.
// - Every request runs with its user in AsyncLocalStorage, so record lookups
//   (need() in index.js) can refuse anything outside the user's office or
//   cases without every route repeating the check.
import crypto from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import * as store from "./store.js";
import * as mfa from "./mfa.js";

export const COOKIE = "nyaya_session";
const ABSOLUTE_MS = 12 * 3600e3;
const IDLE_MINUTES = Math.min(30, Math.max(5, Number(process.env.NYAYA_IDLE_MINUTES) || 30));
export const IDLE_MS = IDLE_MINUTES * 60e3;
const MAX_FAILS = 5;
const LOCK_MS = 15 * 60e3;
export const MIN_PASSWORD = 12;
// Concurrent sessions per person (NIST 800-53 AC-10). 0 = no limit; the CJIS
// profile defaults to 3. A new sign-in ends the oldest sessions beyond it.
export const MAX_SESSIONS = Math.max(0, Math.floor(Number(process.env.NYAYA_MAX_SESSIONS ?? (process.env.NYAYA_COMPLIANCE === "cjis" ? 3 : 0)) || 0));

// Roles that may record attorney decisions (disclosure, final drafts,
// template approval). Set by an office administrator, not by the user.
export const DECIDER = /attorney|dda|prosecutor|supervis|counsel|partner|associate/i;
export const SUPERVISOR = /supervis|chief|head|partner|managing/i;
// Lawyer roles: the people who may run Possible charges and hold licences.
export const isLawyer = (u) => Boolean(u && DECIDER.test(u.role ?? ""));

const STATE_CODE = /^[A-Z]{2}$/;
export function cleanLicenses(list) {
  if (list == null) return [];
  if (!Array.isArray(list)) throw Object.assign(new Error("licenses must be a list of two-letter state codes"), { status: 400, expose: true });
  const out = [...new Set(list.map((x) => String(x).trim().toUpperCase()))];
  const bad = out.filter((x) => !STATE_CODE.test(x) || x === "US");
  if (bad.length) throw Object.assign(new Error(`Not a state code: ${bad.join(", ")}`), { status: 400, expose: true });
  return out.sort();
}

export const als = new AsyncLocalStorage();
export const current = () => als.getStore()?.user ?? null;

// Password hashes. scrypt by default. Under FIPS mode or the CJIS profile,
// PBKDF2-HMAC-SHA256 (a FIPS 140 approved function, NIST SP 800-132; 600,000
// iterations as OWASP recommends): scrypt is not available from a FIPS
// module. Older hashes are replaced with the current kind at the next
// successful sign-in (needsRehash).
const PBKDF2_ITER = Math.max(100000, Number(process.env.NYAYA_PBKDF2_ITERATIONS) || 600000);
export const approvedHashing = () => crypto.getFips() === 1 || process.env.NYAYA_COMPLIANCE === "cjis" || process.env.NYAYA_PASSWORD_HASH === "pbkdf2";

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  if (approvedHashing()) {
    const hash = crypto.pbkdf2Sync(String(pw), salt, PBKDF2_ITER, 32, "sha256");
    return `pbkdf2-sha256$${PBKDF2_ITER}$${salt.toString("hex")}$${hash.toString("hex")}`;
  }
  const hash = crypto.scryptSync(String(pw), salt, 32, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

export function checkPassword(pw, stored) {
  const parts = String(stored ?? "").split("$");
  let got;
  let want;
  try {
    if (parts[0] === "pbkdf2-sha256" && parts.length === 4) {
      const iter = Number(parts[1]);
      if (!Number.isInteger(iter) || iter < 1000 || iter > 10_000_000) return false;
      want = Buffer.from(parts[3], "hex");
      got = crypto.pbkdf2Sync(String(pw), Buffer.from(parts[2], "hex"), iter, want.length || 32, "sha256");
    } else if (parts[0] === "scrypt" && parts.length === 3) {
      want = Buffer.from(parts[2], "hex");
      got = crypto.scryptSync(String(pw), Buffer.from(parts[1], "hex"), 32, { N: 16384, r: 8, p: 1 });
    } else return false;
  } catch {
    // e.g. an scrypt hash on a FIPS-only system: an administrator sets a new password.
    return false;
  }
  return want.length === got.length && crypto.timingSafeEqual(got, want);
}

export function needsRehash(stored) {
  const parts = String(stored ?? "").split("$");
  if (!approvedHashing()) return false;
  return parts[0] !== "pbkdf2-sha256" || Number(parts[1]) < PBKDF2_ITER;
}

// Password rules follow NIST SP 800-63B (which the CJIS Security Policy
// adopts): a minimum length, no composition rules or forced expiry, and a
// check against passwords that are common, predictable or about the person.
// NYAYA_PASSWORD_BLOCKLIST can name a file of further banned passwords (one
// per line), such as a breached-password list.
export const MAX_PASSWORD = 256;
const COMMON = new Set(["password1234", "password12345", "password123456", "passwordpassword", "123456789012", "1234567890123", "12345678901234", "qwertyuiopas", "qwerty123456", "1q2w3e4r5t6y", "1qaz2wsx3edc", "iloveyou1234", "welcome12345", "welcome123456", "letmein12345", "changeme1234", "changeme12345", "administrator", "abcdefghijkl", "abc123abc123", "password123!", "p@ssword1234", "p@ssw0rd1234", "passw0rd1234", "trustno11234", "starwars1234", "football1234", "baseball1234", "monkey123456", "dragon123456", "sunshine1234", "princess1234", "superman1234", "qwertyqwerty", "asdfghjkl123", "zaq12wsxcde3"]);
const WEAK_WORDS = /^(password|passw0rd|p@ssw0rd|p@ssword|welcome|letmein|qwerty|admin|administrator|changeme|iloveyou|sunshine|monkey|dragon|football|baseball|secret|summer|winter|spring|autumn|fall|nyaya|justice|court|prosecutor|attorney|lawyer|police|sheriff|county|district|office)+$/;
let extraBlocklist = null;
function blocklist() {
  if (extraBlocklist) return extraBlocklist;
  extraBlocklist = new Set();
  const f = process.env.NYAYA_PASSWORD_BLOCKLIST;
  if (f) {
    try {
      for (const line of fs.readFileSync(f, "utf8").split(/\r?\n/)) if (line.trim()) extraBlocklist.add(line.trim().toLowerCase());
    } catch (e) {
      console.error(`NYAYA_PASSWORD_BLOCKLIST could not be read: ${e.message}`);
    }
  }
  return extraBlocklist;
}

// `who` (optional): { username, name } of the account, so its password
// cannot simply be the username or name.
export function passwordProblem(pw, who = null) {
  const s = String(pw ?? "");
  if (s.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`;
  if (s.length > MAX_PASSWORD) return `Use at most ${MAX_PASSWORD} characters.`;
  const low = s.toLowerCase();
  if (COMMON.has(low) || blocklist().has(low)) return "That password is too common. Choose a longer phrase that is not a well-known password.";
  if (new Set(low).size < 5) return "That password repeats too few characters. Choose something less predictable.";
  // A common word (allowing @ for a, 0 for o and so on) with only digits or
  // symbols before or after it.
  const core = low.replace(/^[^a-z@$]+/, "").replace(/[^a-z]+$/, "").replace(/@/g, "a").replace(/0/g, "o").replace(/\$/g, "s").replace(/1/g, "i").replace(/3/g, "e");
  if (/^[a-z]+$/.test(core) && WEAK_WORDS.test(core)) return "That password is a common word with numbers or symbols added. Choose a longer phrase.";
  if (/^(0123456789|1234567890|abcdefghij|qwertyuiop)/.test(low)) return "That password is a keyboard or number sequence. Choose something less predictable.";
  for (const part of [who?.username, ...(String(who?.name ?? "").split(/[\s.]+/))]) {
    const p = String(part ?? "").toLowerCase();
    if (p.length >= 3 && low.includes(p)) return "Do not use your username or name in your password.";
  }
  return null;
}

const tokenHash = (t) => crypto.createHash("sha256").update(t).digest("hex");

export function parseCookies(header = "") {
  const safe = (v) => { try { return decodeURIComponent(v); } catch { return v; } }; // a malformed cookie is ignored, not a crash
  return Object.fromEntries(header.split(";").map((p) => p.trim().split("=")).filter(([k]) => k).map(([k, ...v]) => [k, safe(v.join("="))]));
}

export function publicUser(u, session = null) {
  if (!u) return null;
  const office = store.get("offices", u.officeId);
  return { id: u.id, username: u.username, name: u.name, role: u.role, admin: !!u.admin, officeId: u.officeId, office: office ? { id: office.id, name: office.name, demo: !!office.demo, settings: office.settings } : null, mustChangePassword: !!u.mustChangePassword, mfaEnabled: !!u.mfaEnabled, mfaRequired: mfa.requiredFor(office), mfaRecoveryLeft: u.mfaEnabled ? (u.mfaRecovery ?? []).length : null, gate: gateFor(u, session), signedInWith: session?.method ?? null, ssoLinked: !!u.ssoSubject, lawyer: isLawyer(u), licenses: u.licenses ?? [], canDecideDisclosure: DECIDER.test(u.role ?? "") };
}

// extra: { method: "sso", twoStep: "provider" } when the identity provider
// did the multi-factor check.
export function startSession(res, user, req, extra = {}) {
  const token = crypto.randomBytes(32).toString("base64url");
  const now = Date.now();
  store.insert("sessions", { id: tokenHash(token), userId: user.id, createdAt: new Date(now).toISOString(), expiresAt: now + ABSOLUTE_MS, lastSeen: now, ip: req.ip, agent: String(req.get("user-agent") ?? "").slice(0, 200), method: extra.method ?? "password", twoStep: extra.twoStep ?? null });
  // Behind a TLS-terminating proxy set NYAYA_TRUST_PROXY so req.secure is
  // right; NYAYA_SECURE_COOKIES=1 forces Secure cookies regardless.
  const secure = req.secure || process.env.NYAYA_SECURE_COOKIES === "1";
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: "strict", secure, path: "/", maxAge: ABSOLUTE_MS });
  if (MAX_SESSIONS) {
    const mine = store.all("sessions").filter((s) => s.userId === user.id).sort((a, b) => b.lastSeen - a.lastSeen || String(b.createdAt).localeCompare(String(a.createdAt)));
    const extra = mine.slice(MAX_SESSIONS).filter((s) => s.id !== tokenHash(token));
    if (extra.length) {
      const ids = new Set(extra.map((s) => s.id));
      store.remove("sessions", (s) => ids.has(s.id));
      store.audit(`office:${user.officeId}`, { name: user.name, role: user.role }, "auth.sessions_limited", user.id, { ended: extra.length, limit: MAX_SESSIONS });
    }
  }
}

export function endSession(req, res) {
  const t = parseCookies(req.get("cookie"))[COOKIE];
  if (t) store.remove("sessions", (s) => s.id === tokenHash(t));
  res.clearCookie(COOKIE, { path: "/" });
}

// The stored id of the session this request belongs to.
export function sessionIdOf(req) {
  const t = parseCookies(req.get("cookie"))[COOKIE];
  return t ? tokenHash(t) : null;
}

export const sessionLive = (s, now = Date.now()) => now <= s.expiresAt && now - s.lastSeen <= IDLE_MS;

// Every session of this person except the one making the request.
export function endOtherSessions(userId, keepId) {
  store.remove("sessions", (s) => s.userId === userId && s.id !== keepId);
}

export function endAllSessions(userId) {
  store.remove("sessions", (s) => s.userId === userId);
}

function userFromRequest(req) {
  const t = parseCookies(req.get("cookie"))[COOKIE];
  if (!t) return null;
  const s = store.get("sessions", tokenHash(t));
  if (!s) return null;
  const now = Date.now();
  if (now > s.expiresAt || now - s.lastSeen > IDLE_MS) {
    store.remove("sessions", (x) => x.id === s.id);
    return null;
  }
  const u = store.get("users", s.userId);
  if (!u || !u.active) return null;
  // Record activity at most once a minute.
  if (now - s.lastSeen > 60e3) store.update("sessions", s.id, { lastSeen: now });
  return { user: u, session: s };
}

// Wrong passwords, lockout and the audit entry for each attempt.
// A hash of the current kind, so a check for an unknown user costs the same.
let dummyHash = null;
const DUMMY_HASH_OF = () => (dummyHash ??= hashPassword(crypto.randomBytes(16).toString("hex")));

export function attemptLogin(username, password) {
  const u = store.all("users").find((x) => x.username.toLowerCase() === String(username ?? "").trim().toLowerCase());
  const office = u ? `office:${u.officeId}` : "office:unknown";
  const sys = { name: String(username ?? "").slice(0, 80) || "(blank)", role: "sign-in" };
  if (!u || !u.active) {
    // Same work as a real check, so timing does not reveal which usernames exist.
    checkPassword(password, DUMMY_HASH_OF());
    store.audit(office, sys, "auth.failed", u?.id ?? "unknown", { reason: u ? "account disabled" : "unknown user" });
    return { error: "Wrong username or password." };
  }
  if (u.lockedUntil && Date.now() < u.lockedUntil) {
    store.audit(office, { name: u.name, role: u.role }, "auth.failed", u.id, { reason: "account locked" });
    return { error: `Too many failed attempts. Try again after ${new Date(u.lockedUntil).toLocaleTimeString()} or ask an administrator.` };
  }
  // An office that signs in with SSO only: passwords work for administrators
  // alone (with two-step sign-in), as the way in if the provider is down.
  if (!u.admin && store.get("offices", u.officeId)?.settings?.ssoOnly) {
    checkPassword(password, DUMMY_HASH_OF());
    store.audit(office, { name: u.name, role: u.role }, "auth.failed", u.id, { reason: "password sign-in is off (single sign-on only)" });
    return { error: "Your office signs in with single sign-on. Use the single sign-on button." };
  }
  if (!checkPassword(password, u.passwordHash)) return recordFailure(u, "wrong password");
  if (needsRehash(u.passwordHash)) store.update("users", u.id, { passwordHash: hashPassword(password) });
  // With two-step sign-in the password alone does not sign in: a code must
  // follow (finishLogin). Failures so far are kept until the code is right.
  if (u.mfaEnabled) {
    store.audit(office, { name: u.name, role: u.role }, "auth.password_ok", u.id, { next: "two-step code" });
    return { user: u, mfa: true };
  }
  return finishLogin(u, null);
}

// A wrong password or code. MAX_FAILS in a row lock the account.
export function recordFailure(u, reason) {
  const fails = (u.failedLogins ?? 0) + 1;
  const locked = fails >= MAX_FAILS;
  store.update("users", u.id, { failedLogins: locked ? 0 : fails, lockedUntil: locked ? Date.now() + LOCK_MS : null });
  store.audit(`office:${u.officeId}`, { name: u.name, role: u.role }, locked ? "auth.locked" : "auth.failed", u.id, { reason, attempts: fails });
  if (locked) mfa.endTicketsFor(u.id);
  return { error: locked ? "Too many failed attempts. The account is locked for 15 minutes." : reason === "wrong password" ? "Wrong username or password." : "That code is not right. Check your authenticator app and try again." };
}

export function isLocked(u) {
  return !!(u.lockedUntil && Date.now() < u.lockedUntil);
}

// The sign-in succeeded (password, plus a code when two-step is on).
export function finishLogin(u, method) {
  store.update("users", u.id, { failedLogins: 0, lockedUntil: null, lastLoginAt: new Date().toISOString() });
  store.audit(`office:${u.officeId}`, { name: u.name, role: u.role }, "auth.signed_in", u.id, method ? { twoStep: method } : {});
  return { user: u };
}

// What a signed-in person must do before using anything else: replace a
// temporary password, then set up two-step sign-in if the office requires it.
export function gateFor(u, session = null) {
  if (!u) return null;
  // A single sign-on session never used the Nyaya password.
  if (u.mustChangePassword && session?.method !== "sso") return "password";
  // Multi-factor done at the identity provider counts.
  if (!u.mfaEnabled && session?.twoStep !== "provider" && mfa.requiredFor(store.get("offices", u.officeId))) return "mfa";
  return null;
}

// Express middleware: attaches req.user and runs the rest of the request
// with it, so access checks deeper down can see who is asking.
export function sessionMiddleware(req, res, next) {
  const found = userFromRequest(req);
  req.user = found?.user ?? null;
  req.authSession = found?.session ?? null;
  als.run({ user: req.user, method: req.method }, next);
}

// API requests other than reading must carry this header. Browsers cannot
// add it to a cross-site request without a CORS preflight, which this server
// never grants, so it blocks cross-site request forgery alongside the
// SameSite cookie.
export function csrfGuard(req, res, next) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  // Either header proves the request came from Nyaya's own pages (a
  // cross-site form cannot add custom headers).
  if (req.get("x-requested-with") !== "nyaya" && !req.get("x-nyaya-csrf")) return res.status(403).json({ error: "Missing request header." });
  // Belt and braces: a browser says when a request comes from another site.
  if (req.get("sec-fetch-site") === "cross-site") return res.status(403).json({ error: "Cross-site request refused." });
  const origin = req.get("origin");
  if (origin) {
    let host = null;
    try { host = new URL(origin).host; } catch { /* malformed */ }
    if (host !== req.get("host")) return res.status(403).json({ error: "Cross-site request refused." });
  }
  next();
}

// ---------------------------------------------------------------------------
// Access

// "edit", "view" or null for a user and a case.
export function caseAccess(user, c) {
  if (!user || !c) return null;
  if (c.officeId !== user.officeId) return null;
  if (user.admin) return "edit";
  const m = (c.members ?? []).find((x) => x.userId === user.id);
  return m?.access ?? null;
}

const notFound = (what) => Object.assign(new Error(`${what} not found`), { status: 404 });
const forbid = (msg) => Object.assign(new Error(msg), { status: 403 });

// Called for every record a route looks up. Records outside the user's office
// or cases are reported as not found, so their existence is not revealed.
export function checkRecord(collection, rec) {
  const ctx = als.getStore();
  if (!ctx) return; // internal use (seed, startup)
  const u = ctx.user;
  if (!u) throw Object.assign(new Error("Sign in first."), { status: 401 });
  const write = !["GET", "HEAD"].includes(ctx.method);
  if (["office_templates", "precedents"].includes(collection)) {
    if (rec.officeId !== u.officeId) throw notFound(collection);
    return;
  }
  if (["users", "offices", "sessions"].includes(collection)) {
    if ((rec.officeId ?? rec.id) !== u.officeId) throw notFound(collection);
    return;
  }
  const caseId = collection === "cases" ? rec.id : rec.caseId;
  if (collection === "audit" && String(caseId).startsWith("office:")) {
    if (caseId !== `office:${u.officeId}`) throw notFound(collection);
    return;
  }
  const c = store.get("cases", caseId);
  const access = caseAccess(u, c);
  if (!access) throw notFound(collection);
  if (write && access !== "edit") throw forbid("You have view-only access to this case.");
  if (write && c.disposed) throw forbid("This case was disposed of under the retention policy; its content is gone.");
}
