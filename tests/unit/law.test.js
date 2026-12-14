// Law library, must-prove checklists and the citation checker. These run
// against the core subset in law/core (shipped with the code), so they pass
// without the full downloaded library.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.env.NYAYA_OFFLINE = "1";
process.env.NYAYA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "nyaya-law-"));
const law = await import("../../server/law.js");
const { isAbsenceAnswer } = await import("../../server/ai.js");

test("the core California and federal libraries load from law/core", () => {
  for (const code of ["CA", "US"]) {
    const st = law.libraryStatus(code);
    assert.equal(st.loaded, true, code);
    assert.ok(st.source?.url?.startsWith("https://"), `${code} records its official source`);
  }
  assert.equal(law.libraryStatus("TX").loaded, false);
});

test("every checklist law reference resolves to a stored passage", () => {
  assert.deepEqual(law.checklistProblems("CA"), []);
  const list = law.checklists("CA");
  assert.ok(list.offenses.length >= 10);
  for (const o of list.offenses) {
    assert.ok(o.elements.length > 0, o.id);
    for (const e of o.elements) assert.ok(e.law.length > 0, `${o.id} ${e.id} cites law`);
  }
  assert.match(list.reviewed, /not yet reviewed/);
});

test("passages carry an official citation and id", () => {
  const p = law.lawPassage("LAW-CA-PEN-459.p1");
  assert.equal(p.citation, "Cal. Pen. Code § 459");
  assert.match(p.text, /burglary/i);
  assert.match(law.lawPassage("LAW-US-18-2113.p1").citation, /18 U\.S\.C\. § 2113/);
  assert.equal(law.lawPassage("LAW-CA-PEN-99999.p1"), null);
});

test("legal questions are recognised; plain fact questions are not", () => {
  assert.ok(law.isLegalQuestion("What are the elements of burglary?"));
  assert.ok(law.isLegalQuestion("Is the 911 call admissible as hearsay?"));
  assert.ok(!law.isLegalQuestion("When did Officer Reyes arrive?"));
});

test("lawForQuestion puts the named offense's section first", () => {
  const ids = law.lawForQuestion({ question: "What are the elements of burglary?", jurisdiction: "CA" }).map((p) => p.id);
  assert.equal(ids[0], "LAW-CA-PEN-459.p1");
  const ev = law.lawForQuestion({ question: "Can we use the 911 call as a spontaneous statement under the hearsay rule?", jurisdiction: "CA" }).map((p) => p.id);
  assert.ok(ev.includes("LAW-CA-EVID-1240.p1"));
});

const FULL_LAW = fileURLToPath(new URL("../../data/law/", import.meta.url));
const idsFor = (question, extraText = "", limit) => law.lawForQuestion({ question, jurisdiction: "CA", extraText, ...(limit ? { limit } : {}) }).map((p) => p.id);
const BATTERY_Q = "What is the definition of battery in the Penal Code?";
const SBI_FACTS = "Offense: battery with serious bodily injury. The victim suffered a broken jaw.";

test("a battery question on a serious-bodily-injury case brings § 243(d), not burglary", () => {
  const ids = idsFor(BATTERY_Q, SBI_FACTS);
  assert.equal(ids[0], "LAW-CA-PEN-242.p1");
  assert.ok(ids.includes("LAW-CA-PEN-243.p5"), "§ 243(d) battery with serious bodily injury");
  assert.match(law.lawPassage("LAW-CA-PEN-243.p5").text, /^\(d\).*serious bodily injury/);
  assert.ok(ids.includes("LAW-CA-PEN-243.p18"), "§ 243(f)(4) defines serious bodily injury");
  assert.ok(!ids.some((id) => /PEN-46\d\.|VEH-2315/.test(id)), ids.join(" "));
});

test("a battery question alone still leads with § 242 and finds no burglary", () => {
  const ids = idsFor(BATTERY_Q);
  assert.equal(ids[0], "LAW-CA-PEN-242.p1");
  assert.ok(ids.includes("LAW-CA-PEN-243.p1"), "§ 243(a) grades simple battery");
  assert.ok(!ids.some((id) => /PEN-460\./.test(id)), ids.join(" "));
});

test("case facts rank below the question and keep the result within the limit", () => {
  const ids = idsFor("What are the elements of burglary?", "He punched the victim and took her purse from her person. ".repeat(40), 6);
  assert.equal(ids[0], "LAW-CA-PEN-459.p1");
  assert.ok(ids.length <= 6);
  assert.ok(!ids.includes("LAW-CA-PEN-242.p1"), "battery from the facts does not displace the burglary question");
  // With no offense in the question, the facts (or earlier turns) choose it.
  assert.ok(idsFor("Is that first degree?", "What are the elements of burglary?").includes("LAW-CA-PEN-460.p1"));
});

test("facts bring in the section that grades the offense", () => {
  const has = (q, facts, id) => assert.ok(idsFor(q, facts).includes(id), `${q} | ${facts} -> ${id}`);
  has("What are the elements of burglary?", "The suspect entered the residence through a bedroom window.", "LAW-CA-PEN-460.p1");
  has("What are the elements of burglary?", "He broke into a closed commercial warehouse.", "LAW-CA-PEN-460.p2");
  has("What are the elements of robbery?", "He robbed the victim at an ATM right after she withdrew cash.", "LAW-CA-PEN-212.5.p2");
  has("What are the elements of theft?", "He pickpocketed a wallet from the person of the victim.", "LAW-CA-PEN-487.p8");
  has("What are the elements of theft?", "The laptop taken was valued at $1,400.", "LAW-CA-PEN-487.p2");
  has("What are the elements of theft?", "The laptop taken was valued at $1,400.", "LAW-CA-PEN-490.2.p1");
  has("What are the elements of assault with a deadly weapon?", "He pointed a handgun at the clerk.", "LAW-CA-PEN-245.p2");
  has("What are the elements of assault with a deadly weapon?", "He swung a bat at the officer.", "LAW-CA-PEN-245.p6");
  has("What must be proven for domestic violence under 273.5?", "He has a prior conviction for 273.5 from 2022.", "LAW-CA-PEN-273.5.p10");
  has("What are the elements of resisting an officer?", "He grabbed the officer's taser during the struggle.", "LAW-CA-PEN-148.p3");
});

test("DUI causing injury leads with § 23153 (not crowded out by other injury offenses)", () => {
  const ids = idsFor("What must be proven for DUI causing injury?");
  assert.equal(ids[0], "LAW-CA-VEH-23153.p1");
  assert.ok(ids.includes("LAW-CA-VEH-23153.p2"));
});

test("with the full California library, the battery question still finds § 243(d)", { skip: !fs.existsSync(path.join(FULL_LAW, "CA.json")) && "full library not downloaded" }, async () => {
  const { spawnSync } = await import("node:child_process");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nyaya-law-full-"));
  try {
    fs.mkdirSync(path.join(dir, "law"));
    for (const f of ["CA.json", "US.json"]) if (fs.existsSync(path.join(FULL_LAW, f))) fs.copyFileSync(path.join(FULL_LAW, f), path.join(dir, "law", f));
    const script = `const law = await import(${JSON.stringify(new URL("../../server/law.js", import.meta.url).href)});
      const ids = (q, x = "") => law.lawForQuestion({ question: q, jurisdiction: "CA", extraText: x }).map((p) => p.id);
      console.log(JSON.stringify({ full: law.libraryStatus("CA").full, sbi: ids(${JSON.stringify(BATTERY_Q)}, ${JSON.stringify(SBI_FACTS)}), alone: ids(${JSON.stringify(BATTERY_Q)}), problems: law.checklistProblems("CA") }));`;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { env: { ...process.env, NYAYA_OFFLINE: "1", NYAYA_DATA_DIR: dir }, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    const out = JSON.parse(run.stdout.trim().split("\n").at(-1));
    assert.equal(out.full, true);
    assert.deepEqual(out.problems, []);
    assert.equal(out.sbi[0], "LAW-CA-PEN-242.p1");
    assert.ok(out.sbi.includes("LAW-CA-PEN-243.p5"), out.sbi.join(" "));
    assert.equal(out.alone[0], "LAW-CA-PEN-242.p1");
    assert.ok(!out.sbi.some((id) => /PEN-46\d\.|VEH-2315|EVID-1109/.test(id)), out.sbi.join(" "));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("citation checker removes made-up and out-of-state citations and keeps verified ones", () => {
  const sentences = [
    { text: "Burglary is defined in Penal Code section 459.", passageIds: [] },
    { text: "See People v. Madeup (1999) 12 Cal.4th 345 for the rule.", passageIds: [] },
    { text: "Penal Code § 99999 makes it a felony.", passageIds: [] },
    { text: "Texas Penal Code § 30.02 also applies.", passageIds: [] },
    { text: "The jury is instructed with CALCRIM No. 1700.", passageIds: [] },
    { text: "The report lists the offense as PC 459.", passageIds: ["P1"] },
  ];
  const { sentences: out, removed } = law.checkCitations(sentences, {
    jurisdiction: "CA",
    citedText: (ids) => (ids.includes("P1") ? "Offense: Residential burglary (PC 459)." : ""),
    juryRefs: ["CALCRIM No. 1700"],
  });
  assert.match(out[0].text, /section 459/);
  assert.match(out[1].text, /citation removed/);
  assert.doesNotMatch(out[1].text, /Madeup/);
  assert.match(out[2].text, /citation removed/);
  assert.match(out[3].text, /citation removed/);
  assert.match(out[4].text, /CALCRIM No\. 1700/);
  assert.match(out[5].text, /PC 459/);
  assert.match(out[1].text, /^See /, "the lead-in word stays");
  assert.deepEqual(removed, ["People v. Madeup", "12 Cal.4th 345", "Penal Code § 99999", "Texas Penal Code § 30.02"]);
});

test("documentJurisdictions spots records that refer to another state", () => {
  const found = law.documentJurisdictions([
    { id: "a", text: "Charged under Texas Penal Code § 30.02." },
    { id: "b", text: "Booked for PC 459 burglary." },
  ]);
  const codes = found.map((d) => d.code);
  assert.ok(codes.includes("TX"));
  assert.ok(codes.includes("CA"));
});

test("table answers that say a fact is absent count as not stated", () => {
  for (const a of ["No identification is described.", "No one is identified as the suspect.", "Not stated in the report.", "The report does not say.", "", "Unknown"]) assert.equal(isAbsenceAnswer(a), true, a);
  for (const a of ["About 40 feet away, under a streetlight.", "No. 12 Elm Way", "Officer Reyes, at 2114 hours."]) assert.equal(isAbsenceAnswer(a), false, a);
});

test("a source's own negative statement is an answer; silence is not", async () => {
  const { sourceStatesIt } = await import("../../server/ai.js");
  // Real answers from the 2026-12-13 benchmark run that the key counts as answered.
  for (const t of [
    "Malhotra states he \"could not identify either man's face from where I was.\"",
    "Ruiz identifies no one and says, \"I would not be able to recognize his face.\"",
  ]) assert.equal(sourceStatesIt(t), true, t);
  // ...and ones the key counts as not stated: they are about something being absent.
  for (const t of [
    "Officer Huang arrived at 2258 after the fight; no viewing position, lighting, distance or obstructions are described.",
    "The person tested is called only \"she\"; no one is named or identified as the defendant.",
    "Elena's 1:52 AM message refers only to \"he\" and names no one.",
    "Kessler says only that Julien \"does not own a knife as far as I know\"; no property is described as taken, carried, recovered or booked.",
    "Pruitt says she did not see anyone and names no one.",
    "The report does not say \"who was driving the car\".",
    "",
  ]) assert.equal(sourceStatesIt(t), false, t);
});

test("minor contradictions are kept and flagged, not dropped", async () => {
  const { splitByMateriality } = await import("../../server/ai.js");
  const out = splitByMateriality([
    { passage_a: "a", passage_b: "b", category: "direct_conflict", materiality: "material", description: "Red jacket vs blue jacket" },
    { passage_a: "c", passage_b: "d", category: "time_discrepancy", materiality: "minor", description: "2107 vs 2108" },
  ]);
  assert.equal(out.contradictions.length, 2);
  assert.equal(out.minor, 1);
  assert.deepEqual(out.contradictions.map((c) => c.minor), [false, true]);
  assert.ok(out.contradictions.every((c) => !("materiality" in c)));
});
