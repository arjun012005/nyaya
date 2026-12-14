// Two-step sign-in with an authenticator app (TOTP, RFC 6238), as the CJIS
// Security Policy requires for access to criminal justice information.
//
// - The secret is 160 random bits, stored only in the user's record (which
//   the store encrypts at rest) and never returned after setup.
// - A code is accepted for its 30-second step or one step either side, and
//   each step only once (replay is refused).
// - Ten recovery codes are shown once at setup; only their hashes are kept,
//   and each works once.
// - After the password is right, the browser gets a sign-in ticket, not a
//   session: valid five minutes, five tries, held only in memory.
import crypto from "node:crypto";
import qrcode from "qrcode-generator";

export const STEP_SECONDS = 30;
const DIGITS = 6;
const WINDOW = 1;
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(str) {
  const clean = String(str).toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error("invalid base32");
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export const newSecret = () => base32Encode(crypto.randomBytes(20));

// HOTP (RFC 4226) with HMAC-SHA-1, the algorithm authenticator apps use.
export function hotp(key, counter, digits = DIGITS) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = crypto.createHmac("sha1", key).update(msg).digest();
  const off = mac[mac.length - 1] & 15;
  const bin = ((mac[off] & 0x7f) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3];
  return String(bin % 10 ** digits).padStart(digits, "0");
}

export const stepAt = (ms = Date.now()) => Math.floor(ms / 1000 / STEP_SECONDS);
export const totp = (secret, ms = Date.now()) => hotp(base32Decode(secret), stepAt(ms));

// The step a code matches, or null. `lastStep` is the last step used by this
// account: that step and earlier ones are refused, so a code works once.
export function verifyTotp(secret, code, lastStep = null, ms = Date.now()) {
  const c = String(code ?? "").replace(/\s/g, "");
  if (!/^\d{6}$/.test(c)) return null;
  const key = base32Decode(secret);
  const now = stepAt(ms);
  let found = null;
  for (let s = now - WINDOW; s <= now + WINDOW; s++) {
    // Check every candidate (no early exit) so timing does not reveal which matched.
    const ok = crypto.timingSafeEqual(Buffer.from(hotp(key, s)), Buffer.from(c));
    if (ok && found === null && (lastStep == null || s > lastStep)) found = s;
  }
  return found;
}

export function otpauthUri({ issuer, account, secret }) {
  // Key URI format: "Issuer:account", each part encoded, the colon literal.
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_SECONDS}`;
}

export function qrSvg(text) {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
}

// Recovery codes: 10 characters from an unambiguous alphabet, shown as
// xxxxx-xxxxx. About 50 bits each; stored as SHA-256 hashes.
const RC = "abcdefghjkmnpqrstuvwxyz23456789";
export function newRecoveryCodes(n = 10) {
  return Array.from({ length: n }, () => {
    const b = crypto.randomBytes(10);
    const s = Array.from(b, (x) => RC[x % RC.length]).join("");
    return `${s.slice(0, 5)}-${s.slice(5)}`;
  });
}
const normalizeRecovery = (c) => String(c ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
export const hashRecovery = (c) => crypto.createHash("sha256").update(normalizeRecovery(c)).digest("hex");
export const looksLikeRecovery = (c) => normalizeRecovery(c).length === 10;

// Whether this person must use two-step sign-in. NYAYA_REQUIRE_MFA=1 makes it
// mandatory everywhere. Otherwise real offices require it unless an
// administrator turned it off; demo offices do not unless turned on.
export const forcedByServer = () => process.env.NYAYA_REQUIRE_MFA === "1";
export function requiredFor(office) {
  if (forcedByServer()) return true;
  const setting = office?.settings?.requireMfa;
  if (setting != null) return !!setting;
  return !!office && !office.demo;
}

// --- Sign-in tickets (between the password and the code) ---------------------
const TICKET_MS = 5 * 60e3;
const TICKET_TRIES = 5;
const tickets = new Map();
const ticketKey = (t) => crypto.createHash("sha256").update(String(t)).digest("hex");

export function issueTicket(userId) {
  const now = Date.now();
  for (const [k, v] of tickets) if (v.expires < now) tickets.delete(k);
  const t = crypto.randomBytes(32).toString("base64url");
  tickets.set(ticketKey(t), { userId, expires: now + TICKET_MS, tries: 0 });
  return t;
}

export function peekTicket(t) {
  const v = tickets.get(ticketKey(t));
  if (!v) return null;
  if (v.expires < Date.now()) {
    tickets.delete(ticketKey(t));
    return null;
  }
  return v;
}

// A wrong code: the ticket dies after TICKET_TRIES.
export function failTicket(t) {
  const v = tickets.get(ticketKey(t));
  if (!v) return;
  v.tries += 1;
  if (v.tries >= TICKET_TRIES) tickets.delete(ticketKey(t));
}

export const endTicket = (t) => tickets.delete(ticketKey(t));
export const endTicketsFor = (userId) => { for (const [k, v] of tickets) if (v.userId === userId) tickets.delete(k); };
