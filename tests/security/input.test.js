// Baseline security checks over HTTP. Issues found earlier are listed in
// tests/FINDINGS.md; the tests that reference a finding guard its fix.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startServer, client, newCase, ATTORNEY, PARALEGAL, OUTSIDER, TEST_PASSWORD } from "../helpers/server.js";

let srv;
let api;
before(async () => {
  srv = await startServer();
  api = client(srv.url);
});
after(async () => srv?.stop());

const leaksInternals = (r) => /\bat [\w.<>]+ \(|node_modules|[A-Z]:\\|\/home\/|\/Users\//.test(r.raw);

// --- Path traversal -----------------------------------------------------------

test("traversal in source id is a plain 404", async () => {
  for (const id of ["..%2F..%2Fdb.json", "..%2F..%2F..%2Fpackage.json", "%2e%2e%5c%2e%2e%5cdb.json", "SRC-x%00.txt"]) {
    const r = await api.call("GET", `/api/sources/${id}/original`);
    assert.equal(r.status, 404, id);
    assert.ok(!r.raw.includes('"cases"'), "db.json content must not be served");
  }
});

test("traversal in case id / export kind is a 404", async () => {
  assert.equal((await api.call("GET", "/api/cases/..%2F..%2Fdb.json")).status, 404);
  assert.equal((await api.call("GET", "/api/cases/CASE-hale/export/..%2f..%2fpackage.csv")).status, 404);
  assert.equal((await api.call("GET", "/api/cases/..%2fCASE-hale/audit")).status, 404);
});

test("static file serving does not escape web/dist", async () => {
  for (const p of ["/%2e%2e/%2e%2e/package.json", "/..%5c..%5cpackage.json", "/..%2f..%2fserver%2findex.js", "/%2e%2e/data/db.json"]) {
    const r = await api.call("GET", p);
    assert.ok(!r.raw.includes('"dependencies"'), `${p} served package.json`);
    assert.ok(!r.raw.includes("import express"), `${p} served server code`);
    assert.ok(!r.raw.includes('"passages"'), `${p} served the database`);
  }
});

test("uploaded file names cannot place files outside the data folder", async () => {
  const c = await newCase(api);
  const before1 = fs.readdirSync(path.dirname(srv.dir));
  const out = await api.upload(c.id, [
    { name: "../../evil-a.txt", text: "traversal a" },
    { name: "..\\..\\evil-b.txt", text: "traversal b" },
    { name: "/etc/evil-c.txt", text: "traversal c" },
  ]);
  for (const s of out) {
    assert.ok(!s.name.includes(".."), s.name);
    assert.match(s.storedAs, /^[0-9a-f]{64}\.txt$/);
  }
  const files = fs.readdirSync(path.join(srv.dir, "files"));
  for (const s of out) assert.ok(files.includes(s.storedAs));
  const after1 = fs.readdirSync(path.dirname(srv.dir));
  assert.ok(!after1.some((f) => f.startsWith("evil-") && !before1.includes(f)), "no file written next to the data folder");
});

test("a crafted extension cannot traverse (storedAs is hash + extname only)", async () => {
  const c = await newCase(api);
  const [s] = await api.upload(c.id, [{ name: "x.txt/../../../y", text: "z" }]);
  assert.ok(!s.storedAs.includes("/") && !s.storedAs.includes("\\") && !s.storedAs.includes(".."), s.storedAs);
});

// --- Uploads: size and type ---------------------------------------------------

test("oversized upload (> 50 MB) is rejected and not stored", async () => {
  const c = await newCase(api);
  const r = await api.uploadRaw(c.id, [{ name: "big.txt", bytes: new Uint8Array(51 * 1024 * 1024) }]);
  assert.ok(r.status >= 400, `status ${r.status}`);
  assert.equal((await api.get(`/api/cases/${c.id}`)).sources.length, 0);
});

test("oversized upload returns 413, not 500", async () => {
  const c = await newCase(api);
  const r = await api.uploadRaw(c.id, [{ name: "big.txt", bytes: new Uint8Array(51 * 1024 * 1024) }]);
  assert.equal(r.status, 413);
});

test("too many files in one request is rejected", async () => {
  const c = await newCase(api);
  const r = await api.uploadRaw(c.id, Array.from({ length: 51 }, (_, i) => ({ name: `f${i}.txt`, text: `file ${i}` })));
  assert.ok(r.status >= 400);
  assert.equal((await api.get(`/api/cases/${c.id}`)).sources.length, 0);
});

test("oversized JSON body (> 2 MB) is a 413", async () => {
  const r = await api.call("POST", "/api/cases", JSON.stringify({ mode: "prosecution", title: "x".repeat(3 * 1024 * 1024) }), { "Content-Type": "application/json" });
  assert.equal(r.status, 413);
});

test("wrong-type uploads get an explicit status, never a crash", async () => {
  const c = await newCase(api);
  const out = await api.upload(c.id, [
    { name: "tool.exe", bytes: new Uint8Array([0x4d, 0x5a, 0, 0, 1, 2]), type: "application/octet-stream" },
    { name: "fake.pdf", text: "this is not a pdf", type: "application/pdf" },
    { name: "fake.docx", text: "not a zip", type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
    { name: "photo.jpg", bytes: new Uint8Array([0xff, 0xd8, 0xff]), type: "image/jpeg" },
    { name: "noext", bytes: new Uint8Array([0, 0, 0]), type: "application/octet-stream" },
  ]);
  const st = Object.fromEntries(out.map((s) => [s.name, s.status]));
  assert.equal(st["tool.exe"], "unsupported");
  assert.ok(["failed", "empty"].includes(st["fake.pdf"]), st["fake.pdf"]);
  assert.equal(st["fake.docx"], "failed");
  assert.equal(st["photo.jpg"], "unsupported");
  assert.equal(st["noext"], "unsupported");
  for (const s of out) {
    assert.ok(s.error, `${s.name} must carry an explanation`);
    assert.equal(s.passageCount, 0);
  }
  // Server still healthy.
  assert.equal((await api.call("GET", "/api/status")).status, 200);
});

test("originals are served as attachments, not rendered inline", async () => {
  const c = await newCase(api);
  const [s] = await api.upload(c.id, [{ name: "page.html", text: "<script>alert(1)</script>", type: "text/html" }]);
  const r = await api.call("GET", `/api/sources/${s.id}/original`);
  assert.match(r.headers.get("content-disposition") || "", /^attachment/);
});

// --- Malformed and wrongly-typed bodies -----------------------------------------

test("malformed JSON is a 400", async () => {
  const r = await api.call("POST", "/api/cases", "{bad json", { "Content-Type": "application/json" });
  assert.equal(r.status, 400);
});

test("error responses do not leak stack traces or file paths", async () => {
  const r1 = await api.call("POST", "/api/cases", "{bad json", { "Content-Type": "application/json" });
  assert.ok(!leaksInternals(r1), r1.raw.slice(0, 200));
  const r2 = await api.call("POST", "/api/cases", JSON.stringify({ mode: "prosecution", title: "x".repeat(3 * 1024 * 1024) }), { "Content-Type": "application/json" });
  assert.ok(!leaksInternals(r2), r2.raw.slice(0, 200));
});

test("JSON error responses from handlers do not leak stack traces", async () => {
  const r = await api.call("GET", "/api/cases/CASE-nope");
  assert.ok(!leaksInternals(r));
  assert.deepEqual(Object.keys(r.data), ["error"]);
});

test("wrong JSON types are rejected with 400, not 500", async () => {
  const c = await newCase(api);
  assert.equal((await api.call("POST", "/api/cases", { mode: "prosecution", title: 123 })).status, 400);
  assert.equal((await api.call("POST", `/api/cases/${c.id}/assertions`, { text: "x", support: "abc" })).status, 400);
  assert.equal((await api.call("PATCH", `/api/cases/${c.id}`, { status: 5 })).status, 400);
  assert.equal((await api.call("PATCH", `/api/cases/${c.id}`, { team: "everyone" })).status, 400);
  assert.equal((await api.call("POST", `/api/cases/${c.id}/events`, { title: ["x"], passageId: "nope" })).status, 400);
  // A malformed legacy identity header is simply ignored now.
  assert.ok((await api.call("PATCH", `/api/cases/${c.id}`, { status: "x" }, { "x-nyaya-user": "%E0%A4%A" })).status < 500);
});

test("wrong JSON types never crash the server", async () => {
  const c = await newCase(api);
  const bodies = [[], "null", { mode: ["prosecution"], title: { x: 1 } }, { question: { $gt: "" } }, { text: null, support: null }];
  for (const b of bodies) {
    for (const u of ["/api/cases", `/api/cases/${c.id}/ask`, `/api/cases/${c.id}/assertions`, `/api/cases/${c.id}/tables`, `/api/cases/${c.id}/contradictions`]) {
      const r = await api.call("POST", u, typeof b === "string" ? b : b, typeof b === "string" ? { "Content-Type": "application/json" } : {});
      assert.ok(r.status < 600, `${u}`);
    }
  }
  assert.equal((await api.call("GET", "/api/status")).status, 200);
});

// --- Authorization / CSRF -------------------------------------------------------

test("disclosure decisions cannot be made just by claiming an attorney role header", async () => {
  const c = await newCase(api);
  const [s] = await api.upload(c.id, [{ name: "n.txt", text: "Note." }]);
  const d = await api.post(`/api/cases/${c.id}/disclosures`, { passageId: `${s.id}.p001`, concern: "other_review" });
  const para = client(srv.url, PARALEGAL);
  const spoofed = { "x-nyaya-user": encodeURIComponent(ATTORNEY.name), "x-nyaya-role": encodeURIComponent("Deputy District Attorney") };
  const r = await para.call("PATCH", `/api/disclosures/${d.id}`, { status: "do_not_disclose", rationale: "x" }, spoofed);
  assert.equal(r.status, 403);
  const anon = client(srv.url, null);
  assert.equal((await anon.call("PATCH", `/api/disclosures/${d.id}`, { status: "do_not_disclose", rationale: "x" }, spoofed)).status, 401);
});

test("the audit log names the signed-in user, not a claimed header identity", async () => {
  const c = await newCase(api);
  const para = client(srv.url, PARALEGAL);
  await para.call("PATCH", `/api/cases/${c.id}`, { status: "Review" }, { "x-nyaya-user": "Someone Else", "x-nyaya-role": "Supervising DDA" });
  const [last] = await api.get(`/api/cases/${c.id}/audit`);
  assert.equal(last.actor, PARALEGAL.name);
  assert.equal(last.role, PARALEGAL.role);
});

// --- Sign-in, sessions and case access -------------------------------------------

test("every API route except status requires a session", async () => {
  const anon = client(srv.url, null);
  assert.equal((await anon.call("GET", "/api/status")).status, 200);
  for (const [m, u] of [["GET", "/api/cases"], ["GET", "/api/cases/CASE-0001"], ["POST", "/api/cases"], ["GET", "/api/auth/me"], ["GET", "/api/admin/users"]]) {
    assert.equal((await anon.call(m, u, m === "POST" ? {} : undefined)).status, 401, `${m} ${u}`);
  }
});

test("wrong passwords are refused and repeated failures are rate limited", async () => {
  const tries = [];
  for (let i = 0; i < 6; i++) {
    const r = await fetch(`${srv.url}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json", "x-nyaya-csrf": "1" }, body: JSON.stringify({ username: "nobody-here", password: "wrong-password" }) });
    tries.push(r.status);
  }
  assert.deepEqual(tries.slice(0, 5), [401, 401, 401, 401, 401]);
  assert.equal(tries[5], 429);
});

test("session cookie is HttpOnly and SameSite=Strict; password hashes are never returned", async () => {
  const r = await fetch(`${srv.url}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json", "x-nyaya-csrf": "1" }, body: JSON.stringify({ username: ATTORNEY.username, password: TEST_PASSWORD }) });
  const cookie = r.headers.get("set-cookie");
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  const me = await r.json();
  assert.equal(me.name, ATTORNEY.name);
  assert.equal(me.password, undefined);
  const users = await api.get("/api/admin/users");
  assert.ok(users.length >= 4);
  for (const u of users) assert.equal(u.password, undefined);
});

test("signing out ends the session", async () => {
  const a = client(srv.url, PARALEGAL);
  assert.equal((await a.call("GET", "/api/auth/me")).status, 200);
  assert.equal((await a.call("POST", "/api/auth/logout")).status, 200);
  assert.equal((await a.call("GET", "/api/auth/me")).status, 401);
});

test("a user who is not on the case team cannot see or change it", async () => {
  const c = await newCase(api, "Team only (fictional)");
  const [s] = await api.upload(c.id, [{ name: "n.txt", text: "Private note." }]);
  const out = client(srv.url, OUTSIDER);
  assert.ok(!(await out.get("/api/cases")).some((x) => x.id === c.id), "case is not listed");
  for (const [m, u] of [["GET", `/api/cases/${c.id}`], ["GET", `/api/sources/${s.id}/original`], ["GET", `/api/cases/${c.id}/audit`], ["PATCH", `/api/cases/${c.id}`], ["POST", `/api/cases/${c.id}/ask`]]) {
    assert.equal((await out.call(m, u, m === "GET" ? undefined : { status: "x", question: "x" })).status, 404, `${m} ${u}`);
  }
  // Non-admin, non-attorney users cannot add themselves to a team either.
  const own = await out.post("/api/cases", { mode: "prosecution", title: "Outsider case (fictional)" });
  assert.equal((await out.call("PATCH", `/api/cases/${own.id}`, { team: [{ name: "Someone", role: "Paralegal" }] })).status, 403);
  // Access comes from the case's members list: adding them grants it.
  const outsiderId = (await api.get("/api/admin/users")).find((u) => u.username === OUTSIDER.username).id;
  const members = (await api.get(`/api/cases/${c.id}/members`)).map(({ userId, access }) => ({ userId, access }));
  await api.call("PUT", `/api/cases/${c.id}/members`, { members: [...members, { userId: outsiderId, access: "view" }] });
  assert.equal((await out.call("GET", `/api/cases/${c.id}`)).status, 200);
});

test("only administrators can add users", async () => {
  const out = client(srv.url, OUTSIDER);
  assert.equal((await out.call("POST", "/api/admin/users", { username: "newperson", name: "New Person", role: "Paralegal", password: "long-enough-pw" })).status, 403);
  const u = await api.post("/api/admin/users", { username: "newperson", name: "New Person", role: "Paralegal", password: "long-enough-pw" });
  assert.equal(u.username, "newperson");
  assert.equal((await client(srv.url, u, { password: "long-enough-pw" }).call("GET", "/api/auth/me")).status, 200);
  assert.equal(u.mustChangePassword, true, "a new account must choose its own password");
  assert.equal((await api.call("POST", "/api/admin/users", { username: "short", name: "Short", role: "Paralegal", password: "x" })).status, 400);
});

test("cross-site multipart upload (simple CORS request) is refused", async () => {
  const c = await newCase(api);
  const r = await api.call("POST", `/api/cases/${c.id}/sources`, (() => {
    const fd = new FormData();
    fd.append("files", new Blob(["planted"], { type: "text/plain" }), "planted.txt");
    return fd;
  })(), { Origin: "http://evil.example" });
  assert.equal(r.status, 403);
});

test("state-changing requests without the x-nyaya-csrf header are refused", async () => {
  const signedIn = client(srv.url, ATTORNEY);
  await signedIn.call("GET", "/api/auth/me");
  const r2 = await fetch(`${srv.url}/api/cases`, { method: "POST", headers: { Cookie: signedIn.cookie(), "Content-Type": "application/json" }, body: JSON.stringify({ mode: "prosecution", title: "x" }) });
  assert.equal(r2.status, 403);
  const r3 = await signedIn.call("POST", "/api/cases", { mode: "prosecution", title: "x" }, { "Sec-Fetch-Site": "cross-site" });
  assert.equal(r3.status, 403);
});

test("server sends no permissive CORS headers", async () => {
  const r = await api.call("GET", "/api/cases", undefined, { Origin: "http://evil.example" });
  assert.equal(r.headers.get("access-control-allow-origin"), null);
});

test("unauthenticated, cross-site POST /api/admin/reseed must not wipe the store", async () => {
  // Own server so the wipe cannot affect other tests.
  const s2 = await startServer();
  try {
    const a2 = client(s2.url);
    const c = await newCase(a2, "Must survive (fictional)");
    const r = await fetch(`${s2.url}/api/admin/reseed`, { method: "POST", headers: { Origin: "http://evil.example", "Content-Type": "text/plain" } });
    await r.text();
    const ids = (await a2.get("/api/cases")).map((x) => x.id);
    assert.ok(ids.includes(c.id), "case was wiped by an unauthenticated cross-site request");
  } finally {
    await s2.stop();
  }
});

test("reset is admin-only, needs explicit confirmation, and backs up first", async () => {
  const s2 = await startServer();
  try {
    const admin = client(s2.url, ATTORNEY);
    const out = client(s2.url, OUTSIDER);
    const c = await newCase(admin, "Before reset (fictional)");
    assert.equal((await out.call("POST", "/api/admin/reseed", { confirm: "RESET" })).status, 403);
    assert.equal((await admin.call("POST", "/api/admin/reseed", {})).status, 400);
    assert.ok((await admin.get("/api/cases")).some((x) => x.id === c.id), "nothing wiped yet");
    const r = await admin.post("/api/admin/reseed", { confirm: "RESET" });
    // The backup is a copy of the encrypted database: its rows are sealed,
    // but the record ids show the pre-reset case is in it.
    const { DatabaseSync } = await import("node:sqlite");
    const bdb = new DatabaseSync(path.join(s2.dir, r.backup), { readOnly: true });
    const kept = bdb.prepare("SELECT id FROM records WHERE collection = 'cases' AND id = ?").get(c.id);
    bdb.close();
    assert.ok(kept, "backup holds the pre-reset data");
    assert.match(fs.readFileSync(path.join(s2.dir, "admin-log.jsonl"), "utf8"), /demo\.reset.*Test DDA/);
    // A reset starts over completely, accounts included, so everyone signs in again.
    assert.equal((await admin.call("GET", "/api/auth/me")).status, 401, "sessions end with the reset");
  } finally {
    await s2.stop();
  }
});
