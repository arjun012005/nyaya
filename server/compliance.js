// Government compliance controls (CJIS Security Policy, NIST SP 800-53
// moderate) that are not part of sign-in itself:
//
//   - the CJIS profile (NYAYA_COMPLIANCE=cjis), which refuses to start the
//     server while a mandatory control is missing;
//   - HTTPS settings (TLS 1.2 or later, approved cipher suites);
//   - the gate on outside services (Claude, hosted transcription);
//   - audit forwarding to a SIEM (syslog) or a write-once file, with a
//     cursor so nothing is lost while the destination is down;
//   - security alerts (lockouts, bursts of failed sign-ins, two-step resets,
//     forwarding and backup failures, a broken audit chain);
//   - disabling accounts after a period without sign-in;
//   - the access review export and its yearly attestation;
//   - scheduled, verified, encrypted backups;
//   - the compliance report on the administration page.
//
// docs/compliance-implementation-plan.md explains each control and the
// organisational steps that software cannot do.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import net from "node:net";
import tls from "node:tls";
import dgram from "node:dgram";
import crypto from "node:crypto";
import * as store from "./store.js";
import * as auth from "./auth.js";
import * as mfa from "./mfa.js";
import { FIPS_ERROR } from "./env.js";
import { credentialsPresent } from "./ai.js";
import * as scan from "./scan.js";
import * as sso from "./sso.js";

export const PROFILE = process.env.NYAYA_COMPLIANCE === "cjis" ? "cjis" : null;
const SYSTEM = { name: "Nyaya", role: "system" };
// Windows paths are case-insensitive, so C:\Data and c:\data are the same folder.
const fold = (p) => (process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p));
const within = (file, dir) => fold(file).startsWith(fold(dir) + path.sep);

// ---------------------------------------------------------------------------
// HTTPS

// TLS 1.2+ with AES-GCM suites only (FIPS approved; NIST SP 800-52 Rev. 2).
export const TLS_CIPHERS = [
  "TLS_AES_256_GCM_SHA384", "TLS_AES_128_GCM_SHA256",
  "ECDHE-ECDSA-AES256-GCM-SHA384", "ECDHE-RSA-AES256-GCM-SHA384",
  "ECDHE-ECDSA-AES128-GCM-SHA256", "ECDHE-RSA-AES128-GCM-SHA256",
].join(":");

export function tlsConfigured() {
  return !!(process.env.NYAYA_TLS_CERT && process.env.NYAYA_TLS_KEY);
}

export function tlsOptions() {
  if (!tlsConfigured()) return null;
  return {
    cert: fs.readFileSync(path.resolve(process.env.NYAYA_TLS_CERT)),
    key: fs.readFileSync(path.resolve(process.env.NYAYA_TLS_KEY)),
    ...(process.env.NYAYA_TLS_CA ? { ca: fs.readFileSync(path.resolve(process.env.NYAYA_TLS_CA)) } : {}),
    minVersion: "TLSv1.2",
    ciphers: TLS_CIPHERS,
    honorCipherOrder: true,
  };
}

// HTTPS is handled by a proxy in front of Nyaya (a load balancer or reverse proxy).
const proxyTls = () => !!process.env.NYAYA_TRUST_PROXY && process.env.NYAYA_SECURE_COOKIES === "1";

// ---------------------------------------------------------------------------
// The CJIS profile: what must be in place before the server starts.

export function startupProblems() {
  if (PROFILE !== "cjis") return [];
  const p = [];
  if (crypto.getFips() !== 1) p.push(FIPS_ERROR ?? "FIPS 140 mode is off. Run Node.js with a FIPS-validated OpenSSL provider and NYAYA_FIPS=1.");
  if (!tlsConfigured() && !proxyTls()) p.push("HTTPS is not set up. Set NYAYA_TLS_CERT and NYAYA_TLS_KEY, or run behind a TLS proxy with NYAYA_TRUST_PROXY and NYAYA_SECURE_COOKIES=1.");
  if (tlsConfigured()) for (const k of ["NYAYA_TLS_CERT", "NYAYA_TLS_KEY"]) if (!fs.existsSync(path.resolve(process.env[k]))) p.push(`${k} points to a file that does not exist.`);
  const key = store.keyLocation();
  if (!key.external) p.push(key.problem ?? "The data key is in the data folder. Use NYAYA_DATA_KEY_COMMAND (a key manager or HSM) or NYAYA_DATA_KEY_FILE outside the data folder.");
  if (!forwardTargets().length) p.push("Audit forwarding is not set up. Set NYAYA_SYSLOG (your SIEM) and/or NYAYA_AUDIT_EXPORT_FILE (write-once storage outside the data folder).");
  const file = process.env.NYAYA_AUDIT_EXPORT_FILE;
  if (file && within(file, store.DATA_DIR)) p.push("NYAYA_AUDIT_EXPORT_FILE must be outside the data folder.");
  const backups = process.env.NYAYA_BACKUP_DIR;
  if (!backups) p.push("Backups are not set up. Set NYAYA_BACKUP_DIR to a folder outside the data folder (ideally another disk or site).");
  else if (within(backups, store.DATA_DIR) || fold(backups) === fold(store.DATA_DIR)) p.push("NYAYA_BACKUP_DIR must be outside the data folder.");
  if (process.env.NYAYA_REQUIRE_MFA !== "1") p.push("Two-step sign-in must be required (NYAYA_REQUIRE_MFA=1).");
  if (!scan.scanner()) p.push("Virus scanning of uploads is not set up. Set NYAYA_CLAMAV (a ClamAV daemon) or NYAYA_SCAN_COMMAND.");
  const idle = Number(process.env.NYAYA_IDLE_MINUTES || 30);
  if (idle > 30) p.push("NYAYA_IDLE_MINUTES must be 30 or less.");
  p.push(...sso.problems());
  return p;
}

// ---------------------------------------------------------------------------
// Outside services (Claude, hosted transcription). Under the CJIS profile
// they are off unless the agency has confirmed the provider is covered by a
// CJIS Security Addendum (NYAYA_OUTSIDE_SERVICES_APPROVED=1). An office can
// also switch them off for itself.

const PRIVATE_HOST = /^(localhost|127\.\d+\.\d+\.\d+|::1|\[::1\]|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|[^.]+|.+\.(local|internal|lan|corp))$/i;

export function isInternalHost(host) {
  const h = String(host ?? "").replace(/:\d+$/, "").toLowerCase();
  const extra = (process.env.NYAYA_INTERNAL_HOSTS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  return PRIVATE_HOST.test(h) || extra.some((x) => h === x || h.endsWith(`.${x}`));
}

export function outsideServicesAllowed(host = null) {
  if (host && isInternalHost(host)) return { allowed: true };
  if (PROFILE === "cjis" && process.env.NYAYA_OUTSIDE_SERVICES_APPROVED !== "1") {
    return { allowed: false, reason: "Outside services are off under the CJIS profile until the agency confirms a CJIS Security Addendum with the provider (NYAYA_OUTSIDE_SERVICES_APPROVED=1)." };
  }
  const u = auth.current();
  const office = u ? store.get("offices", u.officeId) : null;
  if (office?.settings?.outsideServices === false) return { allowed: false, reason: "Your office has switched off outside AI and transcription services." };
  return { allowed: true };
}

// ---------------------------------------------------------------------------
// Audit forwarding

function forwardTargets() {
  const t = [];
  if (process.env.NYAYA_AUDIT_EXPORT_FILE) t.push({ kind: "file", name: "file", file: path.resolve(process.env.NYAYA_AUDIT_EXPORT_FILE) });
  if (process.env.NYAYA_SYSLOG) {
    let u = null;
    try { u = new URL(process.env.NYAYA_SYSLOG); } catch { /* reported below */ }
    if (u && ["tcp:", "tls:", "udp:"].includes(u.protocol) && u.hostname) t.push({ kind: "syslog", name: "syslog", proto: u.protocol.slice(0, -1), host: u.hostname, port: Number(u.port) || (u.protocol === "tls:" ? 6514 : 514) });
    else t.push({ kind: "invalid", name: "syslog", problem: "NYAYA_SYSLOG must look like tls://host:6514, tcp://host:514 or udp://host:514." });
  }
  return t;
}

const forwardState = {}; // name -> { lastAt, lastError, failingSince }

// RFC 5424 message; facility 13 (log audit). Warnings for failures and alerts.
function syslogLine(e) {
  const warn = /failed|locked|alert|disabled|reset|disposed|broken/.test(e.action) || e.detail?.twoStepReset;
  const pri = 13 * 8 + (warn ? 4 : 6);
  const json = JSON.stringify({ seq: e.seq, id: e.id, at: e.at, scope: e.caseId, actor: e.actor, role: e.role, action: e.action, target: e.target, detail: e.detail, hash: e.hash });
  const line = `<${pri}>1 ${e.at} ${os.hostname()} nyaya ${process.pid} ${e.action.replace(/[^\w.-]/g, "_").slice(0, 32)} - `;
  // A UDP datagram cannot carry more than about 64 KB; an entry with a very
  // large detail would fail forever and hold up everything after it. Such
  // entries are sent without the detail (the full entry stays in Nyaya and
  // is found by its id and hash).
  if (Buffer.byteLength(line + json) > SYSLOG_MAX) {
    return line + JSON.stringify({ seq: e.seq, id: e.id, at: e.at, scope: e.caseId, actor: e.actor, role: e.role, action: e.action, target: e.target, detail: { truncated: true, note: "Detail too large for syslog; see the entry in Nyaya." }, hash: e.hash });
  }
  return line + json;
}
const SYSLOG_MAX = 60000;

let syslogSocket = null;
function syslogSend(t, lines) {
  if (t.proto === "udp") {
    const s = dgram.createSocket(t.host.includes(":") ? "udp6" : "udp4");
    return Promise.all(lines.map((l) => new Promise((resolve, reject) => s.send(Buffer.from(l), t.port, t.host, (err) => (err ? reject(err) : resolve())))))
      .finally(() => s.close());
  }
  return new Promise((resolve, reject) => {
    const write = () => {
      // Octet-counting framing (RFC 6587 / RFC 5425).
      const payload = lines.map((l) => `${Buffer.byteLength(l)} ${l}`).join("");
      syslogSocket.write(payload, (err) => (err ? reject(err) : resolve()));
    };
    if (syslogSocket && !syslogSocket.destroyed) return write();
    const onError = (err) => { syslogSocket?.destroy(); syslogSocket = null; reject(err); };
    const opts = { host: t.host, port: t.port, timeout: 10000 };
    syslogSocket = t.proto === "tls"
      ? tls.connect({ ...opts, servername: net.isIP(t.host) ? undefined : t.host, minVersion: "TLSv1.2", ...(process.env.NYAYA_SYSLOG_CA ? { ca: fs.readFileSync(path.resolve(process.env.NYAYA_SYSLOG_CA)) } : {}) }, write)
      : net.connect(opts, write);
    syslogSocket.once("error", onError);
    syslogSocket.once("timeout", () => onError(new Error("syslog connection timed out")));
    syslogSocket.on("close", () => { syslogSocket = null; });
  });
}

let pumping = false;
let pumpAgain = false;
let retryTimer = null;

export async function pumpAudit() {
  if (pumping) { pumpAgain = true; return; }
  pumping = true;
  try {
    do {
      pumpAgain = false;
      for (const t of forwardTargets()) {
        if (t.kind === "invalid") { forwardState[t.name] = { ...forwardState[t.name], lastError: t.problem }; continue; }
        const key = `auditForwarded:${t.name}`;
        for (;;) {
          const log = store.all("audit");
          let cursor = store.getMeta(key) ?? 0;
          if (cursor > (log.at(-1)?.seq ?? 0)) { cursor = 0; store.setMeta(key, 0); } // the log was reset (demo)
          const batch = log.filter((e) => e.seq > cursor).slice(0, 500);
          if (!batch.length) break;
          try {
            if (t.kind === "file") {
              fs.mkdirSync(path.dirname(t.file), { recursive: true });
              fs.appendFileSync(t.file, batch.map((e) => `${JSON.stringify(e)}\n`).join(""));
            } else await syslogSend(t, batch.map(syslogLine));
          } catch (err) {
            const st = forwardState[t.name] ?? {};
            const firstFailure = !st.failingSince;
            forwardState[t.name] = { ...st, lastError: err.message, failingSince: st.failingSince ?? new Date().toISOString() };
            if (firstFailure) alert("system", "Audit forwarding failed", `${t.name}: ${err.message}. Entries are kept and sent when it works again.`, { destination: t.name });
            clearTimeout(retryTimer);
            retryTimer = setTimeout(pumpAudit, 30000);
            retryTimer.unref();
            break;
          }
          store.setMeta(key, batch.at(-1).seq);
          const was = forwardState[t.name];
          forwardState[t.name] = { lastAt: new Date().toISOString(), lastError: null, failingSince: null };
          if (was?.failingSince) alert("system", "Audit forwarding working again", `${t.name} caught up.`, { destination: t.name });
        }
      }
    } while (pumpAgain);
  } finally {
    pumping = false;
  }
}

export function forwardingStatus() {
  const log = store.all("audit");
  const max = log.at(-1)?.seq ?? 0;
  return forwardTargets().map((t) => ({
    destination: t.kind === "file" ? `file ${path.basename(t.file)}` : t.kind === "syslog" ? `syslog ${t.proto}://${t.host}:${t.port}` : "syslog (invalid setting)",
    behind: t.kind === "invalid" ? null : Math.max(0, max - (store.getMeta(`auditForwarded:${t.name}`) ?? 0)),
    ...forwardState[t.name],
    ...(t.problem ? { lastError: t.problem } : {}),
  }));
}

// ---------------------------------------------------------------------------
// Security alerts (NIST AU-6, SI-4). Each alert is an audit entry
// ("security.alert", forwarded with the rest) and, if set, a POST to
// NYAYA_ALERT_WEBHOOK (e.g. the security team's chat or incident tool).

export function alert(scope, title, message, detail = {}) {
  const e = store.audit(scope, SYSTEM, "security.alert", detail.target ?? scope, { title, message, ...detail });
  const url = process.env.NYAYA_ALERT_WEBHOOK;
  if (url) {
    const headers = { "Content-Type": "application/json", ...(process.env.NYAYA_ALERT_WEBHOOK_TOKEN ? { Authorization: `Bearer ${process.env.NYAYA_ALERT_WEBHOOK_TOKEN}` } : {}) };
    fetch(url, { method: "POST", headers, body: JSON.stringify({ source: "nyaya", host: os.hostname(), at: e.at, scope, title, message, detail }), signal: AbortSignal.timeout(10000) })
      .catch((err) => console.error("alert webhook failed:", err.message));
  }
  return e;
}

const recentFailures = new Map(); // scope -> [times]
const burstAlerted = new Map(); // scope -> time
function watch(e) {
  if (e.action === "security.alert") return;
  const who = `${e.actor} (${e.target})`;
  if (e.action === "auth.locked") alert(e.caseId, "Account locked", `${who} was locked after ${e.detail?.attempts ?? "repeated"} failed attempts (${e.detail?.reason ?? ""}).`, { target: e.target });
  else if (e.action === "auth.mfa_disabled") alert(e.caseId, "Two-step sign-in turned off", `${who} turned off two-step sign-in.`, { target: e.target });
  else if (e.action === "user.updated" && e.detail?.twoStepReset) alert(e.caseId, "Two-step sign-in reset", `${e.actor} reset two-step sign-in for ${e.target}.`, { target: e.target });
  else if ((e.action === "user.updated" && e.detail?.after?.admin === true && e.detail?.before?.admin !== true) || (e.action === "user.created" && e.detail?.admin)) alert(e.caseId, "Administrator added", `${e.actor} made ${e.target} an administrator.`, { target: e.target });
  else if (e.action === "office.settings_changed" && e.detail?.after?.requireMfa === false && e.detail?.before?.requireMfa !== false) alert(e.caseId, "Two-step requirement removed", `${e.actor} stopped requiring two-step sign-in for the office.`);
  if (e.action === "auth.failed") {
    const now = Date.now();
    const windowMs = 10 * 60e3;
    const list = (recentFailures.get(e.caseId) ?? []).filter((t) => now - t < windowMs);
    list.push(now);
    recentFailures.set(e.caseId, list);
    const limit = Number(process.env.NYAYA_ALERT_FAILED_SIGNINS) || 10;
    if (list.length >= limit && now - (burstAlerted.get(e.caseId) ?? 0) > windowMs) {
      burstAlerted.set(e.caseId, now);
      alert(e.caseId, "Many failed sign-ins", `${list.length} failed sign-ins in 10 minutes. This can mean someone is guessing passwords.`);
    }
  }
}

// ---------------------------------------------------------------------------
// Accounts unused for NYAYA_INACTIVE_DAYS (default 90) are disabled
// (NIST AC-2(3)). The last active administrator of an office is kept, and
// shown on the compliance report instead. Demo offices are left alone.

export const INACTIVE_DAYS = Math.max(1, Number(process.env.NYAYA_INACTIVE_DAYS) || 90);

export function disableInactive(now = Date.now()) {
  const out = { disabled: [], kept: [] };
  for (const office of store.all("offices").filter((o) => !o.demo)) {
    const users = store.all("users").filter((u) => u.officeId === office.id && u.active);
    let admins = users.filter((u) => u.admin).length;
    for (const u of users) {
      // The most recent of: last sign-in, re-enabled by an administrator, created.
      const times = [u.lastLoginAt, u.reactivatedAt, u.createdAt].map((t) => Date.parse(t ?? "")).filter(Number.isFinite);
      const last = times.length ? Math.max(...times) : NaN;
      if (!Number.isFinite(last)) { store.update("users", u.id, { createdAt: new Date(now).toISOString() }); continue; }
      if (now - last < INACTIVE_DAYS * 86400e3) continue;
      if (u.admin && admins <= 1) { out.kept.push(u.id); continue; }
      store.update("users", u.id, { active: false, disabledReason: "inactive", disabledAt: new Date(now).toISOString() });
      store.remove("sessions", (s) => s.userId === u.id);
      mfa.endTicketsFor(u.id);
      if (u.admin) admins -= 1;
      store.audit(`office:${office.id}`, SYSTEM, "user.disabled_inactive", u.id, { days: INACTIVE_DAYS, lastSignIn: u.lastLoginAt ?? null });
      out.disabled.push(u.id);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Access review (NIST AC-2(j); CJIS: at least yearly).

const csvCell = (v) => {
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // no formulas in spreadsheets
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function accessReviewCsv(officeId) {
  const cases = store.all("cases").filter((c) => c.officeId === officeId);
  const rows = [["Username", "Name", "Role", "Administrator", "Active", "Two-step", "Last sign-in", "Created", "Cases (access)"]];
  for (const u of store.all("users").filter((x) => x.officeId === officeId)) {
    const access = cases.map((c) => [c, auth.caseAccess(u, c)]).filter(([, a]) => a).map(([c, a]) => `${c.caseNumber ?? c.id} (${a})`).join("; ");
    rows.push([u.username, u.name, u.role, u.admin ? "yes" : "no", u.active ? "yes" : `no${u.disabledReason ? ` (${u.disabledReason})` : ""}`, u.mfaEnabled ? "on" : "off", u.lastLoginAt ?? "never", u.createdAt ?? "", access]);
  }
  return rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

// ---------------------------------------------------------------------------
// Backups (NIST CP-9): a full encrypted copy every NYAYA_BACKUP_HOURS (default
// 24) into NYAYA_BACKUP_DIR, checked by decrypting everything in the copy,
// keeping the newest NYAYA_BACKUP_KEEP (default 30).

let backupRunning = false;
export async function runBackup(reason = "scheduled", by = SYSTEM) {
  const root = process.env.NYAYA_BACKUP_DIR;
  if (!root) throw Object.assign(new Error("Backups are not set up (NYAYA_BACKUP_DIR)."), { status: 400, expose: true });
  if (backupRunning) throw Object.assign(new Error("A backup is already running."), { status: 409, expose: true });
  backupRunning = true;
  const dir = path.join(path.resolve(root), `nyaya-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  try {
    const manifest = store.fullBackup(dir);
    const check = store.verifyBackup(dir);
    const keep = Math.max(1, Number(process.env.NYAYA_BACKUP_KEEP) || 30);
    const old = fs.readdirSync(path.resolve(root)).filter((f) => /^nyaya-\d{4}-/.test(f)).sort().slice(0, -keep);
    for (const f of old) fs.rmSync(path.join(path.resolve(root), f), { recursive: true, force: true });
    const result = { at: manifest.at, folder: path.basename(dir), records: check.records, files: check.files, verified: true, reason };
    store.setMeta("lastBackup", result);
    store.setMeta("lastBackupError", null);
    store.audit("system", by, "backup.completed", path.basename(dir), result);
    return result;
  } catch (err) {
    store.setMeta("lastBackupError", { at: new Date().toISOString(), error: err.message });
    alert("system", "Backup failed", err.message);
    throw err;
  } finally {
    backupRunning = false;
  }
}

// ---------------------------------------------------------------------------
// Scheduled work

let started = false;
export function start() {
  if (started) return;
  started = true;
  store.onAudit((e) => { watch(e); if (forwardTargets().length) setImmediate(pumpAudit); });
  if (forwardTargets().length) setImmediate(pumpAudit);
  const hourly = setInterval(() => {
    try { disableInactive(); } catch (err) { console.error("inactive-account check failed:", err.message); }
    const v = store.verifyAudit();
    if (!v.ok && store.getMeta("auditBrokenAlerted") !== v.problem) {
      store.setMeta("auditBrokenAlerted", v.problem);
      alert("system", "Audit log check failed", v.problem ?? "The audit chain does not verify.");
    }
    if (forwardTargets().length) pumpAudit();
  }, 3600e3);
  hourly.unref();
  setTimeout(() => { try { disableInactive(); } catch (err) { console.error(err.message); } }, 5000).unref();
  const hours = Number(process.env.NYAYA_BACKUP_HOURS ?? 24);
  if (process.env.NYAYA_BACKUP_DIR && hours > 0) {
    const due = () => {
      const last = Date.parse(store.getMeta("lastBackup")?.at ?? "");
      if (!Number.isFinite(last) || Date.now() - last >= hours * 3600e3) runBackup().catch((err) => console.error("backup failed:", err.message));
    };
    setTimeout(due, 60e3).unref();
    setInterval(due, Math.min(hours * 3600e3, 3600e3)).unref();
  }
}

// ---------------------------------------------------------------------------
// The compliance report for an office's administrators.

export function report(officeId) {
  const office = store.get("offices", officeId);
  const users = store.all("users").filter((u) => u.officeId === officeId && u.active);
  const c = [];
  const add = (ref, area, control, status, detail) => c.push({ ref, area, control, status, detail });

  const mfaReq = mfa.requiredFor(office);
  const noMfa = users.filter((u) => !u.mfaEnabled).length;
  add("IA-2(1)(2)", "Sign-in", "Two-step sign-in", mfaReq ? (noMfa ? "warn" : "ok") : "fail",
    mfaReq ? (noMfa ? `Required. ${noMfa} active account${noMfa === 1 ? " has" : "s have"} not set it up yet (they must at next sign-in).` : `Required${mfa.forcedByServer() ? " by the server" : ""}; every active account uses it.`) : "Not required for this office. Turn it on under Office rules.");
  const ssoConf = sso.config();
  let ssoHost = null;
  try { ssoHost = ssoConf ? new URL(ssoConf.issuer).host : null; } catch { /* reported below */ }
  add("IA-2, IA-8", "Sign-in", "Single sign-on with the organisation's identity provider", ssoConf ? (ssoHost ? "ok" : "fail") : "warn",
    ssoConf && !ssoHost ? "NYAYA_OIDC_ISSUER is not a valid URL (it should look like https://login.example.gov/realm)." : ssoConf ? `${ssoConf.name} (${ssoHost}).${office?.settings?.ssoOnly ? " Password sign-in is off except for administrators." : " Password sign-in is still allowed; Office rules can turn it off."}` : "Not set up. Connect the agency's identity provider (NYAYA_OIDC_ISSUER, NYAYA_OIDC_CLIENT_ID) for central accounts and phishing-resistant sign-in.");
  add("AC-7", "Sign-in", "Lockout after failed attempts", "ok", "5 failed passwords or codes lock an account for 15 minutes.");
  add("AC-11, AC-12", "Sign-in", "Session lock and end", auth.IDLE_MS <= 30 * 60e3 ? "ok" : "fail", `Signed out after ${auth.IDLE_MS / 60e3} minutes idle; 12 hours at most.`);
  add("AC-10", "Sign-in", "Concurrent session limit", auth.MAX_SESSIONS ? "ok" : "warn", auth.MAX_SESSIONS ? `At most ${auth.MAX_SESSIONS} sessions per person; a new sign-in ends the oldest.` : "No limit. Set NYAYA_MAX_SESSIONS (the CJIS profile uses 3). Administrators can still see and end sessions.");
  add("AC-8", "Sign-in", "System use notification", process.env.NYAYA_SIGNIN_NOTICE ? "ok" : "warn", process.env.NYAYA_SIGNIN_NOTICE ? "Agency wording (NYAYA_SIGNIN_NOTICE)." : "Default wording. Replace with the agency's approved text (NYAYA_SIGNIN_NOTICE).");
  const legacy = users.filter((u) => auth.needsRehash(u.passwordHash)).length;
  add("IA-5", "Sign-in", "Password rules and storage", process.env.NYAYA_PASSWORD_BLOCKLIST ? (legacy ? "warn" : "ok") : "warn",
    `${auth.approvedHashing() ? "PBKDF2-SHA256 (FIPS approved)" : "scrypt"}; 12+ characters, screened. ${process.env.NYAYA_PASSWORD_BLOCKLIST ? "Breached-password list in use." : "Add a breached-password list (NYAYA_PASSWORD_BLOCKLIST)."}${legacy ? ` ${legacy} password${legacy === 1 ? "" : "s"} upgrade at next sign-in.` : ""}`);
  add("AC-2(3)", "Accounts", "Disable inactive accounts", "ok", `Accounts unused for ${INACTIVE_DAYS} days are disabled automatically${office?.demo ? " (not in demo offices)" : ""}.`);
  const review = office?.accessReview;
  const reviewAge = review ? (Date.now() - Date.parse(review.at)) / 86400e3 : Infinity;
  add("AC-2(j)", "Accounts", "Access review", reviewAge <= 365 ? "ok" : "warn", review ? `Last confirmed ${review.at.slice(0, 10)} by ${review.by}.${reviewAge > 365 ? " Over a year ago." : ""}` : "Not done yet. Download the list, check it, then confirm.");
  const tlsState = tlsConfigured() ? "Nyaya serves HTTPS itself (TLS 1.2+)." : proxyTls() ? "HTTPS at the proxy in front of Nyaya." : null;
  add("SC-8", "Encryption", "HTTPS for every connection", tlsState ? "ok" : "fail", tlsState ?? "Plain HTTP. Set NYAYA_TLS_CERT and NYAYA_TLS_KEY, or put Nyaya behind a TLS proxy.");
  add("SC-13", "Encryption", "FIPS 140 validated cryptography", crypto.getFips() === 1 ? "ok" : "fail", crypto.getFips() === 1 ? "FIPS mode is on." : (FIPS_ERROR ?? "FIPS mode is off (NYAYA_FIPS=1 with a FIPS-validated OpenSSL)."));
  const key = store.keyLocation();
  add("SC-12", "Encryption", "Key held outside the data", key.external ? "ok" : "fail", key.external ? `Key from: ${key.source}.` : (key.problem ?? "The key is in the data folder. Use a key manager (NYAYA_DATA_KEY_COMMAND)."));
  add("SC-28", "Encryption", "Encryption at rest", "ok", "AES-256-GCM for every record and file.");
  const fw = forwardingStatus();
  const fwBad = fw.find((f) => f.lastError);
  add("AU-4, AU-9(2), AU-11", "Audit", "Audit log copied off the system", !fw.length ? "fail" : fwBad ? "fail" : fw.some((f) => f.behind > 100) ? "warn" : "ok",
    !fw.length ? "Not set up. Set NYAYA_SYSLOG (SIEM) and/or NYAYA_AUDIT_EXPORT_FILE. Keep the copy at least one year." : fw.map((f) => `${f.destination}: ${f.lastError ? `failing (${f.lastError})` : `${f.behind} behind`}`).join("; "));
  const chain = store.verifyAudit();
  add("AU-9", "Audit", "Audit log tamper check", chain.ok ? "ok" : "fail", chain.ok ? `Hash chain verified (${chain.entries} entries).` : chain.problem);
  add("AU-6, SI-4", "Audit", "Security alerts", process.env.NYAYA_ALERT_WEBHOOK ? "ok" : "warn", process.env.NYAYA_ALERT_WEBHOOK ? "Sent to the alert webhook and the audit log." : "Recorded in the audit log only. Set NYAYA_ALERT_WEBHOOK so someone is told.");
  const lb = store.getMeta("lastBackup");
  const lbErr = store.getMeta("lastBackupError");
  const hours = Number(process.env.NYAYA_BACKUP_HOURS ?? 24) || 24;
  const fresh = lb && Date.now() - Date.parse(lb.at) < 2 * hours * 3600e3;
  add("CP-9", "Continuity", "Verified backups", !process.env.NYAYA_BACKUP_DIR ? "fail" : lbErr && (!lb || lbErr.at > lb.at) ? "fail" : fresh ? "ok" : "warn",
    !process.env.NYAYA_BACKUP_DIR ? "Not set up (NYAYA_BACKUP_DIR)." : lbErr && (!lb || lbErr.at > lb.at) ? `Last backup failed: ${lbErr.error}` : lb ? `Last backup ${lb.at.slice(0, 16).replace("T", " ")} UTC, restore-tested (${lb.records} records, ${lb.files} files).` : "No backup yet.");
  const gate = outsideServicesAllowed();
  // Claude is in use when credentials are present (and not NYAYA_OFFLINE); a
  // hosted (not self-hosted) transcription service counts too.
  let transcribeHost = null;
  try { transcribeHost = process.env.NYAYA_TRANSCRIBE_URL ? new URL(process.env.NYAYA_TRANSCRIBE_URL).host : null; } catch { /* invalid URL: not in use */ }
  const claudeKey = credentialsPresent() || !!(transcribeHost && !isInternalHost(transcribeHost));
  add("SA-9, PS-7", "Outside services", "Claude and hosted transcription", !gate.allowed ? "ok" : claudeKey ? (PROFILE === "cjis" ? "ok" : "warn") : "ok",
    !gate.allowed ? `Off. ${gate.reason}` : claudeKey ? (PROFILE === "cjis" ? "On: the agency confirmed a CJIS Security Addendum with the provider." : "On: case text is sent to Anthropic. For criminal justice information this needs a CJIS Security Addendum, or switch it off under Office rules.") : "No outside AI service is configured.");
  const sc = scan.scanner();
  const scanFailing = scan.stats.lastErrorAt && (!scan.stats.lastOkAt || scan.stats.lastErrorAt > scan.stats.lastOkAt);
  add("SI-3", "Uploads", "Virus and malware scanning", !sc ? "fail" : scanFailing ? "fail" : "ok",
    !sc ? "Uploads are not scanned. Set NYAYA_CLAMAV or NYAYA_SCAN_COMMAND." : scanFailing ? `The scanner is failing (${scan.stats.lastError}); uploads are refused until it works.` : `Every upload is scanned (${sc.kind === "clamav" ? "ClamAV" : "scan command"}); ${scan.stats.scanned} scanned and ${scan.stats.blocked} blocked since the server started.`);
  add("SC-5", "Availability", "Request rate limit", "ok", `${RATE_LIMIT} API requests a minute per address.`);
  for (const [ref, control, detail] of ORGANISATIONAL) add(ref, "Agency", control, "agency", detail);
  const alerts = store.all("audit").filter((e) => e.action === "security.alert" && (e.caseId === "system" || e.caseId === `office:${officeId}`)).slice(-20).reverse()
    .map((e) => ({ at: e.at, title: e.detail?.title, message: e.detail?.message }));
  return { profile: PROFILE, controls: c, alerts, forwarding: fw, lastBackup: lb ?? null };
}

export const RATE_LIMIT = Math.max(60, Number(process.env.NYAYA_RATE_LIMIT) || 1200);

const ORGANISATIONAL = [
  ["CJIS 5.1", "Agreements", "Management Control Agreement with the criminal justice agency, and a CJIS Security Addendum signed by everyone who runs the system (hosting, support)."],
  ["PS-3", "Personnel screening", "Fingerprint-based background checks for everyone with access to CJI, including system administrators."],
  ["AT-2, AT-3", "Security awareness training", "Within 6 months of access and every year after, at the level of each person's role."],
  ["IR-4, IR-6", "Incident response", "A written plan; report incidents to the CJIS Systems Officer / California DOJ as required."],
  ["PE-2, PE-3", "Physical security", "Servers in a physically secure location (or a CJIS-ready government cloud)."],
  ["CA-2, CA-8", "Assessment", "Independent penetration test before go-live and yearly; CSA audit every 3 years."],
];

// ---------------------------------------------------------------------------
// Rate limiting (SC-5): a fixed one-minute window per client address.

const hits = new Map();
export function rateLimit(req, res, next) {
  const now = Date.now();
  const k = req.ip ?? req.socket.remoteAddress ?? "unknown";
  let h = hits.get(k);
  if (!h || now - h.start >= 60e3) { h = { start: now, n: 0 }; hits.set(k, h); }
  h.n += 1;
  if (h.n > RATE_LIMIT) {
    res.set("Retry-After", String(Math.ceil((h.start + 60e3 - now) / 1000)));
    return res.status(429).json({ error: "Too many requests. Wait a minute and try again." });
  }
  if (hits.size > 10000) for (const [key, v] of hits) if (now - v.start >= 60e3) hits.delete(key);
  next();
}
