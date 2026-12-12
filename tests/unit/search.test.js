import test from "node:test";
import assert from "node:assert/strict";
import { tokenize, search } from "../../server/search.js";

const P = (id, text, extra = {}) => ({ id, text, ...extra });

test("tokenize lowercases, drops stopwords and 1-char tokens", () => {
  assert.deepEqual(tokenize("The man WAS seen at the DUMPSTER"), ["man", "seen", "dumpster"]);
  assert.deepEqual(tokenize("a b c I x"), []);
  assert.deepEqual(tokenize(""), []);
  assert.deepEqual(tokenize("!!! ... ???"), []);
});

test("tokenize keeps clock times and numbers intact", () => {
  assert.deepEqual(tokenize("at 9:30 p.m. and 2107 hours"), ["9:30", "2107", "hour"]);
  assert.deepEqual(tokenize("21:14"), ["21:14"]);
});

test("stem: -ed / -ing / base forms meet", () => {
  for (const w of ["arrive", "arrived", "arriving"]) assert.deepEqual(tokenize(w), ["arriv"], w);
});

test("stem: -ied becomes -y, and -ify verbs meet their forms", () => {
  assert.deepEqual(tokenize("carried"), ["carry"]);
  assert.deepEqual(tokenize("identified"), tokenize("identify"));
  assert.deepEqual(tokenize("identifying"), tokenize("identify"));
});

test("stem: plural -s stripped but not -ss", () => {
  assert.deepEqual(tokenize("statements"), ["statement"]);
  assert.deepEqual(tokenize("witness"), ["witness"]);
  assert.deepEqual(tokenize("gas"), ["gas"]); // too short to strip
});

test("stem: -ation nouns meet their verb forms (location/located/locating, information/informed, creation/created)", () => {
  assert.deepEqual(tokenize("location"), tokenize("located"));
  assert.deepEqual(tokenize("locating"), tokenize("located"));
  assert.deepEqual(tokenize("information"), tokenize("informed"));
  assert.deepEqual(tokenize("creation"), tokenize("created"));
  assert.deepEqual(tokenize("treated"), tokenize("treat"));
  // 7 characters: left alone
  assert.deepEqual(tokenize("station"), ["station"]);
});

test("stem: -ation nouns should meet their verb forms", () => {
  assert.deepEqual(tokenize("observation"), tokenize("observed"));
  assert.deepEqual(tokenize("identification"), tokenize("identified"));
});

test("search returns [] for empty query or no passages", () => {
  assert.deepEqual(search([P("a", "laptop")], "the of and"), []);
  assert.deepEqual(search([], "laptop"), []);
});

test("search ranks the passage with the rarer matching term first", () => {
  const ps = [
    P("p1", "The officer arrived at the scene."),
    P("p2", "The officer recovered a silver laptop from the backpack."),
    P("p3", "The officer wrote the report."),
  ];
  const hits = search(ps, "laptop officer");
  assert.equal(hits[0].passage.id, "p2");
  assert.ok(hits.every((h) => h.score > 0));
  // officer appears everywhere, so p2 (laptop + officer) must beat the rest
  assert.ok(hits[0].score > hits[1].score);
});

test("search matches across inflections (stemming applied to query and docs)", () => {
  const ps = [P("p1", "Officer Tran arrived at 2131 hours."), P("p2", "The homeowner left.")];
  const hits = search(ps, "when did the officer arrive");
  assert.equal(hits[0].passage.id, "p1");
});

test("search includes speaker in the indexed text", () => {
  const ps = [P("p1", "I saw him run.", { speaker: "PARK" }), P("p2", "I saw nothing.", { speaker: "ALVAREZ" })];
  assert.equal(search(ps, "park")[0].passage.id, "p1");
});

test("search drops zero-score passages and honours k", () => {
  const ps = Array.from({ length: 20 }, (_, i) => P(`p${i}`, i % 2 ? "laptop stolen" : "nothing relevant here"));
  const hits = search(ps, "laptop", 3);
  assert.equal(hits.length, 3);
  assert.ok(hits.every((h) => h.passage.text.includes("laptop")));
  assert.equal(search(ps, "laptop").length, 10);
});

test("search: term frequency saturates and shorter docs win ties (BM25 length norm)", () => {
  const ps = [
    P("long", "laptop " + "filler words about the general situation ".repeat(20)),
    P("short", "laptop recovered"),
  ];
  const hits = search(ps, "laptop");
  assert.equal(hits[0].passage.id, "short");
});

test("search is deterministic", () => {
  const ps = [P("a", "grey hoodie black backpack"), P("b", "dark blue jacket black backpack")];
  assert.deepEqual(search(ps, "backpack hoodie").map((h) => h.passage.id), search(ps, "backpack hoodie").map((h) => h.passage.id));
});
