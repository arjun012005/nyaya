// Setting up a real office from the command line and removing the demo
// offices, both by command and from the office administration page.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SUP, signIn, as } from "./helpers.js";
import { hotp, base32Decode, stepAt } from "../server/mfa.js";

const PORT = 9000 + Math.floor(Math.random() * 100);
const BASE = `http://localhost:${PORT}`;
const dirs = [];
let server;

function fresh() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "nyaya-setup-"));
  dirs.push(d);
  return d;
}
const env = (dataDir) => ({ ...process.env, PORT: String(PORT), NYAYA_DATA_DIR: dataDir, NYAYA_OFFLINE: "1" });
const run = (dataDir, args) => spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", ...args], { env: env(dataDir), encoding: "utf8" });

function start(dataDir) {
  server = spawn(process.execPath, ["server/index.js"], { env: env(dataDir), stdio: ["ignore", "pipe", "pipe"] });
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("server did not start")), 30000);
    server.stdout.on("data", (b) => { if (String(b).includes("Nyaya API on")) { clearTimeout(t); resolve(); } });
    server.on("exit", (code) => code && reject(new Error(`server exited ${code}`)));
  });
}
const stop = () => new Promise((resolve) => { server.once("exit", resolve); server.kill(); });
const ADMIN = { username: "jsmith", name: "J. Smith" };
const jsonCall = async (method, url, body, who) => {
  const res = await fetch(BASE + url, { method, headers: { "Content-Type": "application/json", ...(await as(BASE, who)) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
};

// A new administrator's first sign-in: replace the temporary password, then set
// up two-step sign-in (real offices require it). Until then the server refuses
// everything else.
async function readyAdmin(password) {
  await signIn(BASE, ADMIN, password);
  const gated = await jsonCall("GET", "/api/cases", null, ADMIN);
  assert.equal(gated.status, 403);
  assert.equal(gated.data.gate, "password");
  const pw = await jsonCall("POST", "/api/auth/password", { current: password, next: "riverbend-harbor-key-42" }, ADMIN);
  assert.equal(pw.status, 200, JSON.stringify(pw.data));
  assert.equal((await jsonCall("GET", "/api/cases", null, ADMIN)).data.gate, "mfa", "a real office requires two-step sign-in");
  const s = await jsonCall("POST", "/api/auth/mfa/setup", {}, ADMIN);
  const e = await jsonCall("POST", "/api/auth/mfa/enable", { code: hotp(base32Decode(s.data.secret.replace(/\s/g, "")), stepAt()) }, ADMIN);
  assert.equal(e.status, 200, JSON.stringify(e.data));
}

after(() => { if (server && server.exitCode === null) server.kill(); for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

test("a new installation set up by command has no demo data", async () => {
  const dir = fresh();
  const out = run(dir, ["server/setup.js", "--office", "Riverbend County District Attorney", "--admin", "jsmith", "--name", "J. Smith", "--role", "Chief Deputy DA"]);
  assert.equal(out.status, 0, out.stderr);
  const password = out.stdout.match(/Temporary password: (\S+)/)[1];
  assert.equal(run(dir, ["server/setup.js", "--office", "Second", "--admin", "jsmith", "--name", "X"]).status, 1, "usernames are unique");

  await start(dir);
  try {
    assert.equal((await (await fetch(`${BASE}/api/auth/demo`)).json()), null, "no demo accounts were created");
    const me = await signIn(BASE, ADMIN, password);
    assert.equal(me.status, 200);
    assert.equal(me.data.mustChangePassword, true);
    assert.equal(me.data.admin, true);
    await readyAdmin(password);
    const cases = await jsonCall("GET", "/api/cases", null, ADMIN);
    assert.deepEqual(cases.data, []);
    // Setup refuses to run while the server is up.
    assert.equal(run(dir, ["server/setup.js", "--remove-demo"]).status, 1);
  } finally {
    await stop();
  }
});

test("a real office's administrator removes the demo offices", async () => {
  const dir = fresh();
  assert.equal(run(dir, ["server/index.js", "--reseed-only"]).status, 0);
  const out = run(dir, ["server/setup.js", "--office", "Okafor Law", "--admin", "jsmith", "--name", "J. Smith"]);
  assert.equal(out.status, 0, out.stderr);
  const password = out.stdout.match(/Temporary password: (\S+)/)[1];
  await start(dir);
  try {
    // Demo admins cannot remove demo offices, nor reset data now a real office exists.
    assert.equal((await jsonCall("POST", "/api/admin/demo/remove", { confirm: "remove demo" }, SUP)).status, 403);
    assert.equal((await jsonCall("POST", "/api/admin/reseed", {}, SUP)).status, 403);
    await readyAdmin(password);
    const info = await jsonCall("GET", "/api/admin/demo", null, ADMIN);
    assert.equal(info.data.canRemove, true);
    assert.equal(info.data.offices.length, 2);
    assert.equal((await jsonCall("POST", "/api/admin/demo/remove", { confirm: "no" }, ADMIN)).status, 400);
    const r = await jsonCall("POST", "/api/admin/demo/remove", { confirm: "remove demo" }, ADMIN);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.offices, 2);
    assert.ok(r.data.cases >= 2 && r.data.users >= 8);
    assert.equal(await (await fetch(`${BASE}/api/auth/demo`)).json(), null);
    assert.equal((await jsonCall("GET", "/api/cases", null, SUP)).status, 401, "demo sessions ended");
    assert.equal((await signIn(BASE, { username: "jwhitfield" })).status, 401, "demo accounts gone");
    const log = await jsonCall("GET", "/api/office/audit", null, ADMIN);
    assert.ok(log.data.some((e) => e.action === "office.demo_removed"));
    const verify = await jsonCall("GET", "/api/audit/verify", null, ADMIN);
    assert.equal(verify.data.ok, true, "audit chain intact after removal");
  } finally {
    await stop();
  }
  // Restarting does not bring the demo back.
  await start(dir);
  try { assert.equal(await (await fetch(`${BASE}/api/auth/demo`)).json(), null); } finally { await stop(); }
});
