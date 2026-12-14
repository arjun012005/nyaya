// End-to-end API test for Work Product. Starts the real server on a temporary
// data folder in offline mode, so it never touches data/ or the network.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PORT = 8790 + Math.floor(Math.random() * 100);
const BASE = `http://localhost:${PORT}`;
let server;
let dataDir;

import { DDA, PARA, SUP, FIRM, OUTSIDER, VIEWER, as } from "./helpers.js";

async function call(method, url, body, who = DDA) {
  const res = await fetch(BASE + url, {
    method,
    headers: { "Content-Type": "application/json", ...(await as(BASE, who)) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const type = res.headers.get("content-type") || "";
  const data = type.includes("json") ? await res.json() : Buffer.from(await res.arrayBuffer());
  return { status: res.status, data, type };
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "nyaya-test-"));
  server = spawn(process.execPath, ["server/index.js"], { env: { ...process.env, PORT: String(PORT), NYAYA_DATA_DIR: dataDir, NYAYA_OFFLINE: "1" }, stdio: ["ignore", "pipe", "pipe"] });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("server did not start")), 30000);
    server.stdout.on("data", (b) => { if (String(b).includes("Nyaya API on")) { clearTimeout(t); resolve(); } });
    server.on("exit", (code) => reject(new Error(`server exited ${code}`)));
  });
});

after(async () => {
  // Wait for the server to exit so Windows releases the database file.
  if (server && server.exitCode == null) await new Promise((r) => { server.once("exit", r); server.kill(); });
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test("work product lifecycle: create, save, conflict, check, restore, finalise, export, audit", async () => {
  const cases = (await call("GET", "/api/cases")).data;
  const c = cases.find((x) => x.mode === "prosecution");
  assert.ok(c, "seeded prosecution case");

  const tpls = (await call("GET", `/api/cases/${c.id}/document-templates`)).data.builtIn.map((t) => t.id);
  assert.ok(tpls.includes("charging_memo"));
  assert.ok(!tpls.includes("fact_memo"), "professional-only template hidden in prosecution case");

  const created = await call("POST", `/api/cases/${c.id}/documents`, { type: "statement_of_facts", generate: true });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const id = created.data.id;
  assert.equal(created.data.revision, 1);
  assert.ok(created.data.words > 0);

  let doc = (await call("GET", `/api/documents/${id}`)).data;
  assert.equal(doc.revisions.length, 1);
  assert.equal(doc.revisions[0].kind, "generated");
  assert.equal(doc.revisions[0].by, DDA.name);
  const facts = doc.document.sections.find((s) => s.heading === "Facts");
  assert.match(facts.body, /\[\[SRC-[a-z0-9-]+\.p\d+\]\]/, "facts are cited to passages");

  // Save as a paralegal: new revision, attributed to them.
  const sections = doc.document.sections.map((s) => (s.heading === "Introduction" ? { ...s, body: "This statement covers the burglary at 2218 Alder Court." } : s));
  const saved = await call("PUT", `/api/documents/${id}`, { baseRevision: 1, sections, note: "Tightened intro" }, PARA);
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.document.revision, 2);

  // A second save from the stale revision is refused, nothing overwritten.
  const stale = await call("PUT", `/api/documents/${id}`, { baseRevision: 1, sections: doc.document.sections });
  assert.equal(stale.status, 409);
  assert.match(stale.data.error, /T\. Brooks/);

  // Saving identical content is a no-op.
  const same = await call("PUT", `/api/documents/${id}`, { baseRevision: 2, sections });
  assert.equal(same.data.unchanged, true);

  doc = (await call("GET", `/api/documents/${id}`)).data;
  const intro = doc.document.sections.find((s) => s.heading === "Introduction");
  assert.equal(doc.authorship[intro.id].by, PARA.name);
  assert.equal(doc.authorship[intro.id].number, 2);
  assert.equal(doc.authorship[facts.id].by, DDA.name, "untouched section keeps its original author");

  // Cite check catches an invented citation.
  const bogus = doc.document.sections.map((s) => (s.id === intro.id ? { ...s, body: `${s.body} The laptop was recovered later. [[SRC-deadbeef.p001]]` } : s));
  assert.equal((await call("PUT", `/api/documents/${id}`, { baseRevision: 2, sections: bogus })).status, 200);
  const check = (await call("POST", `/api/documents/${id}/check`)).data;
  assert.ok(check.issues.some((i) => i.code === "unresolved" && i.passageIds.includes("SRC-deadbeef.p001")));
  assert.ok(check.summary.bad >= 1);

  // Restore revision 1: a new revision 4 equal to 1; revisions 1-3 still exist.
  const rev1 = doc.revisions.find((r) => r.number === 1);
  const restored = await call("POST", `/api/documents/${id}/restore`, { revisionId: rev1.id, baseRevision: 3, note: "Back to generated draft" });
  assert.equal(restored.status, 200, JSON.stringify(restored.data));
  assert.equal(restored.data.document.revision, 4);
  doc = (await call("GET", `/api/documents/${id}`)).data;
  assert.deepEqual(doc.revisions.map((r) => r.number), [4, 3, 2, 1]);
  assert.equal(doc.revisions[0].restoredFrom, 1);
  const full1 = (await call("GET", `/api/revisions/${rev1.id}`)).data;
  assert.deepEqual(doc.document.sections, full1.sections);

  // AI rewrite needs Claude; offline gives a clear message.
  const sugg = await call("POST", `/api/documents/${id}/suggestions`, { sectionId: facts.id, instruction: "More concise" });
  assert.equal(sugg.status, 400);
  assert.match(sugg.data.error, /Claude/);

  // Only an attorney can finalise; final locks editing; reopening needs a reason.
  assert.equal((await call("PATCH", `/api/documents/${id}/status`, { status: "final" }, PARA)).status, 403);
  assert.equal((await call("PATCH", `/api/documents/${id}/status`, { status: "in_review" }, PARA)).status, 200);
  // Not while placeholders remain.
  const blocked = await call("PATCH", `/api/documents/${id}/status`, { status: "final" });
  assert.equal(blocked.status, 409);
  assert.match(blocked.data.error, /placeholder/);
  const completed = doc.document.sections.map((s) => ({ ...s, body: s.body.replace(/\[(AUTHORITY NEEDED|ATTORNEY TO COMPLETE|GAP|OPEN QUESTION)(?::[^\]]*)?\]/g, "").trim() }));
  assert.equal((await call("PUT", `/api/documents/${id}`, { baseRevision: 4, sections: completed })).status, 200);
  // The office requires approval of the exact revision by someone else.
  const unapproved = await call("PATCH", `/api/documents/${id}/status`, { status: "final" });
  assert.equal(unapproved.status, 409);
  assert.match(unapproved.data.error, /requires approval/);
  assert.equal((await call("POST", `/api/documents/${id}/review`, { decision: "approve" })).status, 403, "author cannot approve own revision");
  assert.equal((await call("POST", `/api/documents/${id}/review`, { decision: "approve" }, PARA)).status, 403, "paralegal cannot approve");
  const ok = await call("POST", `/api/documents/${id}/review`, { decision: "approve", note: "Fine to file" }, SUP);
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.approval.revision, 5);
  const fin = await call("PATCH", `/api/documents/${id}/status`, { status: "final" });
  assert.equal(fin.status, 200, JSON.stringify(fin.data));
  assert.equal(fin.data.finalRevision, 5);
  assert.equal((await call("PUT", `/api/documents/${id}`, { baseRevision: 5, sections })).status, 409);
  assert.equal((await call("PATCH", `/api/documents/${id}/status`, { status: "draft" })).status, 400);
  assert.equal((await call("PATCH", `/api/documents/${id}/status`, { status: "draft", note: "Add new witness" })).status, 200);

  // Name a checkpoint.
  const labeled = await call("PATCH", `/api/revisions/${rev1.id}`, { label: "Sent to supervisor" });
  assert.equal(labeled.data.label, "Sent to supervisor");

  // Word export is a real .docx (zip) file.
  const docx = await call("GET", `/api/documents/${id}/export.docx`);
  assert.equal(docx.status, 200);
  assert.match(docx.type, /wordprocessingml/);
  assert.equal(docx.data.subarray(0, 2).toString(), "PK");

  // Passage search for inserting citations.
  const hits = (await call("GET", `/api/cases/${c.id}/passages/search?q=laptop`)).data;
  assert.ok(hits.length > 0 && hits[0].id.startsWith("SRC-"));

  // Every action is in the audit log with who did it.
  const audit = (await call("GET", `/api/cases/${c.id}/audit`)).data.filter((a) => a.target === id);
  const actions = audit.map((a) => a.action);
  for (const a of ["document.created", "document.saved", "document.restored", "document.status", "revision.labeled", "export.docx"]) assert.ok(actions.includes(a), `audit has ${a}`);
  assert.ok(audit.some((a) => a.action === "document.saved" && a.actor === PARA.name && a.role === PARA.role));
});

test("blank documents and validation", async () => {
  const c = (await call("GET", "/api/cases", null, FIRM)).data.find((x) => x.mode === "professional");
  const wrongType = await call("POST", `/api/cases/${c.id}/documents`, { type: "charging_memo" }, FIRM);
  assert.equal(wrongType.status, 400, "prosecution template refused in professional case");
  const blank = (await call("POST", `/api/cases/${c.id}/documents`, { type: "blank", title: "Notes" }, FIRM)).data;
  assert.equal(blank.revision, 1);
  const empty = await call("PUT", `/api/documents/${blank.id}`, { baseRevision: 1, sections: [] }, FIRM);
  assert.equal(empty.status, 400);
  const list = (await call("GET", `/api/cases/${c.id}/documents`, null, FIRM)).data;
  assert.ok(list.some((d) => d.id === blank.id && d.title === "Notes"));
});

test("sign-in, office isolation and per-case access", async () => {
  // Not signed in, or a forged request without the request header.
  assert.equal((await fetch(`${BASE}/api/cases`)).status, 401);
  assert.equal((await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "amendoza", password: "x" }) })).status, 403);
  // The old "acting as" headers carry no identity.
  assert.equal((await fetch(`${BASE}/api/cases`, { headers: { "x-nyaya-user": "A.%20Mendoza", "x-nyaya-role": "Deputy%20District%20Attorney" } })).status, 401);

  const firmCase = (await call("GET", "/api/cases", null, FIRM)).data[0];
  const daCase = (await call("GET", "/api/cases")).data[0];
  assert.equal(firmCase.mode, "professional");
  assert.equal(daCase.mode, "prosecution");
  // Another office's case, its records and its templates are invisible.
  assert.equal((await call("GET", `/api/cases/${firmCase.id}`)).status, 404);
  const firmDoc = (await call("POST", `/api/cases/${firmCase.id}/documents`, { type: "blank", title: "Private" }, FIRM)).data;
  assert.equal((await call("GET", `/api/documents/${firmDoc.id}`)).status, 404);
  assert.equal((await call("GET", `/api/items/${firmCase.id}/history`)).status, 404);
  // Same office, not a member of the case.
  assert.equal((await call("GET", "/api/cases", null, OUTSIDER)).data.length, 0);
  assert.equal((await call("GET", `/api/cases/${daCase.id}`, null, OUTSIDER)).status, 404);
  // View-only member: can read, cannot change.
  assert.equal((await call("GET", `/api/cases/${firmCase.id}`, null, VIEWER)).status, 200);
  assert.equal((await call("PATCH", `/api/cases/${firmCase.id}`, { title: "x" }, VIEWER)).status, 403);
  // Adding a member gives access; the change is audited.
  const members = (await call("GET", `/api/cases/${daCase.id}/members`)).data;
  assert.equal((await call("PUT", `/api/cases/${daCase.id}/members`, { members: [...members, { userId: "USR-kdavis", access: "view" }] })).status, 200);
  assert.equal((await call("GET", `/api/cases/${daCase.id}`, null, OUTSIDER)).status, 200);
  assert.equal((await call("PUT", `/api/cases/${daCase.id}/members`, { members: [...members, { userId: "USR-rokonkwo", access: "view" }] })).status, 400, "people from another office cannot be added");
  const audit = (await call("GET", `/api/cases/${daCase.id}/audit`)).data;
  assert.ok(audit.some((e) => e.action === "case.access_changed" && e.actor === DDA.name));

  // Wrong passwords lock the account.
  for (let i = 0; i < 5; i++) await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "nyaya" }, body: JSON.stringify({ username: "sliu", password: "wrong" }) });
  const locked = await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "nyaya" }, body: JSON.stringify({ username: "sliu", password: "nyaya-demo-2026" }) });
  // Even the right password is refused now: the username is paused and the account locked.
  assert.equal(locked.status, 429);
  assert.match((await locked.json()).error, /too many failed sign-ins/i);
  assert.equal((await call("GET", "/api/admin/users", null, SUP)).data.find((u) => u.username === "sliu").locked, true);
  // An administrator unlocks it (which also lifts the pause) and creates an account with a temporary password.
  assert.equal((await call("PATCH", "/api/admin/users/USR-sliu", { unlock: true })).status, 403, "only administrators");
  assert.equal((await call("PATCH", "/api/admin/users/USR-sliu", { unlock: true }, SUP)).status, 200);
  const back = await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "nyaya" }, body: JSON.stringify({ username: "sliu", password: "nyaya-demo-2026" }) });
  assert.equal(back.status, 200, "signs in straight after the unlock");
  const nu = await call("POST", "/api/admin/users", { username: "newdda", name: "N. Ew", role: "Deputy District Attorney", password: "temporary-pass-123" }, SUP);
  assert.equal(nu.status, 200, JSON.stringify(nu.data));
  const login = await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "nyaya" }, body: JSON.stringify({ username: "newdda", password: "temporary-pass-123" }) });
  assert.equal((await login.json()).mustChangePassword, true);
  assert.equal((await call("GET", "/api/admin/users", null, FIRM)).data.some((u) => u.username === "newdda"), false, "other office does not see it");
});
test("office templates: attorney approval, fixed wording locked, unapproved refused", async () => {
  const c = (await call("GET", "/api/cases")).data.find((x) => x.mode === "prosecution");
  const body = { title: "Office opposition", category: "Motions and briefs", mode: "prosecution", sections: [
    { heading: "Caption", fill: "fixed", text: "THE PEOPLE OF THE STATE, Plaintiff." },
    { heading: "Facts", fill: "record", builder: "facts", guide: "Reviewed facts." },
    { heading: "Argument", fill: "attorney", text: "argument" },
  ] };
  const t = (await call("POST", "/api/office/templates", body, PARA)).data;
  assert.equal(t.status, "draft");
  assert.equal((await call("POST", `/api/cases/${c.id}/documents`, { type: `office:${t.id}` })).status, 409, "unapproved template refused");
  assert.equal((await call("POST", `/api/office/templates/${t.id}/approve`, {}, PARA)).status, 403, "a paralegal cannot approve");
  const ok = await call("POST", `/api/office/templates/${t.id}/approve`, {});
  assert.equal(ok.data.status, "approved");
  assert.equal(ok.data.approvedBy, DDA.name);
  const listed = (await call("GET", `/api/cases/${c.id}/document-templates`)).data.office.find((x) => x.id === `office:${t.id}`);
  assert.equal(listed.status, "approved");

  const d = (await call("POST", `/api/cases/${c.id}/documents`, { type: `office:${t.id}` })).data;
  const doc = (await call("GET", `/api/documents/${d.id}`)).data.document;
  assert.equal(doc.sections[0].locked, true);
  assert.equal(doc.sections[0].body, "THE PEOPLE OF THE STATE, Plaintiff.");
  assert.match(doc.sections[1].body, /\[\[SRC-/);
  assert.match(doc.sections[2].body, /^\[ATTORNEY TO COMPLETE: argument\]$/);
  assert.equal(doc.generatedWith.officeTemplate, t.id);
  const edit = doc.sections.map((s, i) => (i === 0 ? { ...s, body: "Changed" } : s));
  const r1 = await call("PUT", `/api/documents/${d.id}`, { baseRevision: 1, sections: edit });
  assert.equal(r1.status, 400);
  assert.match(r1.data.error, /locked/);
  assert.equal((await call("PUT", `/api/documents/${d.id}`, { baseRevision: 1, sections: doc.sections.slice(1) })).status, 400, "locked section cannot be removed");
  const forged = doc.sections.map((s, i) => (i === 1 ? { ...s, locked: false, guide: "x" } : s));
  assert.equal((await call("PUT", `/api/documents/${d.id}`, { baseRevision: 1, sections: [...forged, { heading: "New", body: "n", locked: true }] })).status, 200);
  const after = (await call("GET", `/api/documents/${d.id}`)).data.document;
  assert.equal(after.sections.at(-1).locked, undefined, "the client cannot lock a section");
  assert.equal(after.sections[1].guide, "Reviewed facts.", "guidance comes from the server");

  // Editing an approved template sends it back for approval.
  const ed = (await call("PUT", `/api/office/templates/${t.id}`, { ...body, title: "Office opposition v2" })).data;
  assert.equal(ed.status, "draft");
  assert.equal(ed.version, 2);
  const audit = (await call("GET", "/api/office/audit")).data.filter((a) => a.target === t.id).map((a) => a.action);
  for (const a of ["template.created", "template.approved", "template.edited"]) assert.ok(audit.includes(a), a);
});

test("draft anything offline: formats, instructions pick relevant facts, review tables, precedent structure", async () => {
  const c = (await call("GET", "/api/cases")).data.find((x) => x.mode === "prosecution");
  const opts = (await call("GET", `/api/cases/${c.id}/document-templates`)).data;
  assert.ok(opts.builtIn.some((t) => t.id === "pc_declaration"));
  assert.ok(!opts.builtIn.some((t) => t.id === "demand_letter"), "professional templates hidden in a prosecution case");
  assert.equal((await call("POST", `/api/cases/${c.id}/documents`, { type: "custom", format: "memo" })).status, 400, "needs instructions or a title");
  const m = (await call("POST", `/api/cases/${c.id}/documents`, { type: "custom", format: "memo", title: "Laptop memo", instructions: "the laptop and the backpack" })).data;
  const memo = (await call("GET", `/api/documents/${m.id}`)).data.document;
  assert.deepEqual(memo.sections.map((s) => s.heading), ["Summary", "Facts", "Discussion", "Open questions"]);
  assert.match(memo.sections[1].body, /laptop/i);
  assert.equal(memo.generatedWith.format, "memo");
  assert.match(memo.sections[2].body, /^\[ATTORNEY TO COMPLETE: Analysis tied to the facts\.\]$/, "offline analysis is left for the attorney, not padded with facts");
  const mt = (await call("POST", `/api/cases/${c.id}/documents`, { type: "custom", format: "memo", title: "Memo with table", tableIds: [opts.tables[0].id] })).data;
  const mtd = (await call("GET", `/api/documents/${mt.id}`)).data.document;
  assert.deepEqual(mtd.sections.map((s) => s.heading), ["Summary", "Facts", "Discussion", "From the review tables", "Open questions"], "chosen tables get a section");

  const o = (await call("POST", `/api/cases/${c.id}/documents`, { type: "custom", format: "outline", title: "Witness outline", tableIds: [opts.tables[0].id] })).data;
  const outline = (await call("GET", `/api/documents/${o.id}`)).data.document;
  const topics = outline.sections.find((s) => s.heading === "Topics").body;
  assert.match(topics, /Witness and officer accounts — /);
  assert.match(topics, /\[\[SRC-/);

  const fd = new FormData();
  fd.append("files", new Blob(["# Background\nSome text here about it.\n\n# Analysis\nMore text follows here.\n\n# Recommendation\nFinal text here too."]), "Old memo.md");
  const pre = (await (await fetch(`${BASE}/api/office/precedents`, { method: "POST", body: fd, headers: await as(BASE, DDA) })).json())[0];
  assert.deepEqual(pre.headings, ["Background", "Analysis", "Recommendation"]);
  const fd2 = new FormData();
  fd2.append("files", new Blob(["# Background\nSome text here about it.\n\n# Analysis\nMore text follows here.\n\n# Recommendation\nFinal text here too."]), "Copy.md");
  assert.equal((await (await fetch(`${BASE}/api/office/precedents`, { method: "POST", body: fd2, headers: await as(BASE, DDA) })).json())[0].status, "duplicate");
  const pd = (await call("POST", `/api/cases/${c.id}/documents`, { type: "custom", format: "precedent", title: "Follow old memo", precedentIds: [pre.id] })).data;
  const pdoc = (await call("GET", `/api/documents/${pd.id}`)).data.document;
  assert.deepEqual(pdoc.sections.map((s) => s.heading), ["Background", "Analysis", "Recommendation"]);

  const ref = (await call("POST", `/api/cases/${c.id}/refine-instructions`, { instructions: "write something about the stop", docType: "Opposition" })).data;
  assert.equal(ref.mode, "offline");
  assert.match(ref.refined, /Document: Opposition/);
  assert.ok(ref.questions.some((q) => /Who will read it/.test(q)));

  const imp = new FormData();
  imp.append("file", new Blob(["I. INTRODUCTION\nText.\n\nII. STATEMENT OF FACTS\nText here."]), "Office form.txt");
  const sec = (await (await fetch(`${BASE}/api/office/import-sections`, { method: "POST", body: imp, headers: await as(BASE, DDA) })).json()).sections.map((s) => s.heading);
  assert.deepEqual(sec, ["I. INTRODUCTION", "II. STATEMENT OF FACTS"]);
});

test("incoming document offline: claims sorted into fact, law and argument; review; response outline", async () => {
  const c = (await call("GET", "/api/cases")).data.find((x) => x.mode === "prosecution");
  const text = [
    "Officer Reyes reports he was dispatched to 2218 Alder Court at 2107 hours.",
    "The defendant was wearing a bright orange hunting jacket with reflective stripes that night.",
    "The search was unlawful under People v. Smith, 12 Cal. 4th 345.",
    "The court should therefore suppress all evidence obtained after the stop.",
  ].join("\n");
  const r = await call("POST", `/api/cases/${c.id}/incoming`, { name: "Defense motion.txt", text, kind: "motion" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const [fact, missing, law, arg] = r.data.claims;
  assert.equal(fact.status, "supported");
  assert.ok(fact.passageIds.length);
  assert.equal(missing.status, "not_in_record");
  assert.equal(law.kind, "law");
  assert.equal(arg.kind, "argument");
  const rv = await call("PATCH", `/api/incoming/${r.data.id}/claims/${missing.id}`, { status: "contradicted", note: "Park describes a grey hoodie.", passageIds: [fact.passageIds[0], "SRC-fake.p1"] });
  const reviewed = rv.data.claims.find((x) => x.id === missing.id).review;
  assert.equal(reviewed.status, "contradicted");
  assert.deepEqual(reviewed.passageIds, [fact.passageIds[0]], "invented passage ids dropped");
  assert.equal(reviewed.by, DDA.name);
  const re = (await call("POST", `/api/incoming/${r.data.id}/recheck`, {})).data;
  assert.equal(re.claims.find((x) => x.text === missing.text).review.status, "contradicted", "reviews survive a recheck");
  const resp = (await call("POST", `/api/incoming/${r.data.id}/response`, {})).data;
  const doc = (await call("GET", `/api/documents/${resp.id}`)).data.document;
  assert.equal(doc.title, "People's Response to Defense Motion");
  assert.match(doc.sections.find((s) => s.heading === "Assertions Contrary to the Record").body, /bright orange hunting jacket/);
  assert.match(doc.sections.find((s) => s.heading === "Authority Relied On").body, /AUTHORITY NEEDED/);
  const list = (await call("GET", `/api/cases/${c.id}/incoming`)).data;
  assert.equal(list[0].reviewed, 1);
  assert.equal(list[0].counts.supported, 1);
});

test("selection rewrite offline explains that Claude is needed", async () => {
  const c = (await call("GET", "/api/cases")).data.find((x) => x.mode === "prosecution");
  const d = (await call("POST", `/api/cases/${c.id}/documents`, { type: "statement_of_facts" })).data;
  const doc = (await call("GET", `/api/documents/${d.id}`)).data.document;
  const s = doc.sections[1];
  const r = await call("POST", `/api/documents/${d.id}/suggestions`, { sectionId: s.id, instruction: "x", selection: { start: 0, end: 5, text: s.body.slice(0, 5) } });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /needs Claude/);
});

test("retention: closing starts the clock, legal hold blocks disposal, only admins act", async () => {
  const firm = (await call("GET", "/api/cases", null, FIRM)).data[0];
  assert.equal((await call("PATCH", `/api/cases/${firm.id}`, { status: "Closed - settled" }, FIRM)).status, 200);
  let r = (await call("GET", "/api/admin/retention", null, FIRM)).data;
  let row = r.cases.find((c) => c.id === firm.id);
  assert.equal(row.state, "retained");
  assert.ok(row.closedAt && row.dueAt > row.closedAt);
  const early = await call("POST", `/api/admin/retention/${firm.id}/dispose`, { confirm: firm.caseNumber }, FIRM);
  assert.equal(early.status, 400);
  assert.match(early.data.error, /retained until/);
  assert.equal((await call("GET", "/api/admin/retention", null, VIEWER)).status, 403);

  assert.equal((await call("PUT", `/api/cases/${firm.id}/hold`, { on: true }, FIRM)).status, 400, "a reason is required");
  assert.equal((await call("PUT", `/api/cases/${firm.id}/hold`, { on: true, reason: "Fee dispute notified" }, FIRM)).status, 200);
  row = (await call("GET", "/api/admin/retention", null, FIRM)).data.cases.find((c) => c.id === firm.id);
  assert.equal(row.state, "hold");
  const audit = (await call("GET", `/api/cases/${firm.id}/audit`, null, FIRM)).data;
  assert.ok(audit.some((e) => e.action === "case.hold_placed"));
  // Reopening clears the closing date.
  await call("PATCH", `/api/cases/${firm.id}`, { status: "Fact discovery" }, FIRM);
  assert.equal((await call("GET", `/api/cases/${firm.id}`, null, FIRM)).data.case.closedAt, null);
});

test("draft review: changes requested send it back with the reviewer's note", async () => {
  const c = (await call("GET", "/api/cases")).data.find((x) => x.mode === "prosecution");
  const d = (await call("POST", `/api/cases/${c.id}/documents`, { type: "blank", title: "Review me" })).data;
  assert.equal((await call("POST", `/api/documents/${d.id}/review`, { decision: "approve" }, SUP)).status, 409, "not sent for review");
  await call("PATCH", `/api/documents/${d.id}/status`, { status: "in_review", note: "Please check" });
  assert.equal((await call("POST", `/api/documents/${d.id}/review`, { decision: "changes" }, SUP)).status, 400, "a note is required");
  const back = await call("POST", `/api/documents/${d.id}/review`, { decision: "changes", note: "Add the 911 timing" }, SUP);
  assert.equal(back.data.status, "draft");
  assert.equal(back.data.changesRequested.note, "Add the 911 timing");
});

test("typed transcript for a recording becomes timecoded, attributed passages", async () => {
  const c = (await call("GET", "/api/cases")).data.find((x) => x.mode === "prosecution");
  const fd = new FormData();
  fd.append("files", new Blob([Buffer.from("fake video bytes")], { type: "video/mp4" }), "BWC-009.mp4");
  const [v] = await (await fetch(`${BASE}/api/cases/${c.id}/sources`, { method: "POST", headers: await as(BASE, DDA), body: fd })).json();
  assert.equal(v.status, "unsupported");
  assert.equal((await call("POST", `/api/sources/${v.id}/read`)).status, 400, "a video is not read as a scan");
  const noService = await call("POST", `/api/sources/${v.id}/transcribe`);
  assert.equal(noService.status, 400);
  assert.match(noService.data.error, /No transcription service/);
  const t = new FormData();
  t.append("text", "[00:00:03] OFFICER TRAN: Stop right there.\n[00:00:06] HALE: I found the bag by the dumpster.");
  t.append("preparedBy", "ABC Reporting");
  const r = await fetch(`${BASE}/api/sources/${v.id}/transcript`, { method: "POST", headers: await as(BASE, DDA), body: t });
  const s = await r.json();
  assert.equal(r.status, 200, JSON.stringify(s));
  assert.equal(s.textFrom.method, "manual");
  assert.equal(s.textFrom.preparedBy, "ABC Reporting");
  const ps = (await call("GET", `/api/cases/${c.id}`)).data.passages.filter((p) => p.sourceId === v.id);
  assert.deepEqual(ps.map((p) => [p.timecode, p.speaker]), [["00:00:03", "OFFICER TRAN"], ["00:00:06", "HALE"]]);
  // Once a source has text it is not replaced.
  const t2 = new FormData();
  t2.append("text", "x");
  assert.equal((await fetch(`${BASE}/api/sources/${v.id}/transcript`, { method: "POST", headers: await as(BASE, DDA), body: t2 })).status, 409);
});

test("administrators see and end sessions in their own office", async () => {
  await call("GET", "/api/cases", null, PARA); // make sure the paralegal is signed in
  const list = (await call("GET", "/api/admin/sessions", null, SUP)).data;
  const para = list.find((s) => s.name === PARA.name);
  assert.ok(para && para.device && list.some((s) => s.current));
  assert.ok(!list.some((s) => s.name === FIRM.name), "other office's sessions are not listed");
  assert.equal((await call("GET", "/api/admin/sessions")).status, 403);
  assert.equal((await call("DELETE", `/api/admin/sessions/${para.id}`, null, FIRM)).status, 404);
  assert.equal((await call("DELETE", `/api/admin/sessions/${para.id}`, null, SUP)).status, 200);
  assert.equal((await call("GET", "/api/cases", null, PARA)).status, 401, "signed out at the next request");
});

test("a damaged PDF is offered a typed transcript, not reading as a scan", async () => {
  const c = (await call("GET", "/api/cases")).data.find((x) => x.mode === "prosecution");
  const fd = new FormData();
  fd.append("files", new Blob([Buffer.from("%PDF-1.4 this is not really a pdf")], { type: "application/pdf" }), "Broken.pdf");
  const [b] = await (await fetch(`${BASE}/api/cases/${c.id}/sources`, { method: "POST", headers: await as(BASE, DDA), body: fd })).json();
  assert.equal(b.status, "failed");
  assert.match(b.error, /damaged/);
  const rec = (await call("GET", `/api/cases/${c.id}`)).data.sources.find((s) => s.id === b.id);
  assert.equal(rec.conversion, "manual");
  assert.equal((await call("POST", `/api/sources/${b.id}/read`)).status, 400);
});
