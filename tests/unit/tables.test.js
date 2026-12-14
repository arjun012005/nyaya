import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { tempDir, rmDir } from "../helpers/server.js";

const dir = tempDir("nyaya-unit-tables-");
process.env.NYAYA_DATA_DIR = dir;
const store = await import("../../server/store.js");
const { TEMPLATES, cellKey, rowsFor, needsFill, slug } = await import("../../server/tables.js");
after(() => { store.close(); rmDir(dir); });

let src;
let col;
beforeEach(() => {
  store.load();
  store.reset();
  src = store.insert("sources", { id: "SRC-a", caseId: "CASE-1", status: "processed", sha256: "aaa" });
  store.insert("sources", { id: "SRC-b", caseId: "CASE-1", status: "processed", sha256: "bbb" });
  store.insert("sources", { id: "SRC-dup", caseId: "CASE-1", status: "duplicate", sha256: "aaa" });
  store.insert("sources", { id: "SRC-fail", caseId: "CASE-1", status: "failed", sha256: "ccc" });
  store.insert("sources", { id: "SRC-other", caseId: "CASE-2", status: "processed", sha256: "ddd" });
  store.insert("passages", { id: "SRC-a.p001", caseId: "CASE-1", sourceId: "SRC-a", text: "x" });
  col = { id: "times", label: "Times", question: "What times?" };
});

const table = (cells = {}, rows = "all") => ({ caseId: "CASE-1", rows, cells, columns: [col] });
const cell = (extra = {}) => ({ value: "v", passageIds: ["SRC-a.p001"], sourceSha: "aaa", question: "What times?", ...extra });

test("cellKey joins row and column with ::", () => {
  assert.equal(cellKey("SRC-a", "times"), "SRC-a::times");
});

test("rowsFor('all') returns only this case's processed sources", () => {
  assert.deepEqual(rowsFor(table()).map((s) => s.id), ["SRC-a", "SRC-b"]);
});

test("rowsFor(list) keeps listed processed sources only", () => {
  assert.deepEqual(rowsFor(table({}, ["SRC-b", "SRC-fail", "SRC-other"])).map((s) => s.id), ["SRC-b"]);
  assert.deepEqual(rowsFor(table({}, [])), []);
});

test("rowsFor('all') picks up newly processed sources", () => {
  store.insert("sources", { id: "SRC-new", caseId: "CASE-1", status: "processed", sha256: "eee" });
  assert.ok(rowsFor(table()).some((s) => s.id === "SRC-new"));
});

test("needsFill: empty", () => {
  assert.equal(needsFill(table(), src, col), "empty");
});

test("needsFill: null when cached value still holds", () => {
  assert.equal(needsFill(table({ [cellKey("SRC-a", "times")]: cell() }), src, col), null);
});

test("needsFill: source_changed when the source hash differs", () => {
  assert.equal(needsFill(table({ [cellKey("SRC-a", "times")]: cell({ sourceSha: "old" }) }), src, col), "source_changed");
});

test("needsFill: question_changed when the column question was edited", () => {
  assert.equal(needsFill(table({ [cellKey("SRC-a", "times")]: cell({ question: "Old question?" }) }), src, col), "question_changed");
});

test("needsFill: citation_missing when a cited passage no longer exists", () => {
  assert.equal(needsFill(table({ [cellKey("SRC-a", "times")]: cell({ passageIds: ["SRC-a.p999"] }) }), src, col), "citation_missing");
});

test("needsFill: source change outranks question change", () => {
  assert.equal(needsFill(table({ [cellKey("SRC-a", "times")]: cell({ sourceSha: "old", question: "old" }) }), src, col), "source_changed");
});

test("needsFill: legacy cells without sha/question are treated as current", () => {
  assert.equal(needsFill(table({ [cellKey("SRC-a", "times")]: { value: "v", passageIds: [] } }), src, col), null);
});

test("slug normalises labels", () => {
  assert.equal(slug("Times stated"), "times_stated");
  assert.equal(slug("  --Weird!! Label??  "), "weird_label");
  assert.equal(slug("ÄÖÜ"), "col");
  assert.equal(slug(""), "col");
  assert.equal(slug("x".repeat(80)).length, 32);
  assert.equal(slug(42), "42");
  assert.equal(slug("<script>alert(1)</script>"), "script_alert_1_script");
});

test("templates: every column has id, label, question, kind; ids are unique", () => {
  for (const [name, tpl] of Object.entries(TEMPLATES)) {
    assert.ok(tpl.title, name);
    const ids = tpl.columns.map((c) => c.id);
    assert.equal(new Set(ids).size, ids.length, `${name} has duplicate column ids`);
    for (const c of tpl.columns) {
      assert.ok(c.id && c.label && c.question, `${name}.${c.id}`);
      assert.ok(["time", "text"].includes(c.kind), `${name}.${c.id} kind`);
      assert.equal(slug(c.id), c.id, `${name}.${c.id} is already a slug`);
    }
  }
});

test("templates: witness_accounts is a prosecution template with the five expected columns", () => {
  const t = TEMPLATES.witness_accounts;
  assert.equal(t.mode, "prosecution");
  assert.deepEqual(t.columns.map((c) => c.id), ["times", "description", "identification", "vantage", "property"]);
  assert.equal(t.columns.find((c) => c.id === "times").kind, "time");
  assert.equal(TEMPLATES.termination_accounts.mode, "professional");
  assert.deepEqual(TEMPLATES.blank.columns, []);
  assert.equal(TEMPLATES.blank.mode, null);
});
