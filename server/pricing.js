// Dollar estimates for Claude calls, from exact token counts and list prices.
// Prices are USD per million tokens (Anthropic first-party API list prices,
// standard speed; cache writes are 5-minute writes at 1.25x input). They are an
// estimate of the bill, not the bill: invoices, credits and discounts can differ.
//
// NYAYA_PRICE_{INPUT,OUTPUT,CACHE_READ,CACHE_WRITE}_PER_MTOK, when all four are
// set, override the table for every model.
const LIST = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  "claude-opus-4-8": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "claude-fable-5-2": { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
};

const ENV = ["INPUT", "OUTPUT", "CACHE_READ", "CACHE_WRITE"].map((k) => Number(process.env[`NYAYA_PRICE_${k}_PER_MTOK`]));
const override = ENV.every((x) => Number.isFinite(x)) && process.env.NYAYA_PRICE_INPUT_PER_MTOK !== ""
  ? { input: ENV[0], output: ENV[1], cacheRead: ENV[2], cacheWrite: ENV[3] }
  : null;

export function priceFor(model) {
  if (override) return override;
  if (!model) return null;
  return LIST[model] ?? LIST[String(model).replace(/-\d{8}$/, "")] ?? null;
}

export const priceSource = () => (override ? "configured" : "list");

// Cost of one ledger row ({ model, input, output, cacheRead, cacheWrite }), or
// null when the model has no known price.
export function rowCost(r) {
  const p = priceFor(r.model);
  if (!p) return null;
  return ((r.input ?? 0) * p.input + (r.output ?? 0) * p.output + (r.cacheRead ?? 0) * p.cacheRead + (r.cacheWrite ?? 0) * p.cacheWrite) / 1e6;
}

// Same, from an API usage object.
export function usageCost(model, usage) {
  if (!usage) return null;
  return rowCost({ model, input: usage.input_tokens, output: usage.output_tokens, cacheRead: usage.cache_read_input_tokens, cacheWrite: usage.cache_creation_input_tokens });
}
