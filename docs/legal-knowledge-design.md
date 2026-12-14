# Design: legal knowledge in Nyaya

Status: proposal, 2026-12-13. Nothing here is built yet.

## In one paragraph

Today Nyaya knows the case file and nothing else. It is deliberately forbidden from citing law (rule 5 in `server/ai.js` says "Legal research verification is not available in this workspace"). This design gives Nyaya a **law library** for the office's state: statutes, jury instructions and, later, case law. Nyaya answers legal questions from that library and **cites the exact section, just as it cites a passage of a police report today**. On top of the library come the features a prosecutor actually asks for: what the charges need you to prove and whether the file proves it, evidence problems the defense will raise, sentencing add-ons, and material that has to be disclosed to the defense. Claude can still use its general legal knowledge, but anything not backed by the library is labelled **Unverified**, and Nyaya never shows a case or statute citation it could not check.

## Why not just let Claude answer from memory

Claude knows a lot of law, so the simple version would be to delete rule 5. We should not, for three reasons:

1. **Law depends on the state, and it changes.** "Burglary" has different elements in California, Texas and New York, and statutes are amended every session. Claude's memory has a cutoff and can mix states.
2. **Invented citations end careers.** Courts have sanctioned lawyers for filing briefs that cite cases an AI made up. One fake citation in a demo would end a prosecutor pilot.
3. **Nyaya's whole pitch is "every sentence is traceable."** Legal answers should meet the same bar as factual ones.

So Claude does the reasoning, and the library supplies the text it reasons from.

## Which state's law? (the jurisdiction setting)

Nobody has to type the state every time:

- **Office setting (set once).** When an office is set up, an administrator picks its jurisdiction, for example "California — Riverbend County District Attorney". Every new case inherits it. This is the default Nyaya uses.
- **Per-case override.** A case can be switched to another state or to federal law. This covers federal task-force cases, cases moved to another county or state, and cases involving several states.
- **Nyaya double-checks.** When documents come in, Nyaya looks for jurisdiction clues: code citations such as "PC 459", agency names and addresses. If they don't match the setting, it shows a warning ("These reports cite the Texas Penal Code, but this case is set to California").
- **No library for that state yet:** Nyaya looks the law up live, from that state's official statutes site only, and keeps a section only if its text is found word for word on a page it fetched. Anything it cannot find there is Unverified general knowledge. It never borrows another state's statutes.
- **Bar licences (built 2026-12-13).** Each person records the states they are licensed in. Lawyers generally may practise only where they are licensed (or are admitted for one case), and this holds for government and private firms alike, so an office's cases are usually in its home state. Nyaya warns on the case Overview when no lawyer on the team is licensed in the case's state. Federal cases need a licence in any state.
- **What is loaded (built 2026-12-13).** Federal Title 18 is always loaded. The office's home state is stored in full (California: Penal, Vehicle and Evidence codes). Other states are looked up live and cached, instead of storing all 50 states. A later step can store a state in full when an office there signs up.

The case record already has a free-text `jurisdiction` field (`server/index.js`, sent to Claude in `renderRecord`). This becomes a fixed list of supported jurisdictions, plus an office-level default.

## The law library

The library is a second kind of record next to the case record, built the same way: text broken into passages, each with a stable ID.

| Layer | What | Where it comes from | When |
|---|---|---|---|
| Statutes | The state's criminal code, starting with the offenses prosecutors charge most often. Later, the evidence code, criminal procedure and the vehicle code (DUI). | The legislature's official site or bulk download. Statute text is public domain. | Phase 1 |
| Jury instructions | The state's criminal jury instructions. These are the best plain-language lists of what must be proven for each charge. | Published by the state's courts. Licensing varies by state, so check terms before loading (see Open questions). | Phase 1 |
| Case law | Published appellate opinions on evidence, search and seizure, Miranda, identification and similar topics. | The CourtListener API from the Free Law Project, which is free with a token. It also has a citation-lookup service designed to catch made-up citations. | Phase 3 |
| Office material | The office's own charging guidelines, policies and approved forms. | Uploaded by the office. | Later |

Each library passage gets an ID such as `LAW-CA.PC459.s001` and keeps its source URL, the date it was retrieved, and the code's "current through" date. Every legal answer shows how current the source is ("Penal Code current through 2026 session, retrieved 2026-12-01").

### How Nyaya finds the right law for a question

The California Penal Code alone has thousands of sections, too many to send with every request. Each Claude call gets only the relevant part:

1. An **offense index** maps common offenses to their statute sections, jury instructions and related sections (lesser included offenses, enhancements, defenses). It is written once per state and checked by a person.
2. For a question, Nyaya picks sections from the index and from keyword search over the library (`server/search.js` already does this for case passages). These are sent in a `<law_library>` block next to the `<case_record>`.
3. The law block is cached like the case record, so follow-up questions on the same case cost little.

## How legal answers are checked

This reuses the citation checks we already have:

- **Library citations** use the same passage-ID check as case citations. An ID that is not in the library is dropped, and the sentence is shown as **Unsupported**.
- **Kinds of sentence:** today each sentence is `fact`, `inference` or `gap`. Add `law`, a statement of what a statute or instruction says, which must cite a library passage. Add `general_legal`, Claude's general legal knowledge with no library support, which is shown with an **Unverified — check before relying** label.
- **Citation-shaped text** (`§ 459`, `People v. …`, `123 Cal.App.4th 456`) that appears in a sentence but is not in the library is checked with the CourtListener citation lookup when that is enabled. If it can't be confirmed, it is removed and the answer notes that a citation was removed. Nyaya never shows an unchecked citation.
- **Privacy:** only bare citations, such as "People v. Smith, 12 Cal.4th 34", are sent to outside lookups. Never case facts, names or document text. Case material goes only to Claude, as it does today.

## Features, in the order to build them

### Phase 1 — Law in Ask Nyaya (the base everything else uses)

- Office and case jurisdiction setting, plus the mismatch warning.
- Load the library for one state: statutes and jury instructions for an initial list of offenses. Choose them to cover our five benchmark cases: burglary, assault, DUI, robbery and domestic violence, plus related offenses such as receiving stolen property, vandalism and resisting arrest.
- Ask Nyaya answers legal questions with law citations. A law citation chip opens the section text the same way a ¶ chip opens a passage.
- The guardrails in `server/ai.js` change:
  - Rule 5 becomes "cite legal authority only from `<law_library>`; anything else is general knowledge and must be labelled".
  - Rule 6 changes too: see the decision below.

### Phase 2 — Elements, filled automatically

The **Elements matrix** (`web/src/views/Issues.jsx`, `issues` in the store) already exists. Today a person types each element and its `authority` by hand; the demo seed even says "verify against an official source".

- **Add a charge:** the attorney picks an offense. Nyaya fills in its elements from the jury instruction, with the authority cited to the library.
- **Map the file:** Nyaya proposes supporting and contrary passages for each element, plus what is missing. It uses the existing approval cards, so nothing enters the matrix until a person approves.
- **Charges the facts may support:** a list of offenses whose elements the file appears to touch, each showing how many elements have support, how many are contradicted and how many are missing. It also lists lesser included offenses and sentencing add-ons (weapon, injury, priors, protected victim) that the facts may raise. By default it shows **coverage only**. A ranked **Possible charges** list appears only when an attorney asks; see option C below.

### Phase 3 — Evidence problems, the defense view, and disclosure

- **Evidence problems scan.** Each item cites both the file passage and the rule it raises:
  - hearsay and its exceptions, such as 911 calls and excited utterances;
  - Miranda and voluntariness of statements;
  - search and seizure;
  - suggestive identification procedures, such as a single-suspect show-up;
  - gaps in the chain of custody;
  - lab or blood-draw timing (DUI).
- **Defense view.** The existing **Challenge review** gets legal grounds: likely suppression motions, likely defenses (self-defense, consent, mistaken identity) and the elements that are weakest on the file. This covers the "loopholes" question: Nyaya finds the holes before the defense does.
- **Disclosure flags (Brady/Giglio).** Nyaya flags material that may help the defense or affect a witness's credibility. Examples: a witness's recantation, a prior inconsistent statement, a deal offered to a witness. Each goes into the existing **Disclosure review** queue (the `flag_for_disclosure_review` proposal already exists). Only an attorney decides, as today.
- **Case law** from CourtListener for these topics, limited to the office's state and federal courts.

### Later

More states (each needs its library and offense index), office policies and charging guidelines, and feeding the library into Vivek's drafting features so drafted motions cite real authority.

## A decision for you and Vivek: how far Nyaya goes

The README (from the R&D strategy report) commits Nyaya to never assessing guilt and never recommending charges, pleas or settlements. The features above come close to that line, so pick one of these on purpose:

- **A. Map, don't recommend (my recommendation).** Nyaya shows which charges the evidence touches and, element by element, what is proven, contradicted or missing. It never says "charge X". The attorney decides. This keeps the existing promise, is far easier to defend to an elected District Attorney and a state bar, and is still most of what a busy prosecutor wants.
- **B. Recommend.** Nyaya says "the strongest charge is X". This is more impressive in a demo but riskier: an office could be accused of letting an AI make charging decisions, and the strategy report argued against it.
- **C. Both: coverage by default, possible charges when an attorney asks (chosen direction, 2026-12-13).**
  - **By default** Nyaya behaves as in A. The Elements matrix shows coverage, and Nyaya never suggests a charge on its own.
  - **When an attorney asks** ("What could we charge?", or a **Possible charges** button), Nyaya returns a ranked list of possible charges. For each charge it shows:
    - the statute and jury instruction it comes from, cited to the library;
    - each element, marked proven, contradicted or missing, with the file passages behind each mark;
    - the strongest and weakest points, likely defenses, and lesser included offenses and sentencing add-ons;
    - a plain reason for the ranking ("all elements supported; identity is contested").
  - **The ranking is by how well the file supports each charge.** It is evidence analysis, not advice on what the office should do.
  - **Safeguards:**
    - Only attorney roles can run it.
    - Every run is recorded in the audit log: who asked, when, and what Nyaya returned.
    - The list is labelled "Possible charges for attorney review. The charging decision is yours."
    - Nothing is added to the case until the attorney picks a charge. Picking one adds it to the Elements matrix through the normal approval card.
    - The office can turn the feature off in its settings, since some District Attorney offices will not want it.
  - **Still off-limits even on request:** plea or sentencing recommendations, a statement that the defendant is guilty, judgments of whether a witness is credible, and final disclosure decisions.
  - **Guardrail rule 6 changes to:** "Do not recommend charging decisions unless the attorney has asked for possible charges. Then rank them by evidentiary support, show the elements, and leave the decision to the attorney. Never recommend pleas or sentences, or conclude guilt."

Either way, the screen shows "Analysis for attorney review, not legal advice", and every legal answer shows its jurisdiction and how current the sources are.

## How we measure it (benchmark)

Add a **legal track** next to the existing case-file benchmark in `bench/`:

1. **Our own legal cases.** Fictional fact patterns, some reused from our five cases, with an answer key written for the chosen state. The key lists the charges the facts support, each element and the passages proving it, the evidence problems, and the disclosure items. It is graded with **weighted rubrics, as in PRBench**: each point has a weight, and some mistakes count as critical failures.
   - Critical failures: a made-up citation, citing the wrong state's law, or missing an obvious disclosure item.
   - The key needs review by a real prosecutor in that state. This fits the county-validation goal.
2. **Public checks** from the list Vivek sent:
   - LegalBench `hearsay` (95 yes/no questions) and related rule-application tasks, for the evidence-problems feature;
   - PRBench's legal split, sampled, for the quality of open-ended answers;
   - LEXam's criminal-law section as an optional general reasoning check (Swiss law, so it is not a product metric).
3. **Rate of made-up citations.** It must be zero on every run, and it is reported on its own line.

## Rough cost and effort

- **Cost per call.** Legal answers add the relevant library sections to each call, roughly a few thousand to 20,000 tokens. With caching, a legal question should cost about the same as a normal Ask Nyaya question today, around $0.05–0.15.
- **Phase 1 for one state:** about 1–2 weeks. Most of the work is building and checking the library and offense index, not code.
- **Phase 2:** about 1 week. **Phase 3:** 2–3 weeks, plus building the legal-track benchmark.
- **The 2026-12-20 demo:** a small but real slice is possible. That is the jurisdiction setting, about 10 California offenses with statutes and jury instructions, and law-cited answers in Ask Nyaya, shown on *People v. Hale*. Anything beyond that should wait until after the demo.

## Built so far (2026-12-13)

- Law library: California Penal, Vehicle and Evidence codes (10,116 sections, official database as updated 2026-12-05) and federal Title 18 (1,249 sections, laws through January 6, 2025). `npm run law:build`.
- Must-prove checklists for 15 California offenses, 4 enhancements and 6 evidence rules, each element tied to the statute text. Marked as not yet reviewed by a California prosecutor.
- Office home state, per-case state, bar licences and the three warnings (documents from another state, no licensed lawyer, no stored library).
- Law in Ask Nyaya with law chips, Unverified labels and the citation checker; live lookup for other states.
- Possible charges (Option C): attorney-only, audited, office toggle, nothing added until the attorney adopts a charge, whose elements then become rows in the Elements matrix.
- Benchmark: weighted rubrics, law questions, expected charges, made-up citations shown.

## Open questions

1. **First state.** It decides which library to build. The demo data already uses California (PC 459), so California is the default until a pilot office is known.
2. **Jury instruction licensing** for that state: can we store and show the text, or only link to it?
3. **Case law and the "fictional cases only" rule.** That rule is about case files. Statutes are public law and are fine. Published court opinions are public too, but they name real people. Confirm that using them as legal authority (not as case data) is acceptable.
4. **Option C** (possible charges on request) is the chosen direction. Confirm it with Vivek, and decide whether offices get it on or off by default.
5. **Which codebase to build on.** If we move onto Vivek's branch, the library should go in his storage layer. The design is otherwise the same.
