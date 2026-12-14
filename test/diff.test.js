import { test } from "node:test";
import assert from "node:assert/strict";
import { diffSections, diffWords, mergeSections } from "../web/src/diff.js";

const join = (parts, keep) => parts.filter((p) => keep.includes(p.op)).map((p) => p.text).join("");

test("diffWords round-trips both texts and isolates the change", () => {
  const a = "Officer Reyes arrived at about 21:40 and spoke to Park.";
  const b = "Officer Reyes arrived at 21:47 and spoke to Witness Park.";
  const d = diffWords(a, b);
  assert.equal(join(d, ["eq", "del"]), a);
  assert.equal(join(d, ["eq", "add"]), b);
  assert.deepEqual(d.filter((p) => p.op === "del").map((p) => p.text.trim()), ["about 21:40"]);
  assert.ok(d.some((p) => p.op === "add" && p.text.includes("Witness")));
});

test("diffWords groups a rewritten phrase instead of interleaving words", () => {
  const a = "[ATTORNEY TO COMPLETE: neutral summary.]";
  const b = "Hale was detained near the house. [[SRC-x.p001]]";
  const d = diffWords(a, b);
  assert.deepEqual(d.map((p) => p.op), ["del", "add"]);
  assert.equal(d[0].text, a);
  assert.equal(d[1].text, b);
});

test("diffWords handles identical, empty and very long input", () => {
  assert.deepEqual(diffWords("same", "same"), [{ op: "eq", text: "same" }]);
  assert.deepEqual(diffWords("", ""), []);
  assert.deepEqual(diffWords("", "new"), [{ op: "add", text: "new" }]);
  const long = Array.from({ length: 5000 }, (_, i) => `w${i}`).join(" ");
  const d = diffWords(long, `${long.replace("w10 ", "")} end`);
  assert.equal(join(d, ["eq", "add"]), `${long.replace("w10 ", "")} end`);
});

test("mergeSections keeps both people's work and reports real clashes", () => {
  const S = (id, body, heading = id) => ({ id, heading, body });
  const base = [S("a", "1"), S("b", "2"), S("c", "3"), S("d", "4")];
  const mine = [S("a", "1 mine"), S("b", "2"), S("c", "3 mine"), S("n", "new mine")]; // removed d
  const theirs = [S("a", "1"), S("b", "2 theirs"), S("c", "3 theirs"), S("d", "4"), S("t", "new theirs")];
  const { sections, conflicts } = mergeSections(base, mine, theirs);
  assert.deepEqual(sections.map((s) => [s.id, s.body]), [["a", "1 mine"], ["b", "2 theirs"], ["c", "3 theirs"], ["t", "new theirs"], ["n", "new mine"]]);
  assert.deepEqual(conflicts.map((c) => [c.id, c.body]), [["c", "3 mine"]]);
});

test("diffSections marks added, removed, edited and unchanged sections", () => {
  const rows = diffSections(
    [{ id: "S-1", heading: "A", body: "x" }, { id: "S-2", heading: "B", body: "y" }, { id: "S-3", heading: "C", body: "z" }],
    [{ id: "S-1", heading: "A", body: "x" }, { id: "S-2", heading: "B2", body: "y!" }, { id: "S-4", heading: "D", body: "new" }],
  );
  assert.deepEqual(rows.map((r) => [r.id, r.change]), [["S-1", "same"], ["S-2", "edited"], ["S-4", "added"], ["S-3", "removed"]]);
  assert.equal(rows[1].headingBefore, "B");
});
