// Virus and malware scanning of every uploaded file (NIST SI-3) before it is
// stored or read. Two kinds of scanner:
//
//   NYAYA_CLAMAV=tcp://host:3310      a ClamAV daemon (clamd), INSTREAM protocol.
//   NYAYA_CLAMAV=unix:///run/clamd.sock   (or a socket path)
//     clamd's StreamMaxLength must be at least the upload limit (50 MB):
//     set "StreamMaxLength 60M" in clamd.conf.
//
//   NYAYA_SCAN_COMMAND="<command> ... {file} ..."   any command-line scanner,
//     e.g. clamdscan --no-summary --fdpass {file}, or Microsoft Defender:
//     "C:\Program Files\Windows Defender\MpCmdRun.exe" -Scan -ScanType 3 -File {file} -DisableRemediation
//     Exit code 0 means clean; codes in NYAYA_SCAN_INFECTED_CODES (default 1,2)
//     mean a threat; anything else is a scanner error. The file is written to a
//     private temporary folder for the scan and deleted straight after.
//
// When a scanner is configured, uploads fail closed: if it cannot be reached,
// the upload is refused rather than stored unscanned.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { execFile } from "node:child_process";

export function scanner() {
  if (process.env.NYAYA_CLAMAV) return { kind: "clamav", target: process.env.NYAYA_CLAMAV };
  if (process.env.NYAYA_SCAN_COMMAND) return { kind: "command", target: process.env.NYAYA_SCAN_COMMAND };
  return null;
}

function clamTarget(s) {
  if (/^tcp:\/\//i.test(s)) {
    const u = new URL(s);
    return { host: u.hostname, port: Number(u.port) || 3310 };
  }
  return { path: s.replace(/^unix:\/\//i, "") };
}

// INSTREAM: "zINSTREAM\0", then chunks each prefixed by a 4-byte big-endian
// length, then a zero length. The reply is "stream: OK" or "stream: <name> FOUND".
function clamScan(buf) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(clamTarget(process.env.NYAYA_CLAMAV));
    let reply = "";
    let settled = false;
    const done = (fn, v) => { if (!settled) { settled = true; sock.destroy(); fn(v); } };
    sock.setTimeout(Number(process.env.NYAYA_SCAN_TIMEOUT_MS) || 120000, () => done(reject, new Error("the virus scanner did not answer in time")));
    sock.on("error", (err) => done(reject, new Error(`the virus scanner is not reachable (${err.code ?? err.message})`)));
    sock.on("data", (d) => { reply += d; });
    sock.on("end", () => {
      const r = reply.replace(/\0/g, "").trim();
      const found = r.match(/^stream: (.+) FOUND$/);
      if (found) return done(resolve, { clean: false, threat: found[1].slice(0, 200) });
      if (/^stream: OK$/.test(r)) return done(resolve, { clean: true });
      done(reject, new Error(`the virus scanner answered: ${r.slice(0, 200) || "(nothing)"}`));
    });
    sock.on("connect", () => {
      sock.write("zINSTREAM\0");
      const CHUNK = 64 * 1024;
      for (let i = 0; i < buf.length; i += CHUNK) {
        const part = buf.subarray(i, i + CHUNK);
        const len = Buffer.alloc(4);
        len.writeUInt32BE(part.length);
        sock.write(len);
        sock.write(part);
      }
      sock.write(Buffer.alloc(4));
    });
  });
}

// Splits a command line, honouring double quotes ("C:\Program Files\...").
export function splitCommand(cmd) {
  const out = [];
  let cur = "";
  let quoted = false;
  let started = false;
  for (const ch of String(cmd)) {
    if (ch === '"') { quoted = !quoted; started = true; continue; }
    if (/\s/.test(ch) && !quoted) { if (started) { out.push(cur); cur = ""; started = false; } continue; }
    cur += ch;
    started = true;
  }
  if (started) out.push(cur);
  return out;
}

async function commandScan(buf, name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nyaya-scan-"));
  // A neutral name: the original name is not trusted on a command line.
  const file = path.join(dir, `upload${path.extname(name).replace(/[^.\w]/g, "").slice(0, 10)}`);
  try {
    fs.writeFileSync(file, buf, { mode: 0o600 });
    const parts = splitCommand(process.env.NYAYA_SCAN_COMMAND);
    const args = parts.slice(1).map((a) => a.replace("{file}", file));
    if (!parts.slice(1).some((a) => a.includes("{file}"))) args.push(file);
    const infected = String(process.env.NYAYA_SCAN_INFECTED_CODES ?? "1,2").split(",").map((s) => Number(s.trim()));
    return await new Promise((resolve, reject) => {
      execFile(parts[0], args, { timeout: Number(process.env.NYAYA_SCAN_TIMEOUT_MS) || 120000, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
        const code = err ? (typeof err.code === "number" ? err.code : null) : 0;
        if (code === 0) return resolve({ clean: true });
        if (code !== null && infected.includes(code)) {
          const text = `${stdout}\n${stderr}`;
          // clamdscan: "<file>: <name> FOUND"; Defender: "Threat : <name>".
          const m = text.match(/:\s*(\S+)\s+FOUND/) ?? text.match(/Threat\s*:\s*(.+)/i);
          return resolve({ clean: false, threat: (m?.[1] ?? "a threat").trim().slice(0, 200) });
        }
        reject(new Error(`the virus scanner failed (${err?.code ?? "no result"})`));
      });
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Recent results, for the compliance report.
export const stats = { scanned: 0, blocked: 0, lastOkAt: null, lastError: null, lastErrorAt: null };

export async function scanBuffer(buf, name = "file") {
  const s = scanner();
  if (!s) return { clean: true, scanned: false };
  try {
    const r = s.kind === "clamav" ? await clamScan(buf) : await commandScan(buf, name);
    stats.scanned += 1;
    if (!r.clean) stats.blocked += 1;
    stats.lastOkAt = new Date().toISOString();
    return { ...r, scanned: true };
  } catch (err) {
    stats.lastError = err.message;
    stats.lastErrorAt = new Date().toISOString();
    throw err;
  }
}

// Checks the scanner answers, for the compliance report.
export async function scannerHealthy() {
  if (!scanner()) return { ok: false, detail: "No scanner configured." };
  try {
    const r = await scanBuffer(Buffer.from("nyaya scanner health check"), "check.txt");
    return { ok: r.clean, detail: r.clean ? "Answering." : `Unexpected result: ${r.threat}` };
  } catch (err) {
    return { ok: false, detail: err.message };
  }
}
