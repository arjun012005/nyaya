// Suppression checklist engine (server/suppression.js), run on the core law
// library that ships with the repo (a throwaway data folder, so no download).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nyaya-sup-"));
process.env.NYAYA_DATA_DIR = dir;
const law = await import("../../server/law.js");
const suppression = await import("../../server/suppression.js");
after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

const P = (id, sourceId, text) => ({ id, sourceId, text });
const caseRec = { title: "People v. Dana Quill (fictional)", lawState: "CA" };
const passages = [
  P("S1.p1", "S1", "At 2210 hours I activated my emergency lights and stopped the vehicle for weaving across the lane line."),
  P("S1.p2", "S1", "The driver, Dana Quill, had slurred speech and an odor of an alcoholic beverage. Quill stated, \"I had two beers.\""),
  P("S1.p3", "S1", "A preliminary alcohol screening (PAS) test showed 0.10. I arrested Quill at 2231 hours."),
  P("S2.p1", "S2", "The store's loss prevention agent held the bag until officers arrived."),
  P("S3.p1", "S3", "The witness viewed a six-photo lineup and picked photo 3, saying she was fairly sure."),
];
const items = (r) => Object.fromEntries(r.items.map((x) => [x.id, x]));

test("the core library holds every statute the checklist cites", () => {
  assert.equal(law.libraryStatus("CA").full, false, "this test runs on the core library");
  assert.deepEqual(law.checklistProblems("CA"), []);
  const list = law.checklists("CA");
  assert.ok(list.suppression.length >= 12);
  for (const x of list.suppression) assert.ok(x.why && x.facts.length, `${x.id} has a reason and facts to confirm`);
});

test("defendant names come from the case title", () => {
  assert.deepEqual(suppression.defendantNames({ title: "People v. Desmond Okafor (fictional benchmark)" }), ["Okafor", "Desmond Okafor"]);
  assert.deepEqual(suppression.defendantNames({ title: "State v. Lee" }), ["Lee"]);
  assert.deepEqual(suppression.defendantNames({ title: "Harbor Lease dispute" }), []);
});

test("areas the record raises are listed with their passages, the rest are not", () => {
  const r = suppression.review({ caseRec, passages });
  assert.equal(r.available, true);
  const x = items(r);
  for (const id of ["SUP-STOP", "SUP-ARREST", "SUP-MIRANDA", "SUP-VOLUNTARY", "SUP-CHEMICAL", "SUP-PRIVATE", "SUP-ID"]) assert.ok(x[id].raised, `${id} raised`);
  for (const id of ["SUP-HOME", "SUP-WARRANT", "SUP-CONSENT", "SUP-COUNSEL"]) assert.equal(x[id].raised, false, `${id} not raised`);
  assert.ok(x["SUP-STOP"].passageIds.includes("S1.p1"));
  assert.ok(x["SUP-MIRANDA"].passageIds.includes("S1.p2"), "the defendant's own words raise Miranda");
  assert.deepEqual(x["SUP-CHEMICAL"].law, ["LAW-CA-VEH-23612.p1"]);
  assert.deepEqual(x["SUP-ID"].law, ["LAW-CA-PEN-859.7.p1"]);
  assert.equal(x["SUP-HOME"].passageIds.length, 0);
});

test("facts to confirm say what the record mentions and what is missing", () => {
  const id = items(suppression.review({ caseRec, passages }))["SUP-ID"];
  const fact = (re) => id.facts.find((f) => re.test(f.text));
  assert.equal(fact(/type of procedure/).found, true);
  assert.equal(fact(/confidence/).found, true, "'fairly sure' is the witness's confidence");
  assert.equal(fact(/blind administration/).found, false, "nothing says the administrator did not know the suspect");
  assert.deepEqual(fact(/blind administration/).passageIds, []);
});

test("voluntariness needs the defendant's own statement in the same passage as the condition", () => {
  const noStatement = passages.filter((p) => p.id !== "S1.p2").concat(P("S4.p1", "S4", "A bystander was intoxicated and slurred his words."));
  const x = items(suppression.review({ caseRec, passages: noStatement }));
  assert.equal(x["SUP-MIRANDA"].raised, false);
  assert.equal(x["SUP-VOLUNTARY"].raised, false);
});

test("a witness who identified someone they know is not an identification procedure", () => {
  const x = items(suppression.review({ caseRec, passages: [P("A.p1", "A", "The caller identified her neighbor Erik as the man on the porch.")] }));
  assert.equal(x["SUP-ID"].raised, false);
});

test("decisions are shown with the item and new material after a decision is counted", () => {
  const decided = { ...caseRec, suppression: { "SUP-ID": { status: "not_applicable", note: "Witness knows him.", by: "A. Lawyer", at: "2026-12-14T00:00:00Z", passageIds: ["S3.p1"] } } };
  let id = items(suppression.review({ caseRec: decided, passages }))["SUP-ID"];
  assert.equal(id.decision.label, "Not an issue in this case");
  assert.equal(id.newSinceDecision, 0);
  id = items(suppression.review({ caseRec: decided, passages: [...passages, P("S5.p1", "S5", "A second witness viewed a photo array the next day.")] }))["SUP-ID"];
  assert.equal(id.newSinceDecision, 1);
});

test("states without a checklist say so instead of guessing", () => {
  const r = suppression.review({ caseRec: { ...caseRec, lawState: "TX" }, passages });
  assert.equal(r.available, false);
  assert.match(r.reason, /California so far/);
});
