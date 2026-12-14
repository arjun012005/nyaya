// End-to-end checks of Incoming documents, the Office library and version
// history: who may do what, other offices kept out, and nothing overwritten
// without a recoverable record. Runs the real server, offline.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DDA, PARA, SUP, FIRM, OUTSIDER, as } from "./helpers.js";

const PORT = 9100 + Math.floor(Math.random() * 100);
const BASE = `http://localhost:${PORT}`;
let server;
let dataDir;
let hale;

async function call(method, url, body, who = DDA) {
  const res = await fetch(BASE + url, { method, headers: { "Content-Type": "application/json", ...(await as(BASE, who)) }, body: body ? JSON.stringify(body) : undefined });
  const type = res.headers.get("content-type") || "";
  return { status: res.status, data: type.includes("json") ? await res.json() : Buffer.from(await res.arrayBuffer()) };
}
const auditOf = async (caseId) => (await call("GET", `/api/cases/${caseId}/audit`)).data;
const officeLog = async (who = DDA) => (await call("GET", "/api/office/audit", null, who)).data;

// Text of a .docx (document, header and footnotes), without a zip library:
// the parts are stored deflated, so inflate each entry.
import zlib from "node:zlib";
function docxText(buf) {
  const out = {};
  let i = 0;
  while ((i = buf.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]), i)) !== -1) {
    const method = buf.readUInt16LE(i + 8);
    const size = buf.readUInt32LE(i + 18);
    const nameLen = buf.readUInt16LE(i + 26);
    const extra = buf.readUInt16LE(i + 28);
    const name = buf.subarray(i + 30, i + 30 + nameLen).toString();
    const start = i + 30 + nameLen + extra;
    const data = buf.subarray(start, start + size);
    if (/^word\/(document|header\d*|footnotes)\.xml$/.test(name)) out[name] = (method === 8 ? zlib.inflateRawSync(data) : data).toString().replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    i = start + size;
  }
  return out;
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "nyaya-flow-"));
  server = spawn(process.execPath, ["server/index.js"], { env: { ...process.env, PORT: String(PORT), NYAYA_DATA_DIR: dataDir, NYAYA_OFFLINE: "1" }, stdio: ["ignore", "pipe", "pipe"] });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("server did not start")), 30000);
    server.stdout.on("data", (b) => { if (String(b).includes("Nyaya API on")) { clearTimeout(t); resolve(); } });
    server.on("exit", (code) => code && reject(new Error(`server exited ${code}`)));
  });
  hale = (await call("GET", "/api/cases")).data.find((c) => c.mode === "prosecution");
});

after(async () => {
  // Wait for the server to exit so Windows releases the database file.
  if (server && server.exitCode == null) await new Promise((r) => { server.once("exit", r); server.kill(); });
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test("incoming documents: checked, reviewed with history, archived and back, response drafted", async () => {
  const motion = "Defense motion to suppress.\n\nLinda Park told officers she saw a tall man in an orange hunting jacket leave the house. Officer Reyes arrived at 2114 hours. Mr. Hale was stopped without any description matching him. Under People v. Smith, 12 Cal. 4th 345, the detention was unlawful.";
  const up = await call("POST", `/api/cases/${hale.id}/incoming`, { name: "Defense motion to suppress", text: motion, kind: "motion", from: "Public Defender" });
  assert.equal(up.status, 200, JSON.stringify(up.data));
  const x = up.data;
  assert.ok(x.claims.length >= 3);
  assert.ok(x.claims.some((c) => c.kind === "law"), "the cited case is listed as authority to verify");

  // Outside the case or the office: not found.
  assert.equal((await call("GET", `/api/incoming/${x.id}`, null, OUTSIDER)).status, 404);
  assert.equal((await call("GET", `/api/incoming/${x.id}`, null, FIRM)).status, 404);
  assert.equal((await call("PATCH", `/api/incoming/${x.id}/claims/${x.claims[0].id}`, { status: "supported" }, FIRM)).status, 404);

  // A paralegal reviews a claim; an attorney changes the review. Both are kept.
  const fact = x.claims.find((c) => c.kind === "fact");
  assert.equal((await call("PATCH", `/api/incoming/${x.id}/claims/${fact.id}`, { status: "contradicted", note: "Park said grey hoodie" }, PARA)).status, 200);
  const changed = (await call("PATCH", `/api/incoming/${x.id}/claims/${fact.id}`, { status: "partly_supported", note: "Colour differs; the rest matches" })).data;
  const cl = changed.claims.find((c) => c.id === fact.id);
  assert.equal(cl.review.status, "partly_supported");
  assert.equal(cl.reviewHistory.length, 1);
  assert.equal(cl.reviewHistory[0].by, PARA.name);
  assert.equal(cl.reviewHistory[0].note, "Park said grey hoodie");
  const reviewEntries = (await auditOf(hale.id)).filter((e) => e.action === "incoming.claim_reviewed" && e.target === x.id);
  const last = reviewEntries[0];
  assert.equal(last.detail.before.by, PARA.name, "the audit log records the review that was replaced");
  assert.equal(last.detail.after.status, "partly_supported");

  // Re-checking keeps reviews on unchanged claims.
  const rechecked = (await call("POST", `/api/incoming/${x.id}/recheck`)).data;
  assert.equal(rechecked.claims.find((c) => c.text === fact.text).review.status, "partly_supported");
  assert.equal(rechecked.claims.find((c) => c.text === fact.text).reviewHistory.length, 1);

  // Archive, find it again, bring it back.
  assert.equal((await call("PATCH", `/api/incoming/${x.id}`, {})).status, 400, "an empty change is refused, not logged");
  assert.equal((await call("PATCH", `/api/incoming/${x.id}`, { status: "archived" })).status, 200);
  assert.ok(!(await call("GET", `/api/cases/${hale.id}/incoming`)).data.some((d) => d.id === x.id));
  assert.ok((await call("GET", `/api/cases/${hale.id}/incoming?all=1`)).data.some((d) => d.id === x.id && d.status === "archived"));
  assert.equal((await call("PATCH", `/api/incoming/${x.id}`, { status: "active" })).status, 200);
  assert.ok((await call("GET", `/api/cases/${hale.id}/incoming`)).data.some((d) => d.id === x.id));
  const actions = (await auditOf(hale.id)).filter((e) => e.target === x.id).map((e) => e.action);
  assert.ok(actions.includes("incoming.archived") && actions.includes("incoming.unarchived"));

  // Response outline: a new draft at revision 1, linked to the check.
  const r = await call("POST", `/api/incoming/${x.id}/response`);
  assert.equal(r.status, 200);
  assert.match(r.data.title, /^People's Response to/);
  const doc = (await call("GET", `/api/documents/${r.data.id}`)).data;
  assert.equal(doc.revisions.length, 1);
  assert.ok(doc.document.sections.some((s) => /Contrary to the Record|Only in Part/.test(s.heading)));
  const created = (await auditOf(hale.id)).find((e) => e.action === "document.created" && e.target === r.data.id);
  assert.equal(created.detail.incoming, x.id);
});

test("office library: template versions, four-eyes approval, restore, other offices kept out", async () => {
  const body = { title: "Office chronology memo", category: "Facts and chronology", mode: "prosecution", sections: [{ heading: "Purpose", fill: "fixed", text: "Prepared at the request of counsel." }, { heading: "Chronology", fill: "record", builder: "chronology" }] };
  const t1 = (await call("POST", "/api/office/templates", body, PARA)).data;
  assert.equal(t1.version, 1);
  assert.equal(t1.status, "draft");
  assert.equal((await call("POST", `/api/office/templates/${t1.id}/approve`, {}, PARA)).status, 403, "a paralegal cannot approve");

  // The attorney edits it: version 2, version 1 kept.
  const t2 = (await call("PUT", `/api/office/templates/${t1.id}`, { ...body, sections: [...body.sections, { heading: "Open questions", fill: "record", builder: "open" }] })).data;
  assert.equal(t2.version, 2);
  assert.equal(t2.versions.length, 1);
  assert.deepEqual(t2.versions[0].sections.map((s) => s.heading), ["Purpose", "Chronology"]);
  const same = (await call("PUT", `/api/office/templates/${t1.id}`, { ...body, sections: t2.sections })).data;
  assert.equal(same.version, 2, "saving without changes does not make a new version");

  // The attorney who wrote version 2 cannot approve it; the supervisor can.
  const own = await call("POST", `/api/office/templates/${t1.id}/approve`, {});
  assert.equal(own.status, 403);
  assert.match(own.data.error, /another attorney or supervisor/);
  assert.equal((await call("POST", `/api/office/templates/${t1.id}/approve`, {}, SUP)).status, 200);
  const d = await call("POST", `/api/cases/${hale.id}/documents`, { type: `office:${t1.id}` });
  assert.equal(d.status, 200, JSON.stringify(d.data));
  const draft = (await call("GET", `/api/documents/${d.data.id}`)).data.document;
  assert.match(draft.sections.find((s) => s.heading === "Purpose").body, /Prepared at the request of counsel\./, "fixed wording is copied exactly");

  // Restoring version 1 makes version 3, which must be approved before use.
  const t3 = (await call("POST", `/api/office/templates/${t1.id}/restore`, { version: 1, note: "Open questions section not wanted" }, SUP)).data;
  assert.equal(t3.version, 3);
  assert.equal(t3.status, "draft");
  assert.deepEqual(t3.sections.map((s) => s.heading), ["Purpose", "Chronology"]);
  assert.equal(t3.versions.length, 2);
  assert.equal((await call("POST", `/api/cases/${hale.id}/documents`, { type: `office:${t1.id}` })).status, 409, "unapproved versions cannot be used");
  const log = await officeLog();
  const restored = log.find((e) => e.action === "template.restored" && e.target === t1.id);
  assert.equal(restored.detail.restoredFrom, 1);
  const edited = log.find((e) => e.action === "template.edited" && e.target === t1.id);
  assert.deepEqual(edited.detail.changed, ["sections"]);

  // Archive and unarchive.
  assert.equal((await call("POST", `/api/office/templates/${t1.id}/archive`, {}, SUP)).status, 200);
  assert.ok(!(await call("GET", "/api/office/templates")).data.templates.some((t) => t.id === t1.id));
  assert.equal((await call("PUT", `/api/office/templates/${t1.id}`, body)).status, 409, "archived templates cannot be edited");
  assert.equal((await call("POST", `/api/office/templates/${t1.id}/unarchive`, {}, SUP)).status, 200);

  // The law firm cannot see or touch the DA office's template.
  assert.ok(!(await call("GET", "/api/office/templates?all=1", null, FIRM)).data.templates.some((t) => t.id === t1.id));
  assert.equal((await call("PUT", `/api/office/templates/${t1.id}`, body, FIRM)).status, 404);
  assert.equal((await call("POST", `/api/office/templates/${t1.id}/approve`, {}, FIRM)).status, 404);
});

test("office library: precedents deduplicated, archived and back, edits recorded", async () => {
  const fd = new FormData();
  fd.append("files", new Blob(["OPPOSITION\n\nIntroduction\n\nThe People oppose.\n\nArgument\n\nThe detention was lawful."], { type: "text/plain" }), "Old opposition.txt");
  fd.append("category", "Motions and briefs");
  const up = await (await fetch(`${BASE}/api/office/precedents`, { method: "POST", headers: await as(BASE, DDA), body: fd })).json();
  const p = up[0];
  assert.equal(p.status, "added");
  const fd2 = new FormData();
  fd2.append("files", new Blob(["OPPOSITION\n\nIntroduction\n\nThe People oppose.\n\nArgument\n\nThe detention was lawful."], { type: "text/plain" }), "Copy.txt");
  assert.equal((await (await fetch(`${BASE}/api/office/precedents`, { method: "POST", headers: await as(BASE, DDA), body: fd2 })).json())[0].status, "duplicate");

  assert.equal((await call("PATCH", `/api/office/precedents/${p.id}`, { description: "Dept. 12, granted" })).status, 200);
  assert.equal((await call("PATCH", `/api/office/precedents/${p.id}`, { status: "archived" })).status, 200);
  assert.ok(!(await call("GET", "/api/office/precedents")).data.some((x) => x.id === p.id));
  assert.ok((await call("GET", "/api/office/precedents?all=1")).data.some((x) => x.id === p.id));
  assert.equal((await call("PATCH", `/api/office/precedents/${p.id}`, { status: "active" })).status, 200);
  const log = (await officeLog()).filter((e) => e.target === p.id);
  const edit = log.find((e) => e.action === "precedent.edited");
  assert.equal(edit.detail.before.description, "");
  assert.equal(edit.detail.after.description, "Dept. 12, granted");
  assert.ok(log.some((e) => e.action === "precedent.archived") && log.some((e) => e.action === "precedent.unarchived"));

  assert.equal((await call("GET", `/api/office/precedents/${p.id}`, null, FIRM)).status, 404);
  assert.equal((await call("PATCH", `/api/office/precedents/${p.id}`, { status: "archived" }, FIRM)).status, 404);
});

test("drafts: every save is a revision, restore is a new revision, preview is not an export", async () => {
  const d = (await call("POST", `/api/cases/${hale.id}/documents`, { type: "chronology_memo" })).data;
  let doc = (await call("GET", `/api/documents/${d.id}`)).data;
  const original = doc.document.sections;
  const edited = original.map((s, i) => (i === 0 ? { ...s, body: `${s.body} Edited by the paralegal.` } : s));
  assert.equal((await call("PUT", `/api/documents/${d.id}`, { baseRevision: 1, sections: edited, note: "Paralegal edit" }, PARA)).status, 200);
  doc = (await call("GET", `/api/documents/${d.id}`)).data;
  assert.equal(doc.revisions.length, 2);
  assert.equal(doc.revisions.at(-1).by ?? doc.revisions[0].by, doc.revisions.at(-1).by);
  const rev1 = doc.revisions.find((r) => r.number === 1);
  assert.equal((await call("POST", `/api/documents/${d.id}/restore`, { revisionId: rev1.id, baseRevision: 2, note: "Undo" })).status, 200);
  doc = (await call("GET", `/api/documents/${d.id}`)).data;
  assert.equal(doc.revisions.length, 3, "restoring adds a revision; nothing is removed");
  assert.deepEqual(doc.document.sections.map((s) => s.body), original.map((s) => s.body));

  // Preview does not count as an export; a download does.
  const exportsBefore = (await auditOf(hale.id)).filter((e) => e.action === "export.docx" && e.target === d.id).length;
  const pv = await call("GET", `/api/documents/${d.id}/export.docx?revision=3&preview=1`);
  assert.equal(pv.status, 200);
  assert.equal((await auditOf(hale.id)).filter((e) => e.action === "export.docx" && e.target === d.id).length, exportsBefore);
  const dl = await call("GET", `/api/documents/${d.id}/export.docx?revision=3`);
  assert.equal((await auditOf(hale.id)).filter((e) => e.action === "export.docx" && e.target === d.id).length, exportsBefore + 1);
  assert.deepEqual(pv.data.subarray(0, 4), dl.data.subarray(0, 4));

  // An internal memo is marked as work product.
  const memo = docxText(dl.data);
  assert.match(memo["word/header1.xml"] ?? "", /CONFIDENTIAL — ATTORNEY WORK PRODUCT/);
  assert.match(memo["word/document.xml"], /MEMORANDUM/);
});

test("court filings get the court and attorney block; the law firm's memos say privileged", async () => {
  const opp = (await call("POST", `/api/cases/${hale.id}/documents`, { type: "opposition_suppression" })).data;
  const filing = docxText((await call("GET", `/api/documents/${opp.id}/export.docx`)).data);
  assert.match(filing["word/document.xml"], /SUPERIOR COURT OF THE STATE OF CALIFORNIA/);
  assert.match(filing["word/document.xml"], /COUNTY OF RIVERBEND/);
  assert.match(filing["word/document.xml"], /Attorneys for the People/);
  assert.match(filing["word/document.xml"], /THE PEOPLE OF THE STATE OF CALIFORNIA/);
  assert.doesNotMatch(filing["word/header1.xml"] ?? "", /WORK PRODUCT/, "documents for the court are not marked work product");

  const ramirez = (await call("GET", "/api/cases", null, FIRM)).data.find((c) => c.mode === "professional");
  const memo = (await call("POST", `/api/cases/${ramirez.id}/documents`, { type: "fact_memo" }, FIRM)).data;
  const out = docxText((await call("GET", `/api/documents/${memo.id}/export.docx`, null, FIRM)).data);
  assert.match(out["word/header1.xml"] ?? "", /PRIVILEGED &amp; CONFIDENTIAL — ATTORNEY WORK PRODUCT/);
  const letter = (await call("POST", `/api/cases/${ramirez.id}/documents`, { type: "client_update" }, FIRM)).data;
  const mail = docxText((await call("GET", `/api/documents/${letter.id}/export.docx`, null, FIRM)).data);
  assert.match(mail["word/header1.xml"] ?? "", /ATTORNEY-CLIENT COMMUNICATION/);
  const demand = (await call("POST", `/api/cases/${ramirez.id}/documents`, { type: "demand_letter" }, FIRM)).data;
  const dem = docxText((await call("GET", `/api/documents/${demand.id}/export.docx`, null, FIRM)).data);
  assert.doesNotMatch(dem["word/header1.xml"] ?? "", /PRIVILEGED/, "a letter to the other side is not marked privileged");
});
