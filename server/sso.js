// Single sign-on with the organisation's identity provider over OpenID
// Connect (Microsoft Entra ID, Okta, Ping, Google Workspace, Login.gov, ADFS,
// Keycloak ...): the authorization code flow with PKCE, state and nonce.
//
//   NYAYA_OIDC_ISSUER          e.g. https://login.microsoftonline.com/<tenant>/v2.0
//   NYAYA_OIDC_CLIENT_ID
//   NYAYA_OIDC_CLIENT_SECRET   (omit for a public client: PKCE only)
//   NYAYA_OIDC_REDIRECT_URI    https://nyaya.agency.gov/api/auth/sso/callback
//   NYAYA_OIDC_NAME            the button label, e.g. "Agency sign-in"
//   NYAYA_OIDC_USER_CLAIM      claim matched to a Nyaya account (default
//                              preferred_username, then email)
//   NYAYA_OIDC_OFFICE          limit SSO to one office (its id)
//   NYAYA_OIDC_MFA_ACR         acr values that count as multi-factor (comma list)
//
// Accounts are still created by an administrator (least privilege): the
// identity provider proves who someone is; Nyaya decides what they may see.
// A person is matched by their "Single sign-on identity" (or username) the
// first time, and from then on by the provider's stable subject id, so a
// reassigned email address cannot take over an account.
//
// The ID token is checked in full: signature against the provider's published
// keys (RS256, PS256, ES256 only, never "none"), issuer, audience, authorized
// party, expiry, issue time and nonce. Multi-factor at the provider (amr
// "mfa", "hwk", "otp", "sc", "swk", or a configured acr) satisfies Nyaya's
// two-step requirement; otherwise Nyaya asks for its own code.
import crypto from "node:crypto";

const SKEW = 120; // seconds of clock difference allowed
const ALGS = { RS256: "rsa", PS256: "pss", ES256: "ec" };
const MFA_AMR = new Set(["mfa", "hwk", "otp", "sc", "swk"]);

export function config() {
  const issuer = process.env.NYAYA_OIDC_ISSUER?.replace(/\/+$/, "");
  const clientId = process.env.NYAYA_OIDC_CLIENT_ID;
  if (!issuer || !clientId) return null;
  return {
    issuer,
    clientId,
    clientSecret: process.env.NYAYA_OIDC_CLIENT_SECRET || null,
    redirectUri: process.env.NYAYA_OIDC_REDIRECT_URI || null,
    name: process.env.NYAYA_OIDC_NAME || "Single sign-on",
    userClaim: process.env.NYAYA_OIDC_USER_CLAIM || null,
    office: process.env.NYAYA_OIDC_OFFICE || null,
    mfaAcr: (process.env.NYAYA_OIDC_MFA_ACR ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    scopes: process.env.NYAYA_OIDC_SCOPES || "openid profile email",
    tokenAuth: process.env.NYAYA_OIDC_TOKEN_AUTH === "post" ? "post" : "basic",
    allowHttp: process.env.NYAYA_OIDC_ALLOW_HTTP === "1", // tests and local trials only
  };
}

export function problems() {
  const c = config();
  if (!c) return [];
  const p = [];
  if (!c.allowHttp && !c.issuer.startsWith("https://")) p.push("NYAYA_OIDC_ISSUER must use https.");
  if (c.redirectUri && !c.allowHttp && !c.redirectUri.startsWith("https://")) p.push("NYAYA_OIDC_REDIRECT_URI must use https.");
  return p;
}

const b64url = (b) => Buffer.from(b).toString("base64url");
const fromB64url = (s) => Buffer.from(String(s), "base64url");

async function getJson(url, init) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(15000), redirect: "error" });
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { throw new Error(`${new URL(url).host} did not return JSON (${res.status})`); }
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}: ${body.error_description ?? body.error ?? ""}`.trim());
  return body;
}

// Discovery and keys, cached; keys are fetched again for an unknown key id
// (the provider rotated them), at most once a minute.
let discovery = null;
let discoveredAt = 0;
let jwks = null;
let jwksAt = 0;

export async function metadata() {
  const c = config();
  if (discovery && Date.now() - discoveredAt < 3600e3) return discovery;
  const d = await getJson(`${c.issuer}/.well-known/openid-configuration`);
  if (String(d.issuer).replace(/\/+$/, "") !== c.issuer) throw new Error("The identity provider's issuer does not match NYAYA_OIDC_ISSUER.");
  for (const k of ["authorization_endpoint", "token_endpoint", "jwks_uri"]) {
    if (typeof d[k] !== "string" || (!c.allowHttp && !d[k].startsWith("https://"))) throw new Error(`The identity provider's ${k} is missing or not https.`);
  }
  discovery = d;
  discoveredAt = Date.now();
  return d;
}

async function keyFor(kid, alg) {
  const find = () => (jwks?.keys ?? []).find((k) => (!kid || k.kid === kid) && (!k.use || k.use === "sig") && (!k.alg || k.alg === alg));
  let jwk = find();
  if (!jwk && Date.now() - jwksAt > 60e3) {
    jwks = await getJson((await metadata()).jwks_uri);
    jwksAt = Date.now();
    jwk = find();
  }
  if (!jwk) throw new Error("The token was signed with a key the identity provider does not publish.");
  const want = ALGS[alg] === "ec" ? "EC" : "RSA";
  if (jwk.kty !== want) throw new Error("The signing key does not match the token's algorithm.");
  return crypto.createPublicKey({ key: jwk, format: "jwk" });
}

export async function verifyIdToken(token, { nonce, now = Date.now() / 1000 } = {}) {
  const c = config();
  const parts = String(token ?? "").split(".");
  if (parts.length !== 3) throw new Error("The identity provider returned a malformed token.");
  let header;
  let claims;
  try {
    header = JSON.parse(fromB64url(parts[0]).toString("utf8"));
    claims = JSON.parse(fromB64url(parts[1]).toString("utf8"));
  } catch {
    throw new Error("The identity provider returned a malformed token.");
  }
  if (!ALGS[header.alg]) throw new Error(`Token algorithm ${String(header.alg).slice(0, 10)} is not accepted.`);
  const key = await keyFor(header.kid, header.alg);
  const data = Buffer.from(`${parts[0]}.${parts[1]}`);
  const sig = fromB64url(parts[2]);
  const kind = ALGS[header.alg];
  const ok = kind === "ec"
    ? crypto.verify("sha256", data, { key, dsaEncoding: "ieee-p1363" }, sig)
    : kind === "pss"
      ? crypto.verify("sha256", data, { key, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 }, sig)
      : crypto.verify("sha256", data, key, sig);
  if (!ok) throw new Error("The token's signature is not valid.");
  if (String(claims.iss).replace(/\/+$/, "") !== c.issuer) throw new Error("The token was issued by a different provider.");
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(c.clientId)) throw new Error("The token is for a different application.");
  if (aud.length > 1 && claims.azp !== c.clientId) throw new Error("The token's authorized party is not Nyaya.");
  if (typeof claims.exp !== "number" || now > claims.exp + SKEW) throw new Error("The token has expired.");
  if (typeof claims.iat !== "number" || claims.iat > now + SKEW) throw new Error("The token's issue time is in the future.");
  if (typeof claims.nbf === "number" && claims.nbf > now + SKEW) throw new Error("The token is not valid yet.");
  if (!nonce || claims.nonce !== nonce) throw new Error("The token does not belong to this sign-in.");
  if (typeof claims.sub !== "string" || !claims.sub) throw new Error("The token has no subject.");
  return claims;
}

export function providerMfa(claims) {
  const c = config();
  const amr = Array.isArray(claims.amr) ? claims.amr.map(String) : [];
  return amr.some((a) => MFA_AMR.has(a)) || (claims.acr != null && c.mfaAcr.includes(String(claims.acr)));
}

// Pending sign-ins: state -> { nonce, verifier, at }. Ten minutes, in memory.
const pending = new Map();
const TTL = 10 * 60e3;

export async function begin(redirectUri) {
  const c = config();
  const md = await metadata();
  for (const [k, v] of pending) if (Date.now() - v.at > TTL) pending.delete(k);
  if (pending.size > 5000) pending.clear();
  const state = b64url(crypto.randomBytes(24));
  const nonce = b64url(crypto.randomBytes(24));
  const verifier = b64url(crypto.randomBytes(32));
  pending.set(state, { nonce, verifier, redirectUri, at: Date.now() });
  const u = new URL(md.authorization_endpoint);
  u.search = new URLSearchParams({
    response_type: "code",
    client_id: c.clientId,
    redirect_uri: redirectUri,
    scope: c.scopes,
    state,
    nonce,
    code_challenge: b64url(crypto.createHash("sha256").update(verifier).digest()),
    code_challenge_method: "S256",
  }).toString();
  return { url: u.toString(), state };
}

// The provider sent the browser back: exchange the code and check the token.
export async function finish({ state, code, cookieState }) {
  const c = config();
  const p = typeof state === "string" ? pending.get(state) : null;
  if (typeof state === "string") pending.delete(state); // one use
  if (!p || Date.now() - p.at > TTL) throw new Error("This sign-in has expired. Start again.");
  if (!cookieState || cookieState.length !== state.length || !crypto.timingSafeEqual(Buffer.from(cookieState), Buffer.from(state))) throw new Error("This sign-in was started in a different browser.");
  if (typeof code !== "string" || !code) throw new Error("The identity provider did not return a code.");
  const md = await metadata();
  const body = new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: p.redirectUri, code_verifier: p.verifier, client_id: c.clientId });
  const headers = { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" };
  if (c.clientSecret && c.tokenAuth === "basic") headers.Authorization = `Basic ${Buffer.from(`${encodeURIComponent(c.clientId)}:${encodeURIComponent(c.clientSecret)}`).toString("base64")}`;
  if (c.clientSecret && c.tokenAuth === "post") body.set("client_secret", c.clientSecret);
  const tokens = await getJson(md.token_endpoint, { method: "POST", headers, body });
  const claims = await verifyIdToken(tokens.id_token, { nonce: p.nonce });
  return { claims, mfa: providerMfa(claims) };
}

// The Nyaya account for these claims, or a reason why there is none.
export function matchUser(claims, users) {
  const c = config();
  const subject = `${c.issuer}|${claims.sub}`;
  const linked = users.find((u) => u.ssoSubject === subject);
  if (linked) return { user: linked, subject };
  const raw = c.userClaim ? claims[c.userClaim] : (claims.preferred_username ?? claims.email);
  const value = String(raw ?? "").trim().toLowerCase();
  if (!value) return { error: "no-identity" };
  const found = users.filter((u) => (u.ssoId ? u.ssoId.toLowerCase() === value : u.username.toLowerCase() === value));
  if (found.length !== 1) return { error: found.length ? "ambiguous" : "no-account" };
  if (found[0].ssoSubject && found[0].ssoSubject !== subject) return { error: "linked-elsewhere" };
  return { user: found[0], subject, link: true };
}

export async function logoutUrl(postLogout) {
  try {
    const md = await metadata();
    if (!md.end_session_endpoint) return null;
    const u = new URL(md.end_session_endpoint);
    u.searchParams.set("client_id", config().clientId);
    if (postLogout) u.searchParams.set("post_logout_redirect_uri", postLogout);
    return u.toString();
  } catch {
    return null;
  }
}

// For tests: forget cached discovery and keys.
export function resetCache() { discovery = null; jwks = null; discoveredAt = 0; jwksAt = 0; pending.clear(); }
