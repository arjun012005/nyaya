# Nyaya — pilot prototype

Source-traceable case and evidence intelligence for prosecution offices (**Nyaya Prosecution**) and law firms (**Nyaya Professional**), built on one shared case model.

This build follows the R&D strategy report's recommendation: rather than "a better legal ChatGPT", it is the narrow P0 slice where **every factual proposition links to the exact source passage**, conflicting accounts stay visible, and decisions stay with a named human.

## Run it

Requires Node 20+.

```powershell
npm install
npm run build
npm start
```

Open http://localhost:8787. On first start the server seeds two **fictional** demo cases (*People v. Hale*, a burglary prosecution, and *Ramirez v. Northfield Logistics*, an employment retaliation matter). Use **Reset demo data** on the home page to restore them.

Set `NYAYA_DATA_DIR` to keep data somewhere other than `data/` (useful for tests).

For development with hot reload: `npm run dev` (UI on http://localhost:5173, API on 8787).

### Enabling Claude

Without credentials the app runs in **offline mode**: Ask Nyaya returns the most relevant source passages verbatim, and extraction uses simple time/date heuristics. To enable Claude analysis, set a key and restart:

```powershell
$env:ANTHROPIC_API_KEY = "sk-ant-..."
npm start
```

Model: `claude-opus-5-5` (override with `NYAYA_MODEL`). Requests use structured JSON output, prompt caching on the case record, and server-side refusal fallbacks (`fallbacks: "default"`). Set `NYAYA_OFFLINE=1` to force offline mode.

## What is in it

| Report P0 item | Where |
|---|---|
| Matter / case workspace | Home, case overview, deadlines, team |
| Ingestion manifest and source integrity | **Evidence** — SHA-256 per file, duplicates, failed, unsupported and empty files are all listed with the reason. Expected-vs-received reconciliation. Originals preserved by hash. |
| Source-linked document Q&A | **Ask Nyaya** — each sentence is labelled fact / inference / gap, every cited passage ID is validated against the record, and uncited "facts" are shown as **Unsupported**. Abstains when the record doesn't answer. |
| Review tables | **Review tables** — one row per source, one question per column (e.g. times stated, suspect description, identification, vantage, property), every answer cited to its passage. Differences between accounts line up in the same column, and any two cells can be sent to Contradictions. Cells are extracted once and cached with the source hash: a new source or a new column fills only its own cells, an edited question re-asks only that column, and reviewed cells are never silently overwritten (they are marked out of date instead). CSV export. |
| Evidence / issue matrix | **Elements matrix** — supporting, contrary, missing, open questions per element or issue |
| Chronology with uncertainty | **Timeline** — a canvas view with one lane per source: each source's stated time is plotted against the event, so disagreements show as red threads with the size of the gap (e.g. +7 min, +28d). Approximate or unplaceable statements are drawn hollow. A list view is one click away. |
| Visual case analysis | **Investigation board** — people, events, sources and conflicts pinned to a board and joined by thread, all derived from the case model. Drag cards, pull the red knob onto another card to tie your own labelled thread, double-click for a sticky note. Selecting a card fades everything not connected to it. Layout, notes and threads are saved with the case; adding or removing notes and threads is audited. |
| Manual review states and audit | **Assertion ledger** (accept / edit / flag / reject with reasons and history) and an append-only **Audit log** with before/after state, AI mode and model |
| Exportable work product | Case report (HTML, printable, only reviewed propositions, quoted source appendix), ledger CSV, manifest CSV |
| P1: contradiction review | **Contradictions** — categorised (direct conflict, changed recollection, omission, non-comparable time…), reviewer disposition with rationale |
| P1: disclosure review queue | **Disclosure review** (prosecution) — anyone can queue material, only attorney roles can record a decision, a rationale is mandatory, production IDs are logged |
| Report §9.2 #7: adversarial review | **Challenge review** — alternative explanations, facts that don't fit, assumptions, missing evidence, next questions. Never a verdict. |

Click any **¶ citation chip** anywhere to open the source viewer at that passage. From a passage you can create an assertion, link it to an element, attach it to a timeline event, or queue it for disclosure review.

## Guardrails built in

- Nyaya only uses the case record; it does not cite legal authority from memory.
- It never assesses guilt or liability, recommends charges, pleas or settlement, or makes disclosure determinations. The system prompt forbids it, and the disclosure endpoint enforces attorney-only decisions on the server.
- AI output enters the ledger as *unreviewed*; only accepted or edited propositions reach exported work product.

## Not production-ready

This is a pilot prototype. It has **no authentication** (the "Acting as" picker only attributes audit entries), no tenant isolation, no encryption at rest, and a JSON-file store (`data/db.json`). Audio/video transcription and OCR are not implemented: those files are preserved and flagged, not indexed. Do not load real client or criminal justice information.

## Layout

```
server/
  index.js    Express API + static hosting
  store.js    JSON-file store and append-only audit
  ingest.js   hashing, dedupe, PDF/DOCX/text extraction, passage splitting
  search.js   BM25 retrieval
  ai.js       Claude (structured output, citation validation) + offline fallbacks
  export.js   case report HTML and CSV
  seed.js     fictional demo cases
web/src/
  App.jsx, SourceDrawer.jsx, ui.jsx, views/*.jsx, styles.css
  views/Board.jsx     investigation board (pan/zoom canvas, threads, notes)
  views/Timeline.jsx  canvas timeline with per-source lanes, and list view
  views/Tables.jsx    review tables
server/tables.js      review table templates, row selection and staleness rules
```

The UI uses Newsreader (headings), Inter (interface) and JetBrains Mono (IDs), bundled through Fontsource so nothing loads from a CDN, and lucide icons. Light and dark themes are toggled from the sidebar.
