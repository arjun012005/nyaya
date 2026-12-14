// Exercises the Claude code paths (AI first draft, AI rewrite suggestions)
// end to end without a real API key: Nyaya is pointed at a local stand-in for
// the Messages API that returns structured output, including bad output
// (invented citations, dropped citations, added legal authority) so the
// server-side validation is tested too.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { DDA, as } from "./helpers.js";
import http from "node:http";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PORT = 8890 + Math.floor(Math.random() * 100);
const BASE = `http://localhost:${PORT}`;
const requests = [];
let mock;
let mockPort;
let server;
let dataDir;

function reply(task, record) {
  const ids = [...record.matchAll(/<passage id="([^"]+)"/g)].map((m) => m[1]);
  if (task.startsWith("Draft the document")) {
    const outline = task.split("<reviewed>")[0];
    const headings = [...outline.matchAll(/^- ([^:\n]+):/gm)].map((m) => m[1]);
    const lawId = task.match(/<law id="([^"]+)"/)?.[1];
    return {
      sections: headings.map((heading) => ({
        heading,
        paragraphs: [[
          { text: `Claude wrote this about ${heading}`, kind: "fact", passage_ids: [ids[0], "SRC-invented.p999"] },
          { text: "A statement with only an invented citation", kind: "fact", passage_ids: ["SRC-invented.p001"] },
          { text: "elements of burglary", kind: "authority_needed", passage_ids: [] },
          { text: "This section is organised by source", kind: "framing", passage_ids: [] },
          ...(lawId ? [{ text: "The statute defines the offense", kind: "law", passage_ids: [], law_ids: [lawId] }] : []),
          { text: "A rule stated from memory", kind: "law", passage_ids: [], law_ids: ["LAW-CA-PEN-99999.p1"] },
        ]],
      })),
    };
  }
  if (task.startsWith("Rewrite one section")) {
    if (task.includes("<selected>")) {
      const sel = task.split("<selected>\n")[1].split("\n</selected>")[0];
      const n = (task.match(/Earlier requests/) ? "again " : "");
      return { text: `${sel.replace(/^The laptop/, `The laptop ${n}(selected rewrite)`)}`, notes: "Rewrote the selection." };
    }
    const body = task.split("<section>\n")[1].split("\n</section>")[0];
    const cited = [...body.matchAll(/\[\[([^\]]+)\]\]/g)].map((m) => m[1]);
    // Keeps the first citation, drops the rest, invents one, adds law.
    return { text: `Rewritten concisely. [[${cited[0]}]] [[SRC-made-up.p042]] See People v. Smith, 12 Cal. 4th 345.`, notes: "Shortened the section." };
  }
  if (task.startsWith("A member of the case team")) {
    return { refined: "Refined: an opposition for the court, two pages.", questions: ["Which hearing date?"] };
  }
  if (task.startsWith("A document from outside")) {
    return { claims: [
      { text: "The officer arrived at 9:30 p.m.", kind: "fact", status: "contradicted", passage_ids: [ids[0]], explanation: "The record gives another time." },
      { text: "An invented fact", kind: "fact", status: "supported", passage_ids: ["SRC-fake.p001"], explanation: "x" },
      { text: "Under People v. Smith the search was unlawful.", kind: "law", status: "not_checked", passage_ids: [], explanation: "Authority." },
    ] };
  }
  if (task.startsWith("Extract from the source")) return { assertions: [], events: [] };
  if (task.startsWith("List the discrepancies")) {
    // One pair from this request's passages, so each part adds something.
    return { contradictions: ids.length > 1 ? [{ passage_a: ids[0], passage_b: ids.at(-1), category: "ambiguity", materiality: "material", description: "Mock difference." }] : [] };
  }
  throw new Error(`unexpected task: ${task.slice(0, 60)}`);
}

// Replies like the Messages API: a single JSON message, or (when the request
// asks to stream) the same message as server-sent events.
function sendClaude(res, body, data) {
  const text = JSON.stringify(data);
  const msg = { id: "msg_mock", type: "message", role: "assistant", model: body.model, content: [{ type: "text", text }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 } };
  if (!body.stream) {
    res.writeHead(200, { "content-type": "application/json", "request-id": "req_mock" });
    res.end(JSON.stringify(msg));
    return;
  }
  res.writeHead(200, { "content-type": "text/event-stream", "request-id": "req_mock" });
  const ev = (type, d) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`);
  ev("message_start", { message: { ...msg, content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 0 } } });
  ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
  for (let i = 0; i < text.length; i += 400) ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: text.slice(i, i + 400) } });
  ev("content_block_stop", { index: 0 });
  ev("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } });
  ev("message_stop", {});
  res.end();
}

before(async () => {
  mock = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      // Stand-in transcription service (OpenAI-compatible).
      if (req.url.includes("/audio/transcriptions")) {
        requests.push({ url: req.url, multipart: raw.slice(0, 2000) });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ language: "en", duration: 12.5, text: "x", segments: [{ start: 0.4, end: 3, text: " 911, what is your emergency?" }, { start: 65.2, end: 70, text: " Someone is in my neighbor's backyard." }] }));
        return;
      }
      const body = JSON.parse(raw || "{}");
      const first = body.messages?.[0]?.content?.[0];
      if (first && (first.type === "image" || first.type === "document")) {
        requests.push({ url: req.url, body });
        const data = { pages: [{ page: 1, text: "PROPERTY RECEIPT\n\nItem 1: silver Dell laptop [handwritten: serial on lid]\n\nReceived by [signature] [illegible]", illegible: 1 }, { page: 2, text: "[no text]", illegible: 0 }], notes: "Handwritten annotations on page 1." };
        sendClaude(res, body, data);

        return;
      }
      requests.push({ url: req.url, body });
      const [record, task] = body.messages[0].content.map((c) => c.text);
      const data = reply(task, record);
      sendClaude(res, body, data);

    });
  });
  await new Promise((r) => mock.listen(0, r));
  mockPort = mock.address().port;
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "nyaya-claude-"));
  const env = { ...process.env, PORT: String(PORT), NYAYA_DATA_DIR: dataDir, ANTHROPIC_API_KEY: "test-key", ANTHROPIC_BASE_URL: `http://127.0.0.1:${mockPort}`, NYAYA_TRANSCRIBE_URL: `http://127.0.0.1:${mockPort}/v1/audio/transcriptions`, NYAYA_TRANSCRIBE_KEY: "tx-key", NYAYA_CLAUDE_FEATURES: "" };
  delete env.NYAYA_OFFLINE;
  server = spawn(process.execPath, ["server/index.js"], { env, stdio: ["ignore", "pipe", "pipe"] });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("server did not start")), 30000);
    server.stdout.on("data", (b) => { if (String(b).includes("Nyaya API on")) { clearTimeout(t); resolve(); } });
    server.on("exit", (code) => reject(new Error(`server exited ${code}`)));
  });
});

after(async () => {
  // Wait for the server to exit so Windows releases the database file.
  if (server && server.exitCode == null) await new Promise((r) => { server.once("exit", r); server.kill(); });
  mock?.close();
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const call = async (method, url, body) => {
  const res = await fetch(BASE + url, { method, headers: { "Content-Type": "application/json", ...(await as(BASE, DDA)) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
};

test("server reports Claude mode", async () => {
  const s = (await call("GET", "/api/status")).data;
  assert.equal(s.ai.mode, "claude");
});

test("AI first draft: real citations kept, invented ones removed, placeholders formatted", async () => {
  const c = (await call("GET", "/api/cases")).data.find((x) => x.mode === "prosecution");
  const created = await call("POST", `/api/cases/${c.id}/documents`, { type: "chronology_memo", generate: true, instructions: "Focus on times." });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const req = requests.find((r) => r.body.messages[0].content[1].text.startsWith("Draft the document"));
  assert.ok(req, "Claude was called");
  assert.match(req.body.system, /Never supply case law/);
  assert.match(req.body.messages[0].content[1].text, /Focus on times\./);
  assert.ok(req.body.output_config.format.type === "json_schema");

  const { document: doc, revisions } = (await call("GET", `/api/documents/${created.data.id}`)).data;
  assert.equal(revisions[0].mode, "claude");
  assert.match(revisions[0].note, /Claude/);
  const body = doc.sections[0].body;
  assert.match(body, /Claude wrote this about Purpose\. \[\[SRC-[\w-]+\.p\d+\]\]/);
  assert.doesNotMatch(body, /SRC-invented/, "invented IDs never reach the document");
  assert.match(body, /A statement with only an invented citation\. \[GAP: no valid citation for this statement\]/);
  assert.match(body, /\[AUTHORITY NEEDED: elements of burglary\]/);
  assert.match(body, /This section is organised by source\./);
  assert.equal(doc.sections.length, 4);
  // Statutes come only from the law library offered with the request.
  const task = req.body.messages[0].content[1].text;
  const lawId = task.match(/<law id="([^"]+)"/)?.[1];
  assert.ok(lawId, "the case's state law is offered to the draft");
  assert.match(req.body.system, /kind "law"/);
  assert.ok(body.includes(`The statute defines the offense. [[${lawId}]]`), "a rule cited to the law library keeps its law citation");
  assert.match(body, /\[AUTHORITY NEEDED: A rule stated from memory\]/, "a rule without a law-library passage goes back to the attorney");
  assert.doesNotMatch(body, /LAW-CA-PEN-99999/);
});

test("AI rewrite: suggestion validated, accepted as a new attributed revision, stale suggestions refused", async () => {
  const c = (await call("GET", "/api/cases")).data.find((x) => x.mode === "prosecution");
  const d = (await call("POST", `/api/cases/${c.id}/documents`, { type: "statement_of_facts", generate: false })).data;
  let doc = (await call("GET", `/api/documents/${d.id}`)).data.document;
  const facts = doc.sections.find((s) => s.heading === "Facts");
  const passages = (await call("GET", `/api/cases/${c.id}/passages/search?q=laptop`)).data.map((p) => p.id);
  const sections = doc.sections.map((s) => (s.id === facts.id ? { ...s, body: `The laptop was in the backpack. [[${passages[0]}]] The box was too. [[${passages[1]}]]` } : s));
  assert.equal((await call("PUT", `/api/documents/${d.id}`, { baseRevision: 1, sections })).status, 200);

  const sg = await call("POST", `/api/documents/${d.id}/suggestions`, { sectionId: facts.id, instruction: "Make it more concise" });
  assert.equal(sg.status, 200, JSON.stringify(sg.data));
  assert.doesNotMatch(sg.data.proposed, /SRC-made-up/);
  assert.match(sg.data.proposed, new RegExp(`\\[\\[${passages[0]}\\]\\]`));
  const w = sg.data.warnings.join(" ");
  assert.match(w, /not passages in this case: SRC-made-up\.p042/);
  assert.match(w, new RegExp(`drops 1 citation\\(s\\) from the original: ${passages[1]}`));
  assert.match(w, /appears to add legal authority/);

  // Nothing changes until someone accepts.
  doc = (await call("GET", `/api/documents/${d.id}`)).data.document;
  assert.equal(doc.revision, 2);
  assert.equal(doc.suggestions.filter((s) => s.status === "pending").length, 1);

  const acc = await call("POST", `/api/documents/${d.id}/suggestions/${sg.data.id}/accept`, {});
  assert.equal(acc.status, 200, JSON.stringify(acc.data));
  assert.equal(acc.data.revision.number, 3);
  assert.equal(acc.data.revision.kind, "ai_accepted");
  const view = (await call("GET", `/api/documents/${d.id}`)).data;
  assert.equal(view.authorship[facts.id].kind, "ai_accepted");
  assert.equal(view.document.sections.find((s) => s.id === facts.id).body, sg.data.proposed);
  assert.equal((await call("POST", `/api/documents/${d.id}/suggestions/${sg.data.id}/accept`, {})).status, 409, "cannot accept twice");

  // A suggestion made before the section changed cannot be accepted.
  const sg2 = (await call("POST", `/api/documents/${d.id}/suggestions`, { sectionId: facts.id, instruction: "Formal tone" })).data;
  const edited = view.document.sections.map((s) => (s.id === facts.id ? { ...s, body: `${s.body} Edited by hand.` } : s));
  assert.equal((await call("PUT", `/api/documents/${d.id}`, { baseRevision: 3, sections: edited })).status, 200);
  const stale = await call("POST", `/api/documents/${d.id}/suggestions/${sg2.id}/accept`, {});
  assert.equal(stale.status, 409);
  assert.match(stale.data.error, /changed since this suggestion/);
  assert.equal((await call("POST", `/api/documents/${d.id}/suggestions/${sg2.id}/reject`, { note: "stale" })).status, 200);

  const audit = (await call("GET", `/api/cases/${c.id}/audit`)).data.filter((a) => a.target === d.id).map((a) => a.action);
  for (const a of ["document.suggestion_requested", "document.suggestion_accepted", "document.suggestion_rejected"]) assert.ok(audit.includes(a), a);
});

test("selection rewrite, follow-up refinement, and accept only change the selected text", async () => {
  const c = (await call("GET", "/api/cases")).data.find((x) => x.mode === "prosecution");
  const d = (await call("POST", `/api/cases/${c.id}/documents`, { type: "statement_of_facts", generate: false })).data;
  const doc = (await call("GET", `/api/documents/${d.id}`)).data.document;
  const facts = doc.sections.find((s) => s.heading === "Facts");
  const p = (await call("GET", `/api/cases/${c.id}/passages/search?q=laptop`)).data[0].id;
  const body = `Intro sentence stays. The laptop was in the bag. [[${p}]] Last sentence stays.`;
  await call("PUT", `/api/documents/${d.id}`, { baseRevision: 1, sections: doc.sections.map((s) => (s.id === facts.id ? { ...s, body } : s)) });
  const text = `The laptop was in the bag. [[${p}]]`;
  const start = body.indexOf(text);
  const wrong = await call("POST", `/api/documents/${d.id}/suggestions`, { sectionId: facts.id, instruction: "Tighten", selection: { start: 0, end: 5, text: "Wrong" } });
  assert.equal(wrong.status, 409, "selection must match the saved text");
  const sg = await call("POST", `/api/documents/${d.id}/suggestions`, { sectionId: facts.id, instruction: "Tighten", selection: { start, end: start + text.length, text } });
  assert.equal(sg.status, 200, JSON.stringify(sg.data));
  assert.match(sg.data.proposed, /^Intro sentence stays\. The laptop \(selected rewrite\)/);
  assert.match(sg.data.proposed, /Last sentence stays\.$/);
  const ref = await call("POST", `/api/documents/${d.id}/suggestions/${sg.data.id}/refine`, { instruction: "Even shorter" });
  assert.equal(ref.status, 200, JSON.stringify(ref.data));
  assert.deepEqual(ref.data.history, ["Tighten"]);
  assert.equal(ref.data.parent, sg.data.id);
  const view = (await call("GET", `/api/documents/${d.id}`)).data.document;
  assert.equal(view.suggestions.find((s) => s.id === sg.data.id).status, "superseded");
  assert.equal((await call("POST", `/api/documents/${d.id}/suggestions/${sg.data.id}/accept`, {})).status, 409, "superseded cannot be accepted");
  const acc = await call("POST", `/api/documents/${d.id}/suggestions/${ref.data.id}/accept`, {});
  assert.equal(acc.status, 200);
  assert.match(acc.data.revision.note, /a passage in "Facts": Tighten → Even shorter/);
  const req = requests.findLast((r) => r.body.messages[0].content[1].text.startsWith("Rewrite one section"));
  assert.match(req.body.messages[0].content[1].text, /Earlier requests on this text, already applied: "Tighten"/);
});

test("draft anything: instructions, tone, precedents and review tables reach Claude; refine instructions", async () => {
  const c = (await call("GET", "/api/cases")).data.find((x) => x.mode === "prosecution");
  const fd = new FormData();
  fd.append("files", new Blob(["OPPOSITION\n\nI. STATEMENT OF FACTS\nOn the night in question the officer saw...\n\nII. ARGUMENT\nThe stop was lawful."], { type: "text/plain" }), "Past opposition.txt");
  const up = await fetch(`${BASE}/api/office/precedents`, { method: "POST", headers: await as(BASE, DDA), body: fd });
  const pre = (await up.json())[0];
  assert.equal(pre.status, "added");
  const opts = (await call("GET", `/api/cases/${c.id}/document-templates`)).data;
  const table = opts.tables[0];
  assert.ok(table, "case has a review table");
  const r = await call("POST", `/api/cases/${c.id}/documents`, { type: "custom", format: "brief", title: "Opposition", instructions: "Oppose the motion to suppress.", tone: "formal", length: "short", precedentIds: [pre.id], tableIds: [table.id] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const req = requests.findLast((x) => x.body.messages[0].content[1].text.startsWith('Draft the document "Opposition"'));
  const task = req.body.messages[0].content[1].text;
  assert.match(task, /Tone: Formal, for a court or agency\./);
  assert.match(task, /<precedent name="Past opposition.txt">/);
  assert.match(task, /Never copy facts, names, dates, amounts or citations from a precedent/);
  assert.match(task, /kind="table"/);
  assert.doesNotMatch(task, /- Introduction:/, "attorney-only sections are not sent for writing");
  const doc = (await call("GET", `/api/documents/${r.data.id}`)).data.document;
  assert.match(doc.sections[0].body, /ATTORNEY TO COMPLETE/);
  assert.deepEqual(doc.generatedWith.precedents.map((p) => p.name), ["Past opposition.txt"]);
  const ref = await call("POST", `/api/cases/${c.id}/refine-instructions`, { instructions: "oppose it", tone: "formal" });
  assert.equal(ref.data.mode, "claude");
  assert.deepEqual(ref.data.questions, ["Which hearing date?"]);
});

test("incoming document: Claude claims validated against the record", async () => {
  const c = (await call("GET", "/api/cases")).data.find((x) => x.mode === "prosecution");
  const r = await call("POST", `/api/cases/${c.id}/incoming`, { name: "Defense motion", text: "The officer arrived at 9:30 p.m. Something else." });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.mode, "claude");
  const [a, b, law] = r.data.claims;
  assert.equal(a.status, "contradicted");
  assert.equal(a.passageIds.length, 1);
  assert.equal(b.status, "not_in_record", "a claim citing only invented passages is not treated as supported");
  assert.deepEqual(b.passageIds, []);
  assert.equal(law.kind, "law");
  assert.ok(law.lawCheck, "law claims are checked against the law library");
  assert.match(law.explanation, /Not checked \(case law/);
});

test("scans are read by Claude and recordings transcribed, only when a person asks", async () => {
  const c = (await call("GET", "/api/cases")).data.find((x) => x.mode === "prosecution");
  const fd = new FormData();
  fd.append("files", new Blob([Buffer.from("89504e470d0a1a0a00", "hex")], { type: "image/png" }), "Property receipt.png");
  fd.append("files", new Blob([Buffer.from("ID3 fake audio")], { type: "audio/mpeg" }), "911 call.mp3");
  const up = await (await fetch(`${BASE}/api/cases/${c.id}/sources`, { method: "POST", headers: await as(BASE, DDA), body: fd })).json();
  const [img, audio] = up;
  assert.equal(img.status, "unsupported");
  assert.equal(requests.filter((r) => r.body?.messages?.[0]?.content?.[0]?.type === "image").length, 0, "nothing sent on upload");
  const rec = (await call("GET", `/api/cases/${c.id}`)).data;
  assert.equal(rec.sources.find((s) => s.id === img.id).conversion, "ocr");
  assert.equal(rec.sources.find((s) => s.id === audio.id).conversion, "transcribe");
  assert.equal((await call("GET", "/api/status")).data.transcription.configured, true);

  // Wrong kind of conversion is refused.
  assert.equal((await call("POST", `/api/sources/${img.id}/transcribe`)).status, 400);

  const read = await call("POST", `/api/sources/${img.id}/read`);
  assert.equal(read.status, 200, JSON.stringify(read.data));
  assert.equal(read.data.status, "processed");
  assert.equal(read.data.textFrom.method, "ocr");
  assert.equal(read.data.textFrom.illegible, 1);
  const ocrReq = requests.find((r) => r.body?.messages?.[0]?.content?.[0]?.type === "image");
  assert.equal(ocrReq.body.messages[0].content[0].source.media_type, "image/png");
  let passages = (await call("GET", `/api/cases/${c.id}`)).data.passages.filter((p) => p.sourceId === img.id);
  assert.ok(passages.some((p) => /silver Dell laptop/.test(p.text)));
  assert.ok(passages.every((p) => p.page === 1), "blank second page has no passages");
  assert.equal((await call("POST", `/api/sources/${img.id}/read`)).status, 409, "text is never replaced once it exists");

  const tx = await call("POST", `/api/sources/${audio.id}/transcribe`);
  assert.equal(tx.status, 200, JSON.stringify(tx.data));
  assert.equal(tx.data.textFrom.method, "transcription");
  const txReq = requests.find((r) => r.url.includes("/audio/transcriptions"));
  assert.match(txReq.multipart, /verbose_json/);
  passages = (await call("GET", `/api/cases/${c.id}`)).data.passages.filter((p) => p.sourceId === audio.id);
  assert.deepEqual(passages.map((p) => p.timecode), ["00:00:00", "00:01:05"]);
  const audit = (await call("GET", `/api/cases/${c.id}/audit`)).data;
  assert.equal(audit.filter((e) => e.action === "source.text_added").length, 2);
});

test("a case too large for one request is scanned for contradictions in parts, covering every source", async () => {
  const c = (await call("POST", "/api/cases", { mode: "prosecution", title: "People v. Large File (fictional)" })).data;
  const fd = new FormData();
  for (const n of [1, 2, 3]) {
    const text = Array.from({ length: 170 }, (_, i) => `Statement ${n}, paragraph ${i + 1}: the witness describes event number ${i + 1} at the scene.`).join("\n\n");
    fd.append("files", new Blob([text], { type: "text/plain" }), `witness-${n}.txt`);
  }
  const up = await fetch(`${BASE}/api/cases/${c.id}/sources`, { method: "POST", headers: await as(BASE, DDA), body: fd });
  assert.equal(up.status, 200);
  const passages = (await call("GET", `/api/cases/${c.id}`)).data.passages;
  assert.ok(passages.length > 400, `fixture has ${passages.length} passages`);
  const before = requests.length;
  const r = await call("POST", `/api/cases/${c.id}/contradictions/scan`, { full: true });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const scans = requests.slice(before).filter((q) => q.body.messages?.[0]?.content?.[1]?.text?.startsWith("List the discrepancies"));
  assert.ok(scans.length >= 2, `checked in ${scans.length} parts`);
  assert.ok(scans.every((q, i) => q.body.messages[0].content[1].text.includes(`this is part ${i + 1} of ${scans.length}`)));
  for (const name of ["witness-1.txt", "witness-2.txt", "witness-3.txt"]) {
    assert.ok(scans.some((q) => q.body.messages[0].content[1].text.includes(`"${name}"`)), `${name} is the focus of a part`);
  }
});
