// Remembering what people already decided. A rescan or a re-analysis must not
// bring back a contradiction someone reviewed, or an event or assertion
// someone rejected or removed, just because a document was replaced (new
// passage ids) or the analysis ran again. Items are matched on their text,
// not their ids.
import crypto from "node:crypto";

const norm = (t) => String(t ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export const textKey = (t) => crypto.createHash("sha256").update(norm(t)).digest("hex").slice(0, 32);

/** Two passages' texts, in either order. */
export const pairKey = (a, b) => [textKey(a), textKey(b)].sort().join(":");

/** An event: what happened, on which date, at what time. */
export const eventKey = (e) => textKey(`${e.title ?? ""}|${e.date ?? ""}|${e.time ?? ""}`);
