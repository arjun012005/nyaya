// Live-progress helpers (draft sentences from a partial answer) and the cost
// estimates shown in the app.
import test from "node:test";
import assert from "node:assert/strict";
import { draftSentences } from "../../server/progress.js";
import { priceFor, rowCost, usageCost } from "../../server/pricing.js";

test("draft sentences: only finished sentences are taken from a partial answer", () => {
  const partial = '{"abstained":false,"sentences":[{"text":"Reyes arrived at 21:12.","kind":"fact","passage_ids":["SRC-1.p001"]},{"text":"Hale said \\"not me\\".","kind":"fact"},{"text":"Half a sente';
  assert.deepEqual(draftSentences(partial), ["Reyes arrived at 21:12.", 'Hale said "not me".']);
});

test("draft sentences: nothing before the sentences array, and gaps/proposals are not sentences", () => {
  assert.deepEqual(draftSentences('{"abstained":fal'), []);
  const done = '{"abstained":false,"sentences":[{"text":"One.","kind":"fact"}],"gaps":[],"proposals":[{"type":"add_event","text":"not a sentence"}]}';
  assert.deepEqual(draftSentences(done), ["One."]);
});

test("pricing: list prices for the default model; unknown models are not guessed", () => {
  assert.deepEqual(priceFor("claude-opus-5-5"), { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 });
  assert.equal(priceFor("some-other-model"), null);
  assert.equal(priceFor(null), null);
  assert.equal(rowCost({ model: "some-other-model", input: 1000, output: 1000 }), null);
});

test("pricing: cost adds input, output and cache tokens at their own rates", () => {
  // 1M input ($4) + 100k output ($2) + 1M cache reads ($0.20) + 200k cache writes ($1)
  const usd = rowCost({ model: "claude-opus-5-5", input: 1_000_000, output: 100_000, cacheRead: 1_000_000, cacheWrite: 200_000 });
  assert.ok(Math.abs(usd - 7.2) < 1e-9, `got ${usd}`);
  const fromUsage = usageCost("claude-opus-5-5", { input_tokens: 12_000, output_tokens: 800, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 });
  assert.ok(Math.abs(fromUsage - 0.064) < 1e-9, `got ${fromUsage}`);
  assert.equal(usageCost("claude-opus-5-5", null), null);
});
