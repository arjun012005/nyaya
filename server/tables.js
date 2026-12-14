// Review tables: one row per source, one column per question, every cell
// cited. Cells are cached with the source hash they were extracted from, so a
// fill only touches cells that are empty or stale (the "process once, update
// only what changes" rule).
import * as store from "./store.js";

export const TEMPLATES = {
  witness_accounts: {
    title: "Witness and officer accounts",
    mode: "prosecution",
    columns: [
      { id: "times", label: "Times stated", kind: "time", question: "What times or dates does this source state, and for what? Give each time exactly as worded." },
      { id: "description", label: "Suspect description", kind: "text", question: "How does this source describe the suspect: appearance, clothing, what they carried, or manner? Any detail counts, even one item (\"a man with a red bag\") or demeanor (\"seemed tired\")." },
      { id: "identification", label: "Identification", kind: "text", question: "Does this source identify the defendant or anyone else as the person involved, or say it cannot, and how certain is it? Naming someone in another role (a partner giving an alibi, a victim) and a transcriber's speaker label are not identifications." },
      { id: "vantage", label: "Vantage and conditions", kind: "text", question: "Where was the person giving this account when they saw or heard the events they describe, and what were the viewing conditions (distance, lighting, obstructions)? Only what the source says about that observation: a home address, the place a call was made from, or a later review of recordings is not a vantage point." },
      { id: "property", label: "Property", kind: "text", question: "What property is described as taken, carried, recovered or booked? A weapon used in the offense is not property unless it was taken or booked." },
    ],
  },
  termination_accounts: {
    title: "Accounts of the termination",
    mode: "professional",
    columns: [
      { id: "dates", label: "Dates stated", kind: "time", question: "What dates or times does this source state, and for what? Give each exactly as worded." },
      { id: "knowledge", label: "Knowledge of complaint", kind: "text", question: "When and how does this source say the decision-maker learned of the employee's complaint?" },
      { id: "reason", label: "Stated reason", kind: "text", question: "What reason does this source give for the termination?" },
      { id: "performance", label: "Performance", kind: "text", question: "What does this source say about the employee's performance?" },
    ],
  },
  blank: { title: "Untitled table", mode: null, columns: [] },
};

export const cellKey = (rowId, colId) => `${rowId}::${colId}`;

// Rows are the case's processed, non-duplicate sources unless the table was
// given an explicit list. With "all", newly uploaded sources appear as new
// rows with empty cells and nothing else is re-extracted.
export function rowsFor(table) {
  const sources = store.all("sources", { caseId: table.caseId }).filter((s) => s.status === "processed");
  if (table.rows === "all") return sources;
  const keep = new Set(table.rows);
  return sources.filter((s) => keep.has(s.id));
}

// Why a cell needs (re)extraction, or null if its cached value still holds.
export function needsFill(table, source, col) {
  const cell = table.cells[cellKey(source.id, col.id)];
  if (!cell) return "empty";
  if (cell.sourceSha && cell.sourceSha !== source.sha256) return "source_changed";
  if (cell.question && cell.question !== col.question) return "question_changed";
  if (cell.passageIds?.some((id) => !store.get("passages", id))) return "citation_missing";
  return null;
}

export function slug(label) {
  return String(label).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 32) || "col";
}
