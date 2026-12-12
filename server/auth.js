// Sign-in, sessions, request forgery protection and case access.
//
// - Identity and role come from the server-side user record, never from
//   anything the browser sends, so "I am an attorney" cannot be claimed.
// - Sessions are random tokens in an HttpOnly, SameSite=Strict cookie; only
//   a hash of the token is stored.
// - Every state-changing request must come from this origin and carry the
//   x-nyaya-csrf header (which a cross-site form cannot send).
// - A user sees a case only if they are on its team (or are an administrator).
//
// This is local password sign-in for the pilot. A county deployment would
// put SSO (OIDC/SAML) in front of the same user and session model.
import crypto from "node:crypto";
import * as store from "./store.js";

export const COOKIE = "nyaya_session";
const SESSION_HOURS = 12;

// Demo accounts for the fictional seed cases. Their password comes from
// NYAYA_DEMO_PASSWORD, or the default documented in README.md.
export const DEMO_PASSWORD = process.env.NYAYA_DEMO_PASSWORD || "nyaya-demo";
export const DEMO_USERS = [
  { username: "amendoza", name: "A. Mendoza", role: "Deputy District Attorney", admin: true },
  { username: "jwhitfield", name: "J. Whitfield", role: "Supervising DDA" },
  { username: "sliu", name: "S. Liu", role: "DA Investigator" },
  { username: "tbrooks", name: "T. Brooks", role: "Paralegal" },
  { username: "rokonkwo", name: "R. Okonkwo", role: "Partner", admin: true },
  { username: "mchen", name: "M. Chen", role: "Associate" },
  { username: "dpatel", name: "D. Patel", role: "Paralegal" },
];

export const DECIDER = /attorney|dda|prosecutor|supervis|counsel|partner|associate/i;

const err = (status, message) => Object.assign(new Error(message), { status, expose: true });

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return { salt, hash };
}

function passwordMatches(user, password) {
  if (!user?.password) return false;
  const { hash } = hashPassword(password, user.password.salt);
  const a = Buffer.from(hash, "hex");
  const b = Buffer.from(user.password.hash, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const tokenHash = (t) => crypto.createHash("sha256").update(t).digest("hex");

const usernameOf = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, "");

export function createUser({ username, name, role, password, admin = false }) {
  if (typeof name !== "string" || !name.trim()) throw err(400, "name is required");
  username = typeof username === "string" && username.trim() ? username.trim().toLowerCase() : usernameOf(name);
  if (!/^[a-z0-9._-]{2,40}$/.test(username)) throw err(400, "username may use letters, digits, dot, dash and underscore");
  if (store.all("users").some((u) => u.username === username)) throw err(400, "That username is taken.");
  if (typeof role !== "string" || !role.trim()) throw err(400, "role is required");
  if (typeof password !== "string" || password.length < 8) throw err(400, "password must be at least 8 characters");
  if (store.all("users").some((u) => u.name.toLowerCase() === name.trim().toLowerCase())) throw err(400, "A user with that name already exists.");
  return store.insert("users", { username, name: name.trim(), role: role.trim(), admin: Boolean(admin), password: hashPassword(password), createdAt: new Date().toISOString(), active: true });
}

// Accounts the server needs before anyone can sign in: the demo team, plus
// any listed in NYAYA_BOOTSTRAP_USERS (JSON array, used by the test harness).
export function ensureUsers() {
  const wanted = [...DEMO_USERS.map((u) => ({ ...u, password: DEMO_PASSWORD }))];
  if (process.env.NYAYA_BOOTSTRAP_USERS) {
    try {
      wanted.push(...JSON.parse(process.env.NYAYA_BOOTSTRAP_USERS));
    } catch {
      console.error("NYAYA_BOOTSTRAP_USERS is not valid JSON; ignored.");
    }
  }
  for (const u of wanted) {
    if (!store.all("users").some((x) => x.name.toLowerCase() === u.name.toLowerCase())) createUser(u);
  }
}

export const publicUser = (u) => (u ? { id: u.id, username: u.username, name: u.name, role: u.role, admin: Boolean(u.admin), canDecideDisclosure: DECIDER.test(u.role) } : null);

// Failed sign-ins are rate limited per account.
const failures = new Map();
// Sign in by username or full name (case-insensitive).
export function login(username, password) {
  if (typeof username !== "string" || typeof password !== "string") throw err(400, "username and password are required");
  const key = username.trim().toLowerCase();
  const user = store.all("users").find((u) => u.username === key || u.name.toLowerCase() === key);
  const f = failures.get(key) ?? { n: 0, until: 0 };
  if (f.until > Date.now()) throw err(429, "Too many failed attempts. Wait a minute and try again.");
  if (!user || !user.active || !passwordMatches(user, password)) {
    f.n += 1;
    if (f.n >= 5) Object.assign(f, { n: 0, until: Date.now() + 60_000 });
    failures.set(key, f);
    throw err(401, "Wrong username or password.");
  }
  failures.delete(key);
  const token = crypto.randomBytes(32).toString("base64url");
  const now = Date.now();
  store.insert("sessions", { tokenHash: tokenHash(token), userId: user.id, createdAt: new Date(now).toISOString(), expiresAt: new Date(now + SESSION_HOURS * 3600_000).toISOString() });
  return { token, user };
}

export function logout(token) {
  if (!token) return;
  const h = tokenHash(token);
  store.remove("sessions", (s) => s.tokenHash === h);
}

export function cookieHeader(token, maxAgeSeconds = SESSION_HOURS * 3600) {
  return `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}`;
}

function readCookie(req) {
  const raw = req.get("cookie") || "";
  for (const part of raw.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === COOKIE) return v.join("=");
  }
  return null;
}

export function sessionUser(req) {
  const token = readCookie(req);
  if (!token) return null;
  const h = tokenHash(token);
  const s = store.all("sessions").find((x) => x.tokenHash === h);
  if (!s || new Date(s.expiresAt) < new Date()) return null;
  const u = store.get("users", s.userId);
  return u?.active ? u : null;
}

export const tokenFrom = readCookie;

// Request forgery protection for anything that changes state.
export function csrfGuard(req, res, next) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  const site = req.get("sec-fetch-site");
  if (site && !["same-origin", "none"].includes(site)) return res.status(403).json({ error: "Cross-site request refused." });
  const origin = req.get("origin");
  if (origin) {
    let ok = false;
    try {
      ok = new URL(origin).host === req.get("host");
    } catch {
      ok = false;
    }
    if (!ok) return res.status(403).json({ error: "Cross-site request refused." });
  }
  if (req.get("x-nyaya-csrf") !== "1") return res.status(403).json({ error: "Missing request header x-nyaya-csrf." });
  return next();
}

export function canAccess(user, caseRec) {
  if (!user || !caseRec) return false;
  if (user.admin) return true;
  return (caseRec.team ?? []).some((t) => t.name.toLowerCase() === user.name.toLowerCase());
}

// Which case an /api/<kind>/<id> URL belongs to, for the access check.
const OWNED = { sources: "sources", tables: "tables", threads: "threads", messages: "messages", assertions: "assertions", events: "events", issues: "issues", contradictions: "contradictions", disclosures: "disclosures" };

export function caseIdForPath(parts) {
  const [kind, id, sub] = parts;
  if (kind === "cases") return id ?? null;
  if (kind === "stale") return OWNED[id] ? (store.get(id, sub)?.caseId ?? "__missing__") : null;
  if (OWNED[kind] && id) return store.get(OWNED[kind], id)?.caseId ?? "__missing__";
  return null;
}
