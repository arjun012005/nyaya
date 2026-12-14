# Nyaya benchmarks

```
npm run bench                         # all cases; Claude if ANTHROPIC_API_KEY is set, otherwise offline
node bench/run.js --case dui-marsh    # one case
node bench/run.js --offline           # force offline even with a key
node bench/run.js --keep              # keep each temp data folder for inspection
node bench/run.js --rescore <file>    # re-score a saved run against the current keys (no server, no Claude)
```

For each case the runner starts the real server against a throwaway data folder (free port, never 8787). The folder gets a copy of the full law library the app uses (`data/law/*.json`, built by `npm run law:build`) when it exists; otherwise the server falls back to the small core library in `law/core/`. The run header prints which library was used and its section counts, the results file records it under `lawLibrary`, and each case records what the server itself logged under `serverLaw`. It then runs the pipeline through the HTTP API the way a user would:

1. Create the case and upload every document.
2. Analyze every source.
3. Run the contradiction scan.
4. Create a `witness_accounts` review table and fill it.
5. Ask every question.

It scores the result against the answer key, prints a summary table, and writes `bench/results/<timestamp>-<mode>.json` with per-item details (missed events, unmatched predictions, every table cell and every answer).

## Cases (all fictional)

| Case | Docs | What it tests |
|---|---|---|
| `burglary-vance` | 7 | Neighbor eyewitness and showup, a conflicting delivery-driver description, two officers with different detention times and defendant statements, cash reported missing but never booked |
| `dui-marsh` | 7 | Two BWC transcripts (timecoded), a drinking admission that differs between report, video and bartender, an observation-period start that differs between report and instrument, the backup deputy's view, an injury left out of the report |
| `assault-kowalski` | 7 | Three eyewitnesses who disagree on who moved first, a victim who denies contact, silent DVR video with a clock 6 minutes fast, and an interview in Q./A. form |
| `robbery-delacroix` (hard) | 7 | A DVR clock one hour ahead that also stamps the next day's date, 911 timecodes counted from the start of the call, a weapon description that changes, a lineup form that says "maybe 70 percent" while the detective writes "positively identified", and an alibi contradicted by the alibi witness's own texts |
| `dv-thibodeaux` (hard) | 7 | A recanting victim, a night that crosses midnight, a neighbor who gives a relative time ("about five minutes later"), two different histories in one ER record, a jail call asking the victim to say she fell, and texts that say "again" |

Each `case.json` holds the answer key:

- `timeline`: expected events, with the time as `HH:MM` (24h, as stated; `altTimes` for an acceptable alternative such as the clock-corrected time) and the passages that support it, given as `{ source, quote }`.
- `contradictions`: passage pairs with a category from `CX_CATEGORIES`. Optional `alsoA` / `alsoB` list other passages that state the same side of the same conflict.
- `table.rows`: for each source row and each `witness_accounts` column, either `null` (not stated) or `{ keywords, quotes }`. `keywords` is a list of groups; each group is a list of alternatives, and every group must match.
- `questions`: the question, the correct answer, keyword groups and support quotes. `abstain: true` marks questions the record cannot answer. An unanswerable question may also list `acceptIf`: regex strings (case-insensitive, matched against the lower-cased answer text). An answer that does not decline but whose text matches one of them counts as a correct abstention in both the question score and the rubric, and is marked `acceptedBy: "acceptIf"` in the details. Use it only where the record itself shows the thing asked about is absent, so that answering "the record describes no weapon" is plainly right, and write patterns that match only a statement of absence (for example `"\\bno weapon\\b"` in the JSON), never the thing itself. `hard: true` marks questions that need more than one lookup: arithmetic across sources (clock corrections, minutes between events), every side of a conflict, or a tempting unanswerable question whose subject is close to something the record does say. Hard questions are also scored on their own.

Quotes are resolved to passage IDs after ingestion. A quote that matches no passage is reported as an answer-key problem and the run exits with code 2.

## Metrics

Scoring rules changed on 2026-12-10; see "Scoring change" below.

| Task | P / R | Cite | Extra |
|---|---|---|---|
| timeline | A predicted event matches an expected one when its time is within 1 min (or matches an `altTime`) and it cites a passage from an accepted source. A second source's copy of an event already found counts as a **duplicate**, not a false positive. The key lists **timed** events only, so predicted events with no time are counted as `untimed` and not scored. | Matched events that cite the exact expected passage | – |
| contradictions | Match on the unordered passage pair. Each side may be the key's passage or a reviewed alternative (`alsoA` / `alsoB`). A second prediction of a conflict already found counts as a **duplicate**. | Predicted pairs with two real passages from different sources | Category accuracy on matches |
| table | A cell counts as positive when it is `filled`. TP = expected and filled, FP = filled but expected `not_stated`, FN = expected but not filled. | Correct cells citing an expected passage | Answer satisfies the keyword groups |
| questions | P = of the questions Nyaya answered (did not decline), the share answered correctly. Answering an unanswerable question counts as a wrong answer. R = share of answerable questions answered correctly **and** with a support passage cited. | Top-1 citation is a support passage | **Citation focus**: mean share of cited passages that are key support passages. This is a lower bound, because answers also cite context and the other side of a conflict, as Nyaya's rules require. |

### Weighted rubric and legal checks (added 2026-12-13)

Alongside the four tasks, every Ask Nyaya answer is scored with weighted criteria in the style of PRBench: critical +5, important +3, minor +1, detrimental -3, critically detrimental -5. A question scores `max(0, weights met) / positive weights`.

| Question | Criteria |
|---|---|
| answerable | correct answer (critical), cites a support passage (important), first citation is a support passage (minor), contains a sentence with no valid citation (detrimental); hard questions in Claude mode also get a Claude judge check against the key's reference answer (important; skip with `--no-judge`) |
| unanswerable | says the record does not answer it (critical; an answer matching the question's `acceptIf` counts), presents an answer with citations anyway (critically detrimental) |

Each case's `legal` block adds:

- **Law questions**: cites the governing statute from the law library (critical), states the rule (important), general knowledge is labelled and uncited (minor), shows a citation Nyaya could not verify (critically detrimental).
- **Possible charges** (asked as an attorney): share of `expectedCharges` listed, share of listed charges that are expected or in `alsoReasonable`, and whether the first listed charge is an expected one.
- **Suppression checklist** (added 2026-12-14, free, no Claude): each case's `suppression` block lists the areas the record raises (`expected`) and areas it does not (`absent`); areas in neither list are reasonable either way and not scored. The run reports expected areas raised and areas wrongly raised. It does not change the macro F1. First offline run: 25/25 expected areas raised, 0/22 wrongly raised. The keys were set by the Nyaya team, not a prosecutor.
- **Made-up citations shown**: every citation left in the final text of every answer and charge analysis is re-checked; any that cannot be verified is counted. It should be 0. The count of citations the server removed before showing the answer is printed next to it.

The expected charges were set by the Nyaya team from each case's facts and the 15 offenses in the checklists; they have not been reviewed by a prosecutor. The Kowalski case is battery with serious bodily injury (Pen. Code 243(d)), which is not in the checklists yet, so simple battery is the expected charge there.

Abstention accuracy (did Nyaya decline the unanswerable question?) is printed in the Counts column. "Macro F1" is the mean F1 across the four tasks, using the totals over all cases.

## Re-scoring a saved run

```
node bench/run.js --rescore bench/results/<file>.json
```

This scores a saved run against the current answer keys without starting the server or calling Claude, and writes `<timestamp>-<mode>-rescored.json`. Runs saved from 2026-12-10 on keep what this needs (passages, events, contradictions, the table and the answers, under `cases[].replay`). Earlier runs are refused.

## Scoring change (2026-12-10)

A review of the 2026-12-10 Claude run found that most of its errors came from the scoring, not from Nyaya:

- **Timeline.** All 59 "false positives" were events the record gives no time for (for example "Marsh transported to Lakeside substation"). The answer key only lists timed events, so these were outside the key, not wrong. Precision on timed events was already 100%. Untimed events are now reported in their own count.
- **Contradictions.** Several "extra" predictions were a key conflict cited through another passage that states the same thing. For example, "Malhotra: dark shirt vs Kowalski: red flannel" is conflict C3, with Kowalski's own answer in place of Benson's. 10 such alternatives were added to the keys (`alsoA` / `alsoB`). Each one was checked against the document text, and each states the same side of the same conflict. Repeat predictions of a conflict already found are now duplicates.
- **Questions.** Claude answered all 27 answerable questions correctly with a support passage cited, and declined all 3 unanswerable ones, yet scored 29% precision. That metric counted every extra cited passage as an error, while Nyaya's rules tell it to cite both sides of a disagreement. P/R now measure whether the answer is right. The old number is kept as "citation focus".

No new expected items were added to the keys. Growing a key only where the model succeeded would bias it. Predictions that look like real conflicts missing from the key are listed below for a person to decide.

### Candidate key additions (needs a human decision)

From the 2026-12-10 Claude run's unmatched contradictions:

- burglary-vance: Ames says she did not see the man's face clearly (written statement) vs her showup identification "I'm fairly sure that's him".
- burglary-vance: the report lists "a silver wristwatch"; Fitch identifies a silver Omega (omission of identifying detail).
- assault-kowalski: Kowalski says Pratt "swung at me"; the video shows a two-handed push, not a swing.
- dui-marsh: CAD has the arrestee arriving at the substation at 00:31, after the report's 0020 observation start.

From the 2026-12-10 5-case Claude run (new cases):

- robbery-delacroix: the register audit shows $212 missing; $180 in cash was found in the apartment.
- dv-thibodeaux: Varga told the dispatcher Thibodeaux took her car keys; the incident report never mentions the keys or how he reached Route 4.
- dv-thibodeaux: Pruitt heard the door slam about five minutes after the 1:30 bang, but at 01:39 Varga says he "just walked out".

Three findings in that run were the key's own contradictions cited from a sibling passage, and were added as alternatives: robbery C5 ("reads one hour ahead of actual time"), robbery C6 (911 "A black hoodie with the hood up."), and dv C1 (the letter's "I exaggerated when I called 911" and the ER physician history).

The rest were minute-level differences between clocks (2339 vs 23:38, 02:10 vs 02:11, 0004 vs 00:05) or rounding (0.092 reported as 0.09). They are arguably real but low value, and stay as false positives.

## Scoring and key changes (2026-12-13)

- **Full law library.** Before this change the benchmark server only saw the 33-section core California library (and 12 federal sections), while the app uses the full library (10,116 California and 1,249 federal sections). Runs now use the full library when it is built. This does not change re-scoring of saved runs.
- **`acceptIf` for unanswerable questions.** In the 2026-12-13 run, assault-kowalski Q10 ("What weapon did the attacker use?") was answered "No passage in the record mentions a weapon; every account describes a single blow" and scored wrong because the answer was not flagged as declined. `acceptIf` was added to the four unanswerable questions where the record itself shows the thing is absent: assault-kowalski Q10 (weapon: every account describes a punch), burglary-vance Q10 (the report says no lab result has been received), dui-marsh Q10 (the record has breath tests only, no blood draw) and robbery-delacroix Q9 (the clerk saw no car and the camera shows none). The other six unanswerable questions are about things the record is simply silent on (a name, a calibration date, a test or exam nobody mentions); a decline already handles them.
- **Contradiction alternative.** assault-kowalski C6 (Benson: punched without warning vs Kowalski: "He swung at me first") gets `alsoA` Pratt's own denial in the ER record, "I never touched him." It is the victim's side of the same who-started-it conflict, against the same Kowalski passage. The 2026-12-13 run's other 8 unmatched contradictions were different points (swing vs push, raised fist vs push, Benson's position, Ames's face vs her showup ID, CAD arrival vs observation start, 0.09 vs 0.089 rounding, test order, prior choking) and stay false positives.

Re-scored with `--rescore` (macro F1 / contradictions P, R / questions answered right, abstention / rubric):

| Run | Before | After |
|---|---|---|
| 2026-12-13 Claude | 86.9% / 67%, 62% / 55 of 56, 9 of 10 / 96.7% | 88.0% / 70%, 66% / 55 of 55, 10 of 10 / 98.2% |
| 2026-12-10 Claude | 87.1% / 51%, 90% / 55 of 55, 10 of 10 / 96.1% | unchanged |

## Harder cases and questions (added 2026-12-10)

The original 3 cases had single-fact questions that Claude answered 27 out of 27. Two harder cases (`robbery-delacroix`, `dv-thibodeaux`) and 5 hard questions per original case were added, bringing the benchmark to 5 cases, 64 answerable questions (23 of them hard) and 10 unanswerable ones. Hard questions are reported on their own line ("Hard questions: x/23") so an average cannot hide them.

Offline on 2026-12-10, the full benchmark scores 54.1% macro F1, and offline answers 4 of the 23 hard questions. Claude was run on the full set the same day; see the 5-case rows under Results.

Known limits of the keyword grading on hard questions: some keywords are short words that also match other text (for example `one`, `two`, `three` for the drinks question), so a wrong answer can still pass. Read the per-question details in the results file before trusting a high score.

## Results

| Run | Timeline F1 | Contradictions F1 | Table F1 | Questions F1 | Macro F1 |
|---|---|---|---|---|---|
| Claude (claude-opus-5-5), 2026-12-10, old scoring | 59.6% | 45.6% | 90.6% | 44.4% | 60.1% |
| Same run, new scoring | 97.8% | 62.7% | 90.6% | 100% | **87.8%** |
| Offline, 2026-12-10, new scoring | 97% | 0% | 72% | 77% | 61.3% |
| **5 cases + hard questions**, Claude (claude-opus-5-5), 2026-12-10 | 98.7% | 58.5% | 84.7% | 100% | 85.5% |
| Same run, after the 3 key alternatives above | 98.7% | 65.0% | 84.7% | 100% | **87.1%** |
| 5 cases + hard questions, offline, 2026-12-10 | 97% | 0% | 68% | 51% | 54.1% |

The Claude run under the new rules:

| Task | P | R | Counts |
|---|---|---|---|
| timeline | 100% | 96% | tp 45, fp 0, fn 2, duplicates 14, untimed 59 |
| contradictions | 49% | 89% | tp 16, fp 17, fn 2, duplicates 6 |
| table | 84% | 98% | unchanged |
| questions | 100% | 100% | 27/27 answered right and cited, abstain 3/3, citation focus 29% |

### The 5-case run (2026-12-10, `2026-12-10T09-14-36-511Z-claude.json`, re-scored as `...09-42-48-177Z-claude-rescored.json`)

Cost: 140 Claude calls, an estimated $5.34 at list prices; about 5 to 6 minutes per case.

| Task | P | R | Counts |
|---|---|---|---|
| timeline | 100% | 97% | tp 75, fp 0, fn 2 |
| contradictions | 51% | 90% | tp 26, fp 25, fn 3, duplicates 10 |
| table | 74% | 99% | tp 69, fp 24, fn 1 |
| questions | 100% | 100% | 55/55 answered right and cited, abstain 10/10, **hard 23/23** |

What it shows:

- **Questions are no longer the weak point, even hard ones.** The answers were read by hand, not just keyword-matched: Claude applied the DVR offsets (22:47:45 to 22:41:45; one hour back on the robbery video), did the minute arithmetic (38, 19, 13, about 9), gave every side of each conflict, and declined all 10 unanswerable questions, including the cousin's name and the PAS calibration. It also flagged its own assumptions ("the CAD entry records when Barrett reported the detention, which may not be the exact moment"). Harder questions would need to be a different kind (longer records, scanned pages, many more documents), not more of the same.
- **Table precision (74%) is a product issue.** 20 of the 24 false positives are cells where Claude wrote that the source does not say something ("No identification. Pruitt states 'I did not see anyone'") instead of marking the cell not stated. The text is accurate, but the cell shows as filled, so a reviewer scanning the table sees an answer where there is none. The fill prompt or a post-check should turn these into not-stated cells.
- **Contradictions over-report.** Recall is 90%, but about half of what Claude flags is low value: omissions ("the 911 call gives less description than the report"), vantage differences that are not conflicts, and minute-level clock differences. A few are real and listed under Candidate key additions.

That run was saved before runs kept replay data, so its new scores were computed with a one-off script from its saved per-item details, not with `--rescore`. The next Claude run can be re-scored directly.

**Read 87.8% with care.** It is above the 85% target, but it comes from the scoring change, not from a better Nyaya. The benchmark is also too small and too easy to support that claim:

- There are 3 cases and 27 answerable questions, and the questions are single-fact lookups that Claude now gets 100% right.
- Contradiction precision (49%) is the real weak spot. Nyaya reports many minor clock and rounding differences.
- Offline Q&A returns passages verbatim. Its 77% is generous, because a passage that contains the keywords counts as a right answer.

Before the 85% target means anything, the benchmark needs harder questions (multi-step, conflicting sources, "who said what when"), more and messier cases, and a person to decide the key candidates above.

## Baseline (offline, 2026-12-05, old scoring)

| Task | P | R | F1 | Cite | Extra |
|---|---|---|---|---|---|
| timeline | 69% | 85% | 76% | 100% | – |
| contradictions | – | 0% | 0% | – | – |
| table | 84% | 55% | 67% | 89% | 74% answer |
| questions | 19% | 78% | 31% | 52% | 81% answer, abstain 1/3 |

Macro F1 was 43.5%. Offline Q&A returns the top 5 passages verbatim. Offline contradiction detection is deliberately narrow (FINDINGS F-13). The timeline missed p.m. times because of FINDINGS F-02, which has since been fixed.
