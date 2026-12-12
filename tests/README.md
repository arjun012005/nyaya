# Nyaya tests

```
npm test                  # unit + integration + security (about 6 s)
npm run test:unit
npm run test:integration
npm run test:security
npm run bench             # benchmarks, see bench/README.md
```

Requires Node 20+. Uses only the built-in `node:test`, `node:assert` and `fetch`, so there are no extra dependencies.

## Layout

| Folder | What it covers |
|---|---|
| `unit/` | `search.js` (tokenize, stemming, BM25), `tables.js` (`cellKey`, `rowsFor`, all five `needsFill` outcomes, `slug`, templates), `store.js`, `ingest.js` (`splitPassages`, duplicates, statuses), offline paths of `ai.js`, Nyaya edit proposals (`edit_event`, `edit_assertion`, `remove_item`: what is accepted from the model, approval, refusing a card whose item changed since), live-progress draft sentences, cost estimates from list prices |
| `integration/` | The real server over HTTP: cases, uploads and passages, analyze, ask, assertions, timeline, contradictions (scan and manual de-duplication), disclosures, exports, review tables (fill, reuse, add column, add source, cell review, reviewed cells never overwritten), one audit entry per mutation; chat threads and approval-gated proposals; withdraw / reinstate / replace sources, out-of-date flags, AI usage ledger; attribution (who added each item, Nyaya vs a person, per-item History, demo authors); recoverable removal with a reason, restore, merging duplicate events, Nyaya merge/remove proposals; live progress for slow requests (rows done, visible only to the person who started it) |
| `security/` | Path traversal, oversized and wrong-type uploads, malformed or wrongly typed JSON, XSS stored as text and escaped in the report, a grep of `web/src` for raw-HTML sinks, CSV formula injection, sign-in, sessions, case access, CSRF, admin-only reset, prompt injection (offline always, Claude only with a key) |
| `helpers/server.js` | Starts `server/index.js` as a child process |

## Safety

The harness starts the real server with `PORT=<free port>`, `NYAYA_DATA_DIR=<new temp folder>` and `NYAYA_OFFLINE=1`.

- It refuses port 8787 (the live preview).
- It checks that the server created `db.json` in the temp folder before running anything.
- It deletes only folders under the OS temp directory.

`data/db.json` is never read or written. Each test file gets its own server and data folder. Tests that change state create their own case.

## Signing in

The server requires a session for every API call except `/api/status`. `startServer()` creates four test accounts through `NYAYA_BOOTSTRAP_USERS` (see `TEST_USERS` in `helpers/server.js`): `ATTORNEY` and `PARALEGAL` are administrators so they reach every case a test creates, `OUTSIDER` is a non-admin on no team (used by the access-control tests), and `BENCH` is used by `npm run bench`. `client(url, who)` signs in on its first request, keeps the cookie, and sends the `x-nyaya-csrf` header like the web app. `client(url, null)` is anonymous.

## Known issues are `todo` tests

Open bugs are written as `test(name, { todo: "FINDINGS F-xx ..." }, fn)`. They run and show up as `# TODO` with their failure, but do not fail `npm test`. When the app is fixed they pass and the marker is removed. All findings in [FINDINGS.md](FINDINGS.md) from 2026-12-05 are fixed, so there are currently no `todo` tests.

## Claude mode

`tests/security/prompt-injection.test.js` has a Claude-mode test that is skipped unless `ANTHROPIC_API_KEY` is set. It makes real API calls:

```
$env:ANTHROPIC_API_KEY = "..."; npm run test:security
```
