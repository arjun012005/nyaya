// Fixes made after the 2026-12-13 benchmark run: spoken and relative times,
// part-by-part contradiction scans, sharper review-table questions, case facts
// in law retrieval, law citations in drafts and incoming documents.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Never the real data folder: the core law library in law/core/ is used.
process.env.NYAYA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "nyaya-fixes-"));
const ai = await import("../../server/ai.js");
const { TEMPLATES } = await import("../../server/tables.js");
const { checkDocument } = await import("../../server/drafts.js");

test("spoken clock times are read as times", () => {
  assert.equal(ai.spokenToClock("quarter to eleven"), "10:45");
  assert.equal(ai.spokenToClock("quarter past four"), "4:15");
  assert.equal(ai.spokenToClock("half past ten"), "10:30");
  assert.equal(ai.spokenToClock("ten to seven"), "6:50");
  assert.equal(ai.spokenToClock("twenty-five past nine"), "9:25");
  assert.equal(ai.spokenToClock("quarter to one"), "12:45");
  assert.equal(ai.spokenToClock("eleven o'clock"), "11:00");
  assert.equal(ai.spokenToClock("midnight"), "0:00");
  assert.equal(ai.spokenToClock("half to six"), null);
  assert.equal(ai.timeToMinutes("quarter to eleven"), 645);
  assert.equal(ai.timeToMinutes("2300 hours"), 1380, "written times still work");
  assert.deepEqual(ai.timesIn("He followed them out at quarter to eleven and left at 2300 hours."), ["2300 hours", "quarter to eleven"]);
  assert.deepEqual(ai.timesIn("She waited ten minutes and then left."), [], "a duration is not a clock time");
});

test("a large case is split into source groups for the contradiction scan", () => {
  const sources = ["a", "b", "c", "d", "e"].map((id) => ({ id }));
  const sizes = { a: 150, b: 40, c: 300, d: 10, e: 0 };
  const passages = Object.entries(sizes).flatMap(([sourceId, n]) => Array.from({ length: n }, (_, i) => ({ id: `${sourceId}${i}`, sourceId })));
  const groups = ai.cxGroups(sources, passages);
  assert.deepEqual(groups, [["a", "b"], ["c"], ["d"]]);
  assert.ok(groups.flat().length === 4, "every source with passages is in exactly one group; empty ones are skipped");
  assert.equal(ai.CX_WHOLE, 400);
});

test("review-table questions say what does not count", () => {
  const cols = Object.fromEntries(TEMPLATES.witness_accounts.columns.map((c) => [c.id, c.question]));
  assert.match(cols.vantage, /home address/);
  assert.match(cols.vantage, /later review of recordings is not a vantage point/);
  assert.match(cols.identification, /speaker label are not identifications/);
  assert.match(cols.description, /demeanor/);
  assert.match(cols.property, /weapon used in the offense is not property/);
});

test("case facts help find the section that grades the offense", async () => {
  const caseRec = { title: "People v. Fixture (fictional)", matterType: "Battery with serious bodily injury", lawState: "CA" };
  const passages = [{ id: "SRC-x.p001", sourceId: "SRC-x", text: "Offense: battery with serious bodily injury. The victim's jaw was fractured." }];
  const withFacts = await ai.legalContext({ caseRec, question: "What is the definition of battery in the Penal Code?", passages, live: false });
  const ids = withFacts.passages.map((p) => p.id);
  assert.ok(ids.includes("LAW-CA-PEN-242.p1"), "the definition");
  assert.ok(ids.some((id) => id.startsWith("LAW-CA-PEN-243.")), `the grading section is found too: ${ids.join(" ")}`);
  assert.equal(ai.caseFacts(caseRec, [], "x"), "Battery with serious bodily injury People v. Fixture (fictional)");
});

test("draft cite check: law-library citations are verified against the library, not the record", () => {
  const rec = { passages: [{ id: "SRC-a.p001", sourceId: "SRC-a", text: "The rear window was broken." }], sources: [{ id: "SRC-a", name: "report.txt", status: "processed" }], assertions: [], contradictions: [] };
  const doc = { sections: [{ id: "S-1", heading: "Law", body: [
    "Burglary is entry with intent to commit theft under Penal Code section 459. [[LAW-CA-PEN-459.p1]]",
    "A made-up rule under Penal Code section 99999 applies. [[LAW-CA-PEN-459.p1]]",
    "Another rule applies here in full. [[LAW-CA-NOPE.p1]]",
    "Burglary also requires entry, see Penal Code section 460, without any citation.",
  ].join(" ") }] };
  const { issues } = checkDocument(doc, rec);
  const of = (code) => issues.filter((i) => i.code === code);
  assert.equal(of("unresolved").length, 0, "law IDs are not looked up in the case record");
  assert.equal(of("unresolved_law").length, 1);
  assert.equal(of("law_unverified").length, 1);
  assert.match(of("law_unverified")[0].message, /99999/);
  assert.equal(of("legal_unverified").length, 1, "uncited legal authority is still flagged");
  assert.ok(!issues.some((i) => i.code === "uncited" && /Penal Code section 459/.test(i.sentence)), "a statute cited to the library is a cited sentence");
});

test("incoming documents: statute citations are checked against the law library, case law is not", () => {
  const out = ai.annotateLawClaim({ kind: "law", text: "Under Penal Code section 459 and Penal Code section 99999, and People v. Smith (1990) 50 Cal.3d 1, the entry was lawful.", explanation: "Legal authority." }, "CA");
  assert.deepEqual(out.lawCheck.found, ["Penal Code section 459"]);
  assert.deepEqual(out.lawCheck.notFound, ["Penal Code section 99999"]);
  assert.ok(out.lawCheck.other.length >= 1);
  assert.match(out.explanation, /Not checked \(case law/);
  const fact = { kind: "fact", text: "The officer arrived at 9:30 p.m.", explanation: "" };
  assert.equal(ai.annotateLawClaim(fact, "CA"), fact, "factual claims are left alone");
});
