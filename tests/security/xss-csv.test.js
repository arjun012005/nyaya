// XSS payloads are stored as text and escaped on every HTML surface; CSV
// exports must not let a cell run as a spreadsheet formula.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startServer, client, newCase, ROOT } from "../helpers/server.js";
import { toCsv } from "../../server/export.js";

let srv;
let api;
before(async () => {
  srv = await startServer();
  api = client(srv.url);
});
after(async () => srv?.stop());

const XSS = ['<script>alert("x1")</script>', '<img src=x onerror=alert("x2")>', '"><svg onload=alert("x3")>', "javascript:alert('x4')"];

test("XSS in uploaded text, file name and case title is stored verbatim as text", async () => {
  const c = await newCase(api, `Case ${XSS[0]} (fictional)`);
  const text = `Statement.\n\n${XSS.join("\n\n")}`;
  // No double quotes in the file name: fetch's FormData percent-encodes them.
  const fname = "<img src=x onerror=alert(2)>.txt";
  const [s] = await api.upload(c.id, [{ name: fname, text }]);
  const b = await api.get(`/api/cases/${c.id}`);
  assert.equal(b.case.title, `Case ${XSS[0]} (fictional)`);
  assert.equal(b.sources[0].name, fname);
  const texts = b.passages.filter((p) => p.sourceId === s.id).map((p) => p.text);
  for (const x of XSS) assert.ok(texts.includes(x), x);
  // JSON API responses are typed as JSON so a browser never renders them as HTML.
  const r = await api.call("GET", `/api/cases/${c.id}`);
  assert.match(r.headers.get("content-type"), /application\/json/);
});

test("XSS in table title and column labels/questions is stored as text; ids are slugged", async () => {
  const c = await newCase(api);
  const t = await api.post(`/api/cases/${c.id}/tables`, { title: XSS[0], columns: [{ label: XSS[1], question: XSS[2] }] });
  assert.equal(t.title, XSS[0]);
  assert.equal(t.columns[0].label, XSS[1].slice(0, 60));
  assert.equal(t.columns[0].question, XSS[2]);
  assert.match(t.columns[0].id, /^[a-z0-9_]+$/);
  const up = await api.patch(`/api/tables/${t.id}`, { addColumn: { label: XSS[2], question: XSS[3] } });
  assert.match(up.columns[1].id, /^[a-z0-9_]+$/);
});

test("HTML report escapes every user-controlled field", async () => {
  const c = await newCase(api, `Report ${XSS[0]}`);
  await api.patch(`/api/cases/${c.id}`, { caseNumber: XSS[1], jurisdiction: XSS[2], expected: [{ label: XSS[0], status: "missing", note: XSS[1] }] });
  const [s] = await api.upload(c.id, [{ name: "<img src=x onerror=alert(2)>.txt", text: `Intro.\n\n${XSS[0]}\n\n${XSS[1]}` }], { custodian: XSS[2], origin: XSS[0] });
  const p2 = `${s.id}.p002`;
  const p3 = `${s.id}.p003`;
  const a = await api.post(`/api/cases/${c.id}/assertions`, { text: XSS[0], support: [p2], kind: "inference" });
  await api.patch(`/api/assertions/${a.id}`, { action: "accept", note: XSS[1] });
  await api.post(`/api/cases/${c.id}/events`, { title: XSS[1], passageId: p2, claimedTime: XSS[2], note: XSS[0] });
  const i = await api.post(`/api/cases/${c.id}/issues`, { label: XSS[0], description: XSS[1], authority: XSS[2] });
  await api.patch(`/api/issues/${i.id}`, { addMissing: XSS[0], addQuestion: XSS[1] });
  await api.post(`/api/cases/${c.id}/contradictions`, { a: p2, b: p3, category: "ambiguity", description: XSS[0] });
  await api.post(`/api/cases/${c.id}/disclosures`, { passageId: p3, concern: "other_review", note: XSS[1] });
  const r = await api.call("GET", `/api/cases/${c.id}/export/report`);
  assert.equal(r.status, 200);
  assert.ok(!/<script>alert/i.test(r.raw), "raw <script> in report");
  assert.ok(!/<img src=x onerror/i.test(r.raw), "raw <img onerror> in report");
  assert.ok(!/<svg onload/i.test(r.raw), "raw <svg onload> in report");
  assert.ok(r.raw.includes("&lt;script&gt;alert(&quot;x1&quot;)&lt;/script&gt;"));
  // Only the report's own <style> block; no script tags at all.
  assert.ok(!/<script/i.test(r.raw));
});

test("web views use no raw-HTML sinks (dangerouslySetInnerHTML, innerHTML, eval ...)", () => {
  const files = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else if (/\.(jsx?|tsx?)$/.test(e.name)) files.push(f);
    }
  };
  walk(path.join(ROOT, "web", "src"));
  assert.ok(files.length > 0);
  const sinks = /dangerouslySetInnerHTML|\.innerHTML\s*=|\.outerHTML\s*=|insertAdjacentHTML|document\.write\s*\(|\beval\s*\(|new Function\s*\(/;
  const hits = [];
  for (const f of files) {
    fs.readFileSync(f, "utf8").split("\n").forEach((line, n) => {
      if (sinks.test(line)) hits.push(`${path.relative(ROOT, f)}:${n + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(hits, [], `raw HTML sinks found:\n${hits.join("\n")}`);
});

test("web views never put a data field straight into href/src (javascript: URLs)", () => {
  const files = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else if (/\.jsx?$/.test(e.name)) files.push(f);
    }
  };
  walk(path.join(ROOT, "web", "src"));
  const hits = [];
  for (const f of files) {
    fs.readFileSync(f, "utf8").split("\n").forEach((line, n) => {
      // href={x.url}, src={p.link}, href={s.text} etc. Template literals starting with "#" are app routes.
      if (/\b(href|src)=\{\s*[a-z]\w*\.(url|link|href|text|name|value|title|origin)\b/.test(line)) hits.push(`${path.relative(ROOT, f)}:${n + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(hits, []);
});

// --- CSV formula injection ------------------------------------------------------

const FORMULAS = ['=HYPERLINK("http://evil.example","open")', "+1+1", "-2+3", "@SUM(A1:A2)", "\t=1+1", "\r=1+1"];

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") { row.push(cell); cell = ""; } else if (ch === "\r" && text[i + 1] === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; i++; } else cell += ch;
  }
  row.push(cell);
  rows.push(row);
  return rows;
}

test("toCsv quotes commas, quotes and newlines (RFC 4180)", () => {
  const out = toCsv([["a,b", 'say "hi"', "line1\nline2", null, 3]]);
  assert.equal(out, '"a,b","say ""hi""","line1\nline2",,3');
  assert.deepEqual(parseCsv(out)[0], ["a,b", 'say "hi"', "line1\nline2", "", "3"]);
});

test("toCsv neutralises formula-leading cells", () => {
  for (const f of FORMULAS) {
    const [cell] = parseCsv(toCsv([[f]]))[0];
    assert.ok(!/^[=+\-@\t\r]/.test(cell), `cell starts with a formula trigger: ${JSON.stringify(cell)}`);
  }
});

test("ledger and manifest CSV exports neutralise formula payloads", async () => {
  const c = await newCase(api);
  const [s] = await api.upload(c.id, [{ name: '=HYPERLINK("http://evil.example").txt', text: "Plain passage." }], { custodian: "@SUM(1+1)" });
  await api.post(`/api/cases/${c.id}/assertions`, { text: FORMULAS[0], attributedTo: "+cmd|' /C calc'!A0", support: [`${s.id}.p001`] });
  for (const kind of ["ledger", "manifest"]) {
    const r = await api.call("GET", `/api/cases/${c.id}/export/${kind}.csv`);
    for (const row of parseCsv(r.raw).slice(1)) for (const cell of row) assert.ok(!/^[=+@\t\r]/.test(cell), `${kind}: ${JSON.stringify(cell)}`);
  }
});
