# Nyaya Work Product — Phase 1 plan

Status: in implementation on branch `feature/work-product-drafts`.

## Goal

Give each case a **Drafts** workspace where legal work product is written from the
reviewed case record, every factual sentence stays tied to the passage that
supports it, every saved change is attributed and kept, and the result can be
taken into Word.

Phase 1 is deliberately narrower than the full Work Product direction. Changes
from that direction, and why:

| Direction item | Phase 1 decision | Reason |
|---|---|---|
| AI draft generation "from evidence, authorities and instructions" | Drafts are built from **reviewed** assertions, events, issues and contradictions. Legal authority is left as `[AUTHORITY NEEDED: …]` placeholders. | The guardrails forbid citing law from memory; no verified legal research source is connected yet. |
| AI editing "improves arguments" | AI may rewrite a section for clarity, tone, length or structure. It may not add facts, remove citations silently, or add legal authority. Every AI change is a **suggestion** a person accepts or rejects. | Keeps decisions with a named human; keeps the fact/citation chain intact. |
| Legal citation verification (Phase 3) | Phase 1 ships **record cite check**: every sentence is checked against the case record. Legal citations found in a draft are flagged as *not verified*. | Cheap to build with the existing passage model, and it is Nyaya's core promise. |
| DOCX import | **Export only** in Phase 1. | Round-tripping Word loses citation links and mixes in foreign tracked changes. |
| Tracked changes | AI suggestions are shown as additions/deletions for accept/reject. Manual edits are compared **between revisions**. | Word-style live tracking for manual typing is Phase 2. |
| Verified user attribution (Phase 2) | Every record stores the acting identity server-side, but this is **still the prototype "Acting as" identity**. | Real authentication is a separate decision (SSO / IdP choice) and must land before any real case data. |

## Data model

Three separate records (as agreed):

- `documents` — the current working document.
  `{ id: DOC-…, caseId, title, type, status: draft|in_review|final|archived, sections: [{ id, heading, body }], revision, createdBy, createdAt, updatedBy, updatedAt, suggestions: [...] }`
- `revisions` — an immutable snapshot of every saved state.
  `{ id: REV-…, caseId, documentId, number, title, sections, kind: created|generated|saved|ai_accepted|restored, note, label, restoredFrom, by, role, at, mode, model }`
  Only `label` (checkpoint name) can change after creation, and that change is audited.
- `audit` — the existing append-only log. Every document action writes one entry.

Restoring revision *n* writes a **new** revision whose content equals *n*. Nothing is deleted.

Section body format: plain text paragraphs. A citation is the token `[[SRC-xxxxxxxx.p004]]`
placed after the sentence it supports. Placeholders use `[AUTHORITY NEEDED: …]`,
`[ATTORNEY TO COMPLETE: …]`.

Concurrency: every save, restore and accept sends `baseRevision`; if another
person saved first the server answers **409** and nothing is overwritten.

## Server

New module `server/drafts.js` (pure functions, unit tested):
- `TEMPLATES` per mode: statement of facts, chronology memo, charging memo (prosecution),
  fact memo (professional), disclosure cover letter (prosecution), blank.
- `buildDraft(type, record)` — deterministic first draft from reviewed material.
- `parseCitations`, `checkDocument(doc, record)` — record cite check.
- `validateRewrite(original, proposed, allowedIds)` — what an AI rewrite added, dropped or invented.
- `sectionAuthorship(revisions)` — who last changed each section, and when.

`server/ai.js` gains `draftDocument` and `rewriteSection`, reusing `GUARDRAILS`,
`renderRecord`, `selectContext`, `validIds` and `callClaude`. Offline mode builds drafts
deterministically; AI rewriting needs Claude.

`server/docx.js` renders a revision to .docx (citations become readable source
references, a cited-passage appendix, and a cite-check summary when issues remain).

API (`server/index.js`):

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/cases/:id/documents` | Library |
| GET | `/api/cases/:id/document-templates` | Templates for this case mode |
| POST | `/api/cases/:id/documents` | Create (blank or generated) |
| GET | `/api/documents/:id` | Document + revisions + section authorship |
| PUT | `/api/documents/:id` | Save → new revision (needs `baseRevision`) |
| POST | `/api/documents/:id/check` | Record cite check |
| POST | `/api/documents/:id/suggestions` | Ask AI to rewrite a section |
| POST | `/api/documents/:id/suggestions/:sid/accept` · `/reject` | Decide a suggestion |
| POST | `/api/documents/:id/restore` | Restore a revision as a new revision |
| PATCH | `/api/documents/:id/status` | draft / in_review / final / archived (final = attorney roles only, locks editing) |
| PATCH | `/api/revisions/:id` | Name a checkpoint |
| GET | `/api/documents/:id/export.docx` | Word export |
| GET | `/api/cases/:id/passages/search?q=` | Find a passage to cite |

## UI

New sidebar group **Work product → Drafts** (`web/src/views/Drafts.jsx`).
- Library: list, filters by status, *New draft* (template, title, optional instructions).
- Editor: sections with rendered citation chips, edit mode, *Insert citation*, *Rewrite with AI*
  (suggestion with word diff, accept/reject), per-section "last changed by", cite-check panel,
  save with conflict handling, status, DOCX export.
- History: every revision with who/role/when/kind/note, named checkpoints, compare any two
  (word-level diff, `web/src/diff.js`), restore.

## Tests

`npm test` (node:test):
- `test/drafts.test.js` — templates, cite check, rewrite validation, authorship.
- `test/diff.test.js` — word diff.
- `test/api.test.js` — starts the server on a temporary data folder in offline mode and
  exercises create → save → conflict → restore → final lock → export → audit.

## Before real casework (not in Phase 1)

1. ~~Authentication and per-case permissions~~ Built: sign-in, sessions, offices as tenants, case members with edit or view access. Single sign-on and two-factor authentication remain (choice of identity provider).
2. ~~A real database~~ Built: encrypted SQLite. Several servers need PostgreSQL and a key management service.
3. ~~Retention rules~~ Built: per-office retention after closing, legal hold, administrator disposal with a kept manifest. The periods themselves need agreeing with the office.
4. ~~Upgrade `multer` to 2.x~~ Done (and Vite upgraded; `npm audit` reports nothing).
5. Supervisor approval workflow for drafts: built (office rule, on by default).

## Phase 2 (built): flexible drafting, office library, incoming documents

- **Draft anything.** `type: "custom"` with a format skeleton (memo, letter, email, brief, outline, declaration, or the headings of a chosen precedent), instructions, tone, length and jurisdiction. Offline, instructions select the most relevant reviewed facts (BM25) and analysis sections are left as `[ATTORNEY TO COMPLETE]` rather than padded. `POST /api/cases/:id/refine-instructions` sharpens instructions (Claude) or structures them and lists what's missing (offline).
- **Template packs.** Section builders (`facts`, `relevant_facts`, `chronology`, `issues`, `contrary`, `conflicts`, `open`, `tables`, `disclosure_items`, `disclosure_status`, `deadlines`, `auto`) are shared by built-in and office templates. Prosecution and professional packs are filtered by case mode.
- **Office templates** (`office_templates`): sections are `record` (drafted), `attorney` (placeholder) or `fixed` (office wording, copied and locked: the server refuses edits or removal, and the client cannot set or clear the lock). Drafting needs attorney/supervisor approval; any edit returns the template to "awaiting approval" and bumps its version. Office events are audited under `caseId: "office"`.
- **Precedents** (`precedents`): text extracted from PDF/Word/text, de-duplicated by SHA-256, headings detected. Sent to Claude as style examples with an explicit rule never to copy facts, names, dates, amounts or citations.
- **Review tables** as a source: accepted/edited, filled, cited cells only; a "From the review tables" section is added when tables are chosen and the structure has none.
- **Selection rewrite and follow-ups.** A suggestion can target a passage (`selection: {start, end, text}`, verified against the saved text). `POST .../suggestions/:sid/refine` creates a new suggestion carrying the instruction history and marks the old one superseded; only pending, current suggestions can be accepted.
- **Incoming documents** (`incoming`): claims classified fact/law/argument and checked supported / partly supported / contradicted / not in record (Claude, with invented passage IDs stripped and unsupported claims downgraded; offline, keyword overlap with a time-mismatch check). Human reviews override and survive re-checks. `POST /api/incoming/:id/response` creates a response outline draft.
- Not done: Word add-in, licensed legal research, supervisor approval workflow for drafts, per-office access control (still the "acting as" identity, not authentication).
