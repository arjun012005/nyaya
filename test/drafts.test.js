import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDraft, checkDocument, sectionAuthorship, splitSentences, validateRewrite, cleanSections } from "../server/drafts.js";

const P = (id, sourceId = "SRC-a", text = "Some text.") => ({ id, sourceId, page: 1, para: Number(id.slice(-1)), text });
const rec = {
  case: { id: "CASE-x", title: "People v. Test", caseNumber: "26-1", mode: "prosecution", expected: [] },
  sources: [{ id: "SRC-a", name: "Report.txt", status: "processed" }, { id: "SRC-b", name: "Statement.txt", status: "processed" }],
  passages: [P("SRC-a.p001"), P("SRC-a.p002"), P("SRC-b.p003", "SRC-b"), P("SRC-b.p004", "SRC-b")],
  assertions: [
    { text: "Officer Reyes arrived at 21:40", attributedTo: "Officer Reyes", kind: "fact", support: ["SRC-a.p001"], status: "accepted" },
    { text: "The rear door was forced", attributedTo: "Officer Reyes", kind: "fact", support: ["SRC-a.p002"], status: "rejected" },
    { text: "Park saw a man in a grey hoodie", attributedTo: "Witness Park", kind: "fact", support: ["SRC-b.p003"], status: "unreviewed" },
  ],
  events: [{ title: "Reyes arrives", date: "2026-03-14", time: "21:40", state: "disputed", supports: [{ passageId: "SRC-a.p001", claimedTime: "about 9:40 pm" }] }],
  issues: [{ label: "Entry", description: "Entry into a structure.", authority: "", links: [{ passageId: "SRC-a.p001", relation: "supporting" }], missing: ["Forensics report"], questions: [] }],
  contradictions: [{ a: "SRC-a.p001", b: "SRC-b.p004", category: "non_comparable_time", description: "Times differ by 7 minutes.", disposition: "open" }],
  disclosures: [{ passageId: "SRC-b.p003", status: "disclose", productionId: "PROD-001" }, { passageId: "SRC-b.p004", status: "pending_review" }],
};

test("splitSentences attaches trailing citation tokens and keeps abbreviations", () => {
  const s = splitSentences("Det. Ruiz arrived at 9 p.m. on Mar. 4. [[SRC-a.p001]] He left. [[SRC-a.p002]] [[SRC-b.p003]]\n\nNew para [[SRC-b.p004]].");
  assert.equal(s.length, 3);
  assert.equal(s[0].text, "Det. Ruiz arrived at 9 p.m. on Mar. 4.");
  assert.deepEqual(s[0].ids, ["SRC-a.p001"]);
  assert.deepEqual(s[1].ids, ["SRC-a.p002", "SRC-b.p003"]);
  assert.deepEqual(s[2].ids, ["SRC-b.p004"]);
});

test("buildDraft uses only reviewed assertions and marks what a person must add", () => {
  const d = buildDraft("charging_memo", rec);
  const body = (h) => d.sections.find((s) => s.heading === h).body;
  assert.match(body("Facts"), /Officer Reyes arrived at 21:40\. \[\[SRC-a\.p001\]\]/);
  assert.doesNotMatch(body("Facts"), /rear door/, "rejected assertion excluded");
  assert.doesNotMatch(body("Facts"), /grey hoodie/, "unreviewed assertion excluded");
  assert.match(body("Facts"), /1 assertion\(s\) still await review/);
  assert.match(body("Elements and supporting material"), /\[AUTHORITY NEEDED: governing law for "Entry"\]/);
  assert.match(body("Elements and supporting material"), /\[GAP: Forensics report\]/);
  assert.match(body("Charging decision"), /ATTORNEY TO COMPLETE.*does not recommend charges/);
  const letter = buildDraft("disclosure_letter", rec).sections.find((s) => s.heading === "Materials disclosed").body;
  assert.match(letter, /\(PROD-001\)\. \[\[SRC-b\.p003\]\]/);
  assert.doesNotMatch(letter, /SRC-b\.p004/, "undecided disclosure not listed");
  assert.match(letter, /1 item\(s\) still await an attorney decision/);
});

test("checkDocument flags unresolved, rejected-basis, uncited, conflicts and legal authority", () => {
  const doc = { sections: [{ id: "S-1", heading: "Facts", body: [
    "Officer Reyes arrived at 21:40. [[SRC-a.p001]]",
    "The rear door was forced open. [[SRC-a.p002]]",
    "The laptop was later recovered at a pawn shop. [[SRC-zzz.p009]]",
    "The defendant clearly knew the house was empty.",
    "Burglary requires entry with intent, see People v. Smith, 12 Cal. 4th 345.",
    "[AUTHORITY NEEDED: elements of PC 459]",
    "People v. Test is set for hearing. [[SRC-b.p003]]",
  ].join(" ") }] };
  const { issues, summary } = checkDocument(doc, rec);
  const codes = (code) => issues.filter((i) => i.code === code);
  assert.equal(codes("unresolved").length, 1);
  assert.equal(codes("rejected_basis").length, 1);
  assert.equal(codes("open_conflict").length, 1);
  assert.equal(codes("legal_unverified").length, 1, "case's own caption is not flagged as authority");
  assert.ok(codes("uncited").some((i) => /clearly knew/.test(i.sentence)));
  assert.equal(codes("placeholder").length, 1);
  assert.equal(codes("unreviewed_basis").length, 1);
  assert.equal(issues[0].severity, "bad", "most severe first");
  assert.equal(summary.placeholders, 1);
});

test("validateRewrite strips invented citations and reports dropped ones", () => {
  const allowed = new Set(rec.passages.map((p) => p.id));
  const v = validateRewrite(
    "Reyes arrived at 21:40. [[SRC-a.p001]] Door forced. [[SRC-a.p002]] [AUTHORITY NEEDED: entry]",
    "Reyes arrived around 21:40 [[SRC-a.p001]] [[SRC-fake.p001]]. Under Penal Code 459 this is entry.",
    allowed,
  );
  assert.deepEqual(v.invalid, ["SRC-fake.p001"]);
  assert.doesNotMatch(v.body, /SRC-fake/);
  assert.deepEqual(v.dropped, ["SRC-a.p002"]);
  assert.equal(v.placeholdersRemoved, 1);
  assert.equal(v.legalAdded, true);
  assert.equal(v.warnings.length, 4);
});

test("sectionAuthorship credits the last person to change each section", () => {
  const r = (number, by, sections) => ({ number, by, role: "DDA", at: `2026-01-0${number}`, kind: "saved", sections });
  const meta = sectionAuthorship([
    r(2, "B", [{ id: "S-1", heading: "A", body: "one" }, { id: "S-2", heading: "B", body: "changed" }]),
    r(1, "A", [{ id: "S-1", heading: "A", body: "one" }, { id: "S-2", heading: "B", body: "two" }]),
    r(3, "C", [{ id: "S-1", heading: "A", body: "one" }, { id: "S-2", heading: "B", body: "changed" }, { id: "S-3", heading: "New", body: "" }]),
  ]);
  assert.equal(meta["S-1"].by, "A");
  assert.equal(meta["S-2"].by, "B");
  assert.equal(meta["S-3"].by, "C");
});

test("cleanSections rejects empty documents and repairs duplicate ids", () => {
  assert.throws(() => cleanSections([]), /at least one section/);
  const out = cleanSections([{ id: "S-1", heading: "a", body: "x" }, { id: "S-1", heading: "b", body: "y" }, { heading: "c" }]);
  assert.equal(new Set(out.map((s) => s.id)).size, 3);
  assert.equal(out[0].id, "S-1");
});
