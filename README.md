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

Open http://localhost:8787 and sign in. On first start the server seeds two **fictional** demo cases (*People v. Hale*, a burglary prosecution, and *Ramirez v. Northfield Logistics*, an employment retaliation matter) and the demo accounts below. An administrator can use **Reset demo data** on the home page to restore the cases.

### Sign-in and access

Demo accounts (all fictional). The password for every demo account is `nyaya-demo`, or whatever `NYAYA_DEMO_PASSWORD` is set to on the server's first start. Change it before showing the app to anyone outside the team.

| Username | Name | Role | Cases |
|---|---|---|---|
| `amendoza` | A. Mendoza | Deputy District Attorney, administrator | all |
| `jwhitfield` | J. Whitfield | Supervising DDA | People v. Hale |
| `sliu` | S. Liu | DA Investigator | People v. Hale |
| `tbrooks` | T. Brooks | Paralegal | People v. Hale |
| `rokonkwo` | R. Okonkwo | Partner, administrator | all |
| `mchen` | M. Chen | Associate | Ramirez v. Northfield |
| `dpatel` | D. Patel | Paralegal | Ramirez v. Northfield |

- Your name and role come from your account on the server, so audit entries and disclosure decisions are attributed to the person who is signed in. Only attorney roles can record disclosure decisions.
- You see a case only if you are on its team (administrators see every case). A case you cannot see answers exactly like one that does not exist. The person who creates a case is put on its team; attorneys and administrators can change the team.
- Sessions are random tokens in an `HttpOnly`, `SameSite=Strict` cookie and last 12 hours; only a hash of the token is stored. Passwords are stored as scrypt hashes. Five wrong passwords lock that username for a minute.
- Every request that changes data must come from the app's own origin and carry the `x-nyaya-csrf` header, so another website cannot act on your behalf.
- Administrators can add accounts with `POST /api/admin/users` (`{"name","role","password","username"?,"admin"?}`) and list them with `GET /api/admin/users`. There is no user-management screen yet.
- **Reset demo data** is administrator-only and needs `{"confirm":"RESET"}`. It first copies `db.json` to `db.backup-<time>.json` and records the reset in `admin-log.jsonl`. Accounts and sessions survive a reset.
- `NYAYA_BOOTSTRAP_USERS` (a JSON array of `{username, name, role, password, admin}`) creates extra accounts at start-up. The test harness uses it.

Set `NYAYA_DATA_DIR` to keep data somewhere other than `data/` (useful for tests).

For development with hot reload: `npm run dev` (UI on http://localhost:5173, API on 8787).

### Enabling Claude

Without credentials the app runs in **offline mode**: Ask Nyaya returns the most relevant source passages verbatim, and extraction uses simple time/date heuristics. To enable Claude analysis:

1. Create an API key at https://console.anthropic.com (Settings → API keys). API use is billed to that account.
2. Copy `.env.example` to `.env` (if there is no `.env` yet) and paste the key after `ANTHROPIC_API_KEY=`.
3. Restart the server. The sidebar shows the AI mode; it should no longer say "Offline mode".

The server and `npm run bench` read `.env` at start-up (`server/env.js`); variables already set in the shell take precedence. `.env` is in `.gitignore`, so the key is never committed. Tests still run offline unless you set `ANTHROPIC_API_KEY` in the shell yourself.

Model: `claude-opus-5-5` (override with `NYAYA_MODEL`). Requests use structured JSON output, prompt caching on the case record, and server-side refusal fallbacks (`fallbacks: "default"`). Set `NYAYA_OFFLINE=1` to force offline mode.

## What is in it

| Report P0 item | Where |
|---|---|
| Matter / case workspace | Home, case overview, deadlines, team |
| Ingestion manifest and source integrity | **Evidence** — SHA-256 per file, duplicates, failed, unsupported and empty files are all listed with the reason. Expected-vs-received reconciliation. Originals preserved by hash. |
| Source-linked document Q&A | **Ask Nyaya** — saved chat threads per case. Every message re-reads the current case record and the team's work product (timeline, ledger, contradictions, tables, board notes), so answers follow the evidence as it changes; earlier answers are marked out of date when a source they cite is withdrawn or changed. Each sentence is labelled fact / inference / gap, every cited passage ID is validated against the record, and uncited "facts" are shown as **Unsupported**. Abstains when the record doesn't answer. |
| Approval-gated actions | Inside a chat, Nyaya can **propose** changes: add a timeline event, add an assertion, flag a contradiction, add a review-table column, add a board note, or queue a passage for disclosure review. Each appears as a card; nothing happens until a named person approves (optionally after editing) or dismisses it. Approved proposals run through the same validated code path as the manual action and are audited as proposed by Nyaya, approved by that person. Nyaya cannot propose disclosure decisions. |
| Source changes (Delta-lite) | A source can be **withdrawn** (with a required reason) or **replaced** with a new version from the source viewer. Nothing is deleted: the original and its passages stay in the record, Nyaya stops using them, and every assertion, event, contradiction, disclosure item and chat answer that cites them is flagged **Out of date** with the reason, for a person to re-check. Reinstating a source clears the flags it caused. Contradiction scans are incremental with Claude: only new or changed sources are compared, against related passages from the rest of the case. |
| AI cost ledger | Every Claude call is recorded per case and feature with exact token counts (Overview → AI usage). Set `NYAYA_PRICE_INPUT_PER_MTOK`, `NYAYA_PRICE_OUTPUT_PER_MTOK`, `NYAYA_PRICE_CACHE_READ_PER_MTOK` and `NYAYA_PRICE_CACHE_WRITE_PER_MTOK` to also show dollar estimates. |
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

This is a pilot prototype. Sign-in is local passwords; a county deployment needs the office's SSO (OIDC or SAML) in front of the same user and session model, plus MFA. There is no tenant isolation, no encryption at rest, and the store is a JSON file (`data/db.json`). Audio/video transcription and OCR are not implemented: those files are preserved and flagged, not indexed. Do not load real client or criminal justice information.

## Layout

```
server/
  index.js    Express API + static hosting
  auth.js     accounts, sessions, request-forgery guard, case access
  store.js    JSON-file store and append-only audit
  ingest.js   hashing, dedupe, PDF/DOCX/text extraction, passage splitting
  search.js   BM25 retrieval
  ai.js       Claude (structured output, citation validation) + offline fallbacks
  chat.js     Ask Nyaya threads, proposal validation/approval, answer staleness
  actions.js  case actions shared by manual endpoints and approved proposals
  delta.js    withdraw / replace / reinstate sources and out-of-date flags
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
