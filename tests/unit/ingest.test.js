import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tempDir, rmDir } from "../helpers/server.js";

const dir = tempDir("nyaya-unit-ingest-");
process.env.NYAYA_DATA_DIR = dir;
const store = await import("../../server/store.js");
const { splitPassages, sha256, ingestFile } = await import("../../server/ingest.js");
after(() => { store.close(); rmDir(dir); });
store.load();

const actor = { name: "Unit", role: "Paralegal" };

test("sha256 is hex SHA-256", () => {
  assert.equal(sha256(Buffer.from("abc")), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("splitPassages: blank lines separate paragraphs, numbered per page", () => {
  const out = splitPassages(["First para line one\nline two.\n\nSecond para."]);
  assert.deepEqual(out, [
    { page: 1, para: 1, text: "First para line one line two." },
    { page: 1, para: 2, text: "Second para." },
  ]);
});

test("splitPassages: [Page N] markers set the page and restart paragraph numbers", () => {
  const out = splitPassages(["[Page 1]\nA.\n\nB.\n[Page 2]\nC."]);
  assert.deepEqual(out.map((p) => [p.page, p.para, p.text]), [[1, 1, "A."], [1, 2, "B."], [2, 1, "C."]]);
});

test("splitPassages: timecoded transcript lines carry timecode and speaker", () => {
  const out = splitPassages(["[00:01:05] OFFICER REYES: Step out of the car.\n[00:01:09] Unintelligible."]);
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], { page: 1, para: 1, text: "Step out of the car.", timecode: "00:01:05", speaker: "OFFICER REYES" });
  assert.equal(out[1].timecode, "00:01:09");
  assert.equal(out[1].speaker, undefined);
});

test("splitPassages: long blocks are cut at sentence boundaries (<= ~450 chars + 1 sentence)", () => {
  const block = Array.from({ length: 30 }, (_, i) => `Sentence number ${i} is here.`).join(" ");
  const out = splitPassages([block]);
  assert.ok(out.length > 1);
  assert.equal(out.map((p) => p.text).join(" "), block);
  for (const p of out) assert.ok(p.text.length < 500, p.text.length);
});

test("splitPassages: CRLF and whitespace-only input", () => {
  assert.deepEqual(splitPassages(["a\r\nb\r\n\r\nc"]).map((p) => p.text), ["a b", "c"]);
  assert.deepEqual(splitPassages(["   \n\n  "]), []);
});

test("ingestFile: text source is processed into ordered, addressable passages", async () => {
  const s = await ingestFile({ caseId: "CASE-u", originalName: "stmt.txt", buffer: Buffer.from("One.\n\nTwo.\n\nThree."), mime: "text/plain", actor });
  assert.equal(s.status, "processed");
  assert.equal(s.passageCount, 3);
  const ps = store.all("passages", { sourceId: s.id });
  assert.deepEqual(ps.map((p) => p.id), [`${s.id}.p001`, `${s.id}.p002`, `${s.id}.p003`]);
  assert.ok(fs.existsSync(path.join(store.FILES_DIR, s.storedAs)));
  assert.equal(s.storedAs, `${s.sha256}.txt`);
  assert.ok(store.all("audit", { caseId: "CASE-u" }).some((a) => a.action === "source.ingested" && a.target === s.id));
});

test("ingestFile: identical bytes in the same case become a duplicate, not re-indexed", async () => {
  const buf = Buffer.from("Dup content.");
  const a = await ingestFile({ caseId: "CASE-d", originalName: "a.txt", buffer: buf, mime: "text/plain", actor });
  const b = await ingestFile({ caseId: "CASE-d", originalName: "b.txt", buffer: buf, mime: "text/plain", actor });
  assert.equal(b.status, "duplicate");
  assert.equal(b.duplicateOf, a.id);
  assert.equal(store.all("passages", { sourceId: b.id }).length, 0);
  // Same bytes in a different case are indexed normally.
  const c = await ingestFile({ caseId: "CASE-other", originalName: "a.txt", buffer: buf, mime: "text/plain", actor });
  assert.equal(c.status, "processed");
});

test("ingestFile: media is unsupported, empty text is empty, unknown binary is unsupported, corrupt pdf fails", async () => {
  const media = await ingestFile({ caseId: "CASE-m", originalName: "clip.mp4", buffer: Buffer.from("fake"), mime: "video/mp4", actor });
  assert.equal(media.status, "unsupported");
  const empty = await ingestFile({ caseId: "CASE-m", originalName: "blank.txt", buffer: Buffer.from("   \n "), mime: "text/plain", actor });
  assert.equal(empty.status, "empty");
  const bin = await ingestFile({ caseId: "CASE-m", originalName: "thing.exe", buffer: Buffer.from([0, 1, 2]), mime: "application/octet-stream", actor });
  assert.equal(bin.status, "unsupported");
  const pdf = await ingestFile({ caseId: "CASE-m", originalName: "bad.pdf", buffer: Buffer.from("%PDF-1.4\n%broken"), mime: "application/pdf", actor });
  assert.ok(["failed", "empty"].includes(pdf.status), pdf.status);
  for (const s of [media, empty, bin, pdf]) assert.ok(s.error, `${s.name} must explain its status`);
});
