// Offline (no API key) paths of server/ai.js. NYAYA_OFFLINE=1 guarantees no
// network call even if credentials exist on this machine.
import test from "node:test";
import assert from "node:assert/strict";

process.env.NYAYA_OFFLINE = "1";
const ai = await import("../../server/ai.js");

const caseRec = { id: "CASE-t", title: "People v. Test (fictional)", mode: "prosecution", jurisdiction: "Fictional" };
const sources = [
  { id: "SRC-ir", name: "Incident report.txt", custodian: "Records" },
  { id: "SRC-w", name: "Witness.txt", custodian: "Officer" },
  { id: "SRC-dep", name: "Deposition.txt", custodian: "" },
];
const passages = [
  { id: "SRC-ir.p001", sourceId: "SRC-ir", text: "At 2107 hours I was dispatched to 12 Elm Way. I arrived on scene at 2114 hours." },
  { id: "SRC-ir.p002", sourceId: "SRC-ir", text: "The suspect wore a grey hooded sweatshirt and carried a black backpack." },
  { id: "SRC-ir.p003", sourceId: "SRC-ir", text: "A silver laptop was recovered from the backpack and booked as evidence." },
  { id: "SRC-w.p001", sourceId: "SRC-w", text: "At about 9:30 p.m. I heard a loud crack.", speaker: null },
  { id: "SRC-w.p002", sourceId: "SRC-w", text: "It was dark and the streetlight was out." },
  { id: "SRC-dep.p001", sourceId: "SRC-dep", text: "Q. What was he wearing?" },
  { id: "SRC-dep.p002", sourceId: "SRC-dep", text: "A. A green raincoat and a red cap." },
  // Filler so the per-source BM25 corpus has a realistic size (see F-05).
  ...["Report reviewed by Sergeant Lowe.", "Copies sent to the records unit.", "Property receipt issued to the owner.", "Scene photographs were taken.", "Neighbours were canvassed.", "Supplemental report to follow."].flatMap((t, i) => [
    { id: `SRC-ir.p1${i}`, sourceId: "SRC-ir", text: t },
    { id: `SRC-dep.p1${i}`, sourceId: "SRC-dep", text: `Q. Counsel asked about item ${i}. ${t}` },
  ]),
];

test("aiStatus is offline when NYAYA_OFFLINE=1", () => {
  const s = ai.aiStatus();
  assert.equal(s.mode, "offline");
  assert.equal(s.model, null);
  assert.ok(s.reason);
});

test("MODEL defaults to claude-opus-5-5", () => {
  if (process.env.NYAYA_MODEL) return;
  assert.equal(ai.MODEL, "claude-opus-5-5");
});

test("timeToMinutes parses all supported formats", () => {
  assert.equal(ai.timeToMinutes("2107 hours"), 21 * 60 + 7);
  assert.equal(ai.timeToMinutes("21:14"), 21 * 60 + 14);
  assert.equal(ai.timeToMinutes("9:30 p.m."), 21 * 60 + 30);
  assert.equal(ai.timeToMinutes("9:30 am"), 9 * 60 + 30);
  assert.equal(ai.timeToMinutes("12:05 a.m."), 5);
  assert.equal(ai.timeToMinutes("12:05 pm"), 12 * 60 + 5);
  assert.equal(ai.timeToMinutes("9 pm"), 21 * 60);
  assert.equal(ai.timeToMinutes("12 am"), 0);
  assert.equal(ai.timeToMinutes("noon"), 12 * 60, "spoken times are read (benchmark fix, 2026-12-13)");
  assert.equal(ai.timeToMinutes("quarter to eleven"), 10 * 60 + 45);
  assert.equal(ai.timeToMinutes(""), null);
  assert.equal(ai.timeToMinutes(undefined), null);
});

test("CX_CATEGORIES lists the six categories", () => {
  assert.deepEqual(ai.CX_CATEGORIES, ["direct_conflict", "changed_recollection", "omission", "ambiguity", "different_vantage_point", "non_comparable_time"]);
});

test("answerQuestion offline returns cited verbatim excerpts", async () => {
  const r = await ai.answerQuestion({ caseRec, sources, passages, question: "What was recovered from the backpack?" });
  assert.equal(r.mode, "offline");
  assert.equal(r.abstained, false);
  assert.ok(r.sentences.length >= 1 && r.sentences.length <= 5);
  assert.equal(r.sentences[0].passageIds[0], "SRC-ir.p003");
  for (const s of r.sentences) {
    assert.equal(s.kind, "excerpt");
    assert.equal(s.passageIds.length, 1);
    assert.equal(s.text, passages.find((p) => p.id === s.passageIds[0]).text, "excerpt must be verbatim");
  }
});

test("answerQuestion offline abstains when nothing matches", async () => {
  const r = await ai.answerQuestion({ caseRec, sources, passages, question: "zebra xylophone" });
  assert.equal(r.abstained, true);
  assert.deepEqual(r.sentences, []);
  assert.ok(r.gaps.length);
});

test("extractFromSource offline: one assertion + event per timed sentence, own passages only", async () => {
  const r = await ai.extractFromSource({ caseRec, sources, source: sources[0], passages });
  assert.equal(r.mode, "offline");
  assert.equal(r.events.length, 2);
  assert.deepEqual(r.events.map((e) => e.time), ["21:07", "21:14"]);
  assert.deepEqual(r.events.map((e) => e.time_text), ["2107 hours", "2114 hours"]);
  for (const e of r.events) assert.deepEqual(e.passage_ids, ["SRC-ir.p001"]);
  assert.equal(r.assertions.length, 2);
  for (const a of r.assertions) {
    assert.equal(a.attributed_to, "Records");
    assert.ok(a.passage_ids.every((id) => id.startsWith("SRC-ir.")));
  }
});

test("extractFromSource offline: 12h times normalised to 24h", async () => {
  const r = await ai.extractFromSource({ caseRec, sources, source: sources[1], passages });
  assert.equal(r.events.length, 1);
  assert.equal(r.events[0].time, "21:30");
  assert.equal(r.events[0].time_text, "9:30 p.m.");
});

test("findContradictions offline: only differing times on the same event, across sources", async () => {
  const events = [
    { title: "Crack heard", state: "unreviewed", supports: [{ passageId: "SRC-ir.p001", claimedTime: "2107 hours" }, { passageId: "SRC-w.p001", claimedTime: "9:30 p.m." }] },
    { title: "Same source", state: "unreviewed", supports: [{ passageId: "SRC-ir.p001", claimedTime: "2107 hours" }, { passageId: "SRC-ir.p002", claimedTime: "2130 hours" }] },
    { title: "Close enough", state: "unreviewed", supports: [{ passageId: "SRC-ir.p001", claimedTime: "2107 hours" }, { passageId: "SRC-w.p001", claimedTime: "9:08 p.m." }] },
    { title: "Rejected", state: "rejected", supports: [{ passageId: "SRC-ir.p001", claimedTime: "2107 hours" }, { passageId: "SRC-w.p001", claimedTime: "11 pm" }] },
  ];
  const r = await ai.findContradictions({ caseRec, sources, passages, events });
  assert.equal(r.mode, "offline");
  assert.equal(r.contradictions.length, 1);
  const [x] = r.contradictions;
  assert.equal(x.passage_a, "SRC-ir.p001");
  assert.equal(x.passage_b, "SRC-w.p001");
  assert.equal(x.category, "non_comparable_time");
  assert.match(x.description, /23 minutes apart/);
  assert.ok(r.note);
});

test("findContradictions offline with no events finds nothing", async () => {
  const r = await ai.findContradictions({ caseRec, sources, passages });
  assert.deepEqual(r.contradictions, []);
});

test("fillReviewRow offline: time column collects timed sentences", async () => {
  const cols = [{ id: "times", label: "Times stated", kind: "time", question: "What times does this source state?" }];
  const r = await ai.fillReviewRow({ caseRec, sources, source: sources[0], passages, columns: cols });
  assert.equal(r.mode, "offline");
  const [c] = r.cells;
  assert.equal(c.status, "filled");
  assert.deepEqual(c.passageIds, ["SRC-ir.p001"]);
  assert.match(c.value, /2107 hours/);
});

test("fillReviewRow offline: text column cites the best passage, not_stated when nothing matches", async () => {
  const cols = [
    { id: "description", label: "Suspect description", kind: "text", question: "How does this source describe the suspect's clothing?" },
    { id: "weapon", label: "Weapon", kind: "text", question: "What weapon is mentioned?" },
  ];
  const r = await ai.fillReviewRow({ caseRec, sources, source: sources[0], passages, columns: cols });
  const [desc, weapon] = r.cells;
  assert.equal(desc.status, "filled");
  assert.deepEqual(desc.passageIds, ["SRC-ir.p002"]);
  assert.match(desc.value, /grey hooded sweatshirt/);
  assert.equal(weapon.status, "not_stated");
  assert.deepEqual(weapon.passageIds, []);
});

test("fillReviewRow offline: Q/A pairs are returned together", async () => {
  const cols = [{ id: "description", label: "Clothing", kind: "text", question: "What was he wearing? raincoat" }];
  const r = await ai.fillReviewRow({ caseRec, sources, source: sources[2], passages, columns: cols });
  assert.deepEqual(r.cells[0].passageIds, ["SRC-dep.p001", "SRC-dep.p002"]);
  assert.match(r.cells[0].value, /^Q\. .* A\. /);
});

test("fillReviewRow offline: a source with no time sentences gives not_stated for time columns", async () => {
  const cols = [{ id: "times", label: "Times", kind: "time", question: "What times?" }];
  const r = await ai.fillReviewRow({ caseRec, sources, source: sources[2], passages, columns: cols });
  assert.equal(r.cells[0].status, "not_stated");
});

test("fillReviewRow offline: a clear single-term match in a short source still fills", async () => {
  const small = [
    { id: "S.p001", sourceId: "S", text: "The suspect wore a grey hooded sweatshirt and carried a black backpack." },
    { id: "S.p002", sourceId: "S", text: "A silver laptop was recovered." },
  ];
  const cols = [{ id: "description", label: "Suspect description", kind: "text", question: "How does this source describe the suspect's appearance and clothing?" }];
  const r = await ai.fillReviewRow({ caseRec, sources: [{ id: "S", name: "s.txt" }], source: { id: "S", name: "s.txt" }, passages: small, columns: cols });
  assert.equal(r.cells[0].status, "filled");
});

test("adversarialReview offline returns the five fixed prompts with no citations", async () => {
  const r = await ai.adversarialReview({ caseRec, sources, passages, theory: "" });
  assert.equal(r.mode, "offline");
  assert.deepEqual(r.items.map((i) => i.category), ["alternative_explanation", "facts_that_do_not_fit", "untested_assumption", "missing_evidence", "next_question"]);
  assert.ok(r.items.every((i) => i.passage_ids.length === 0));
});
