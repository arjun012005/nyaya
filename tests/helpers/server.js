// Test harness: runs the real Nyaya server (server/index.js) as a child
// process against a throwaway data folder on a free port. It never touches
// data/db.json or port 8787 (the live preview).
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const LIVE_PORT = 8787;

export function tempDir(prefix = "nyaya-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function rmDir(dir) {
  // Never delete anything that is not a temp folder we created.
  if (!dir || !path.resolve(dir).startsWith(path.resolve(os.tmpdir()))) throw new Error(`refusing to delete ${dir}`);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

export function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => (port === LIVE_PORT ? freePort().then(resolve, reject) : resolve(port)));
    });
  });
}

/**
 * Start the server. Options:
 *  - offline (default true): force offline heuristics with NYAYA_OFFLINE=1.
 *  - env: extra environment variables.
 * Returns { url, port, dir, logs(), stop() }. stop() kills the process and
 * deletes the temp data folder (stop({ keep: true }) leaves it for inspection).
 */
export async function startServer({ offline = true, env = {}, dir = tempDir() } = {}) {
  const port = await freePort();
  if (port === LIVE_PORT) throw new Error("refusing to use the live preview port");
  const childEnv = { ...process.env, PORT: String(port), NYAYA_DATA_DIR: dir, NYAYA_CLAUDE_FEATURES: "", NYAYA_DATA_KEY: "", NYAYA_BOOTSTRAP_USERS: JSON.stringify(TEST_USERS), ...env };
  if (offline) childEnv.NYAYA_OFFLINE = "1";
  else delete childEnv.NYAYA_OFFLINE;
  const child = spawn(process.execPath, [path.join(ROOT, "server", "index.js")], { cwd: ROOT, env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server did not start in 20s:\n${out}`)), 20000);
    const check = () => {
      if (out.includes("Nyaya API on")) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout.on("data", check);
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`server exited (${code}) before listening:\n${out}`));
    });
  });
  // Prove the server is writing to our temp folder, not to data/nyaya.db.
  if (!fs.existsSync(path.join(dir, "nyaya.db"))) {
    child.kill();
    throw new Error(`server did not create ${dir}/nyaya.db; refusing to continue`);
  }
  const url = `http://127.0.0.1:${port}`;
  return {
    url,
    port,
    dir,
    logs: () => out,
    async stop({ keep = false } = {}) {
      if (child.exitCode == null) {
        const exited = new Promise((r) => child.once("exit", r));
        child.kill();
        await exited;
      }
      if (!keep) rmDir(dir);
    },
  };
}

// --- Test accounts and a signed-in HTTP client ----------------------------------
//
// startServer() creates these accounts through NYAYA_BOOTSTRAP_USERS. The
// attorney and paralegal are administrators so they can reach every case the
// tests create; OUTSIDER is not, and is on no case team.

export const TEST_PASSWORD = "test-only-password-1";
export const ATTORNEY = { username: "testdda", name: "Test DDA", role: "Deputy District Attorney", admin: true };
export const PARALEGAL = { username: "testpara", name: "Test Paralegal", role: "Paralegal", admin: true };
export const OUTSIDER = { username: "outsider", name: "Test Outsider", role: "Paralegal", admin: false };
export const BENCH = { username: "bench", name: "Benchmark runner", role: "DA Investigator", admin: true };
export const TEST_USERS = [ATTORNEY, PARALEGAL, OUTSIDER, BENCH].map((u) => ({ ...u, password: TEST_PASSWORD }));

// A client signed in as `who` (pass null for an anonymous client). It keeps
// the session cookie and sends the x-nyaya-csrf header like the web app does.
export function client(base, who = ATTORNEY, { password = TEST_PASSWORD } = {}) {
  let cookie = "";
  let signingIn = null;
  async function signIn() {
    const res = await fetch(base + "/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-nyaya-csrf": "1" },
      body: JSON.stringify({ username: who.username ?? who.name, password }),
    });
    const body = await res.text();
    if (!res.ok) throw new Error(`sign-in as ${who.name} failed: HTTP ${res.status} ${body}`);
    cookie = (res.headers.get("set-cookie") || "").split(";")[0];
  }
  async function call(method, url, body, extraHeaders = {}) {
    if (who && !cookie) await (signingIn ??= signIn());
    const init = { method, headers: { "x-nyaya-csrf": "1", ...(cookie ? { Cookie: cookie } : {}), ...extraHeaders } };
    if (body !== undefined) {
      if (typeof body === "string" || body instanceof FormData || body instanceof Uint8Array) init.body = body;
      else {
        init.body = JSON.stringify(body);
        init.headers["Content-Type"] = "application/json";
      }
    }
    const res = await fetch(base + url, init);
    const type = res.headers.get("content-type") || "";
    const raw = await res.text();
    let data = raw;
    if (type.includes("json")) {
      try {
        data = JSON.parse(raw);
      } catch {
        /* keep raw */
      }
    }
    return { status: res.status, ok: res.ok, data, headers: res.headers, raw };
  }
  const must = async (p) => {
    const r = await p;
    if (!r.ok) throw new Error(`HTTP ${r.status}: ${typeof r.data === "string" ? r.data.slice(0, 300) : JSON.stringify(r.data)}`);
    return r.data;
  };
  return {
    call,
    cookie: () => cookie,
    get: (u) => must(call("GET", u)),
    post: (u, b = {}) => must(call("POST", u, b)),
    patch: (u, b = {}) => must(call("PATCH", u, b)),
    del: (u) => must(call("DELETE", u)),
    // files: [{ name, text | bytes, type }]
    upload: (caseId, files, fields = {}) => must(call("POST", `/api/cases/${caseId}/sources`, form(files, fields))),
    uploadRaw: (caseId, files, fields = {}) => call("POST", `/api/cases/${caseId}/sources`, form(files, fields)),
  };
}

export function form(files, fields = {}) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  for (const f of files) fd.append("files", new Blob([f.bytes ?? f.text], { type: f.type ?? "text/plain" }), f.name);
  return fd;
}

export async function newCase(api, title = "People v. Test Fixture (fictional)", mode = "prosecution") {
  return api.post("/api/cases", { mode, title, caseNumber: "TEST-0001", jurisdiction: "Fictional County" });
}

export async function auditActions(api, caseId) {
  return (await api.get(`/api/cases/${caseId}/audit`)).map((a) => a.action);
}
