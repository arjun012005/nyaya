// Demo data. Every person, agency, company, address and case number below is
// fictional and exists only to exercise the product. Nothing here is real.
import * as store from "./store.js";
import { ingestFile } from "./ingest.js";
import { TEMPLATES, cellKey } from "./tables.js";
import { hashPassword } from "./auth.js";

const SYS = { name: "Demo seed", role: "system" };
const T = (s) => s.replace(/^\n/, "").replace(/^ {2}/gm, "");

// ---------------------------------------------------------------------------
// Prosecution demo: People v. Hale (fictional)

const HALE_DOCS = [
  {
    id: "SRC-hale-ir",
    name: "Incident Report IR-26-08812.txt",
    kind: "police_report",
    custodian: "Riverbend PD - Records",
    origin: "Agency transfer (RMS export)",
    text: T(`
  [Page 1]
  RIVERBEND POLICE DEPARTMENT - INCIDENT REPORT

  Report No. IR-26-08812. Offense: Residential burglary (PC 459). Reporting officer: Officer Daniel Reyes, Badge 4471. Date of incident: March 14, 2026. Location: 2218 Alder Court, Riverbend.

  At 2107 hours I was dispatched to 2218 Alder Court regarding a possible burglary in progress reported by a neighbor.

  I arrived on scene at 2114 hours. I observed the rear sliding door of the residence open with pry marks on the frame near the latch.

  A neighbor, Linda Park, met me in the driveway and stated she saw a man in a grey hooded sweatshirt leave through the side gate carrying a black backpack and walk north toward Birch Street.

  At approximately 2131 hours, Officer Kim Tran detained a male matching the description near Alder Court and Birch Street. The male identified himself as Marcus Hale. He was wearing a dark blue jacket and carrying a black backpack.

  [Page 2]
  A search of the backpack incident to detention revealed a silver Dell laptop and a wooden jewelry box. Hale stated, "I found the bag by the dumpster."

  Linda Park was brought to Birch Street for an in-field showup at 2148 hours. Park stated, "That looks like him, I think. The hoodie was grey though."

  The homeowner, Sandra Okafor, arrived at 2215 hours and identified the laptop as hers by a sticker on the lid.

  No fingerprints were collected from the sliding door at the time of this report. A request for latent print processing has been submitted.
  `),
  },
  {
    id: "SRC-hale-park",
    name: "Witness Statement - Linda Park.txt",
    kind: "witness_statement",
    custodian: "Officer D. Reyes",
    origin: "Agency transfer (RMS export)",
    text: T(`
  WRITTEN STATEMENT OF LINDA PARK - taken by Officer D. Reyes, March 14, 2026, 2155 hours.

  I live at 2220 Alder Court, next door to Sandra Okafor.

  At about 9:30 p.m. I heard a loud crack from the back of Sandra's house. I went to my kitchen window.

  I saw a man come out through Sandra's side gate. He was wearing a grey hoodie with the hood up and was carrying a black backpack. He walked fast toward Birch Street.

  It was dark and the streetlight by the gate has been out for weeks. I did not see his face clearly.

  I called 911 right after he left.
  `),
  },
  {
    id: "SRC-hale-alv",
    name: "Witness Statement - Tom Alvarez.txt",
    kind: "witness_statement",
    custodian: "Officer K. Tran",
    origin: "Agency transfer (RMS export)",
    text: T(`
  WRITTEN STATEMENT OF TOM ALVAREZ - taken by Officer K. Tran, March 14, 2026, 2205 hours.

  I was walking my dog on Birch Street at around 9:05 p.m.

  I saw a man in a dark blue jacket standing by the dumpster behind the Birch Street laundromat. He was holding a black backpack and looking inside it.

  A few minutes later I saw a different man, taller, in a light-colored hoodie, running north across Birch Street.

  I did not see where the second man went.
  `),
  },
  {
    id: "SRC-hale-bwc",
    name: "BWC-003 Transcript - Officer Reyes.txt",
    kind: "transcript",
    custodian: "Riverbend PD - Digital Evidence",
    origin: "Evidence system export (transcript only)",
    text: T(`
  BODY-WORN CAMERA TRANSCRIPT - Device BWC-003 (Officer D. Reyes). Timecodes are elapsed time from the start of recording. Device clock at recording start: 2026-03-14 21:20:41.

  [00:00:12] OFFICER REYES: Dispatch, 4471, I'm on scene at Alder Court.
  [00:01:40] OFFICER REYES: Rear slider's open. Pry marks on the frame by the latch.
  [00:03:05] LINDA PARK: He went out the side gate, toward Birch. Grey hoodie, hood up.
  [00:03:20] OFFICER REYES: Did you see his face?
  [00:03:24] LINDA PARK: No, not really. It was too dark back there.
  [00:27:15] OFFICER REYES: Ma'am, is this the person you saw?
  [00:27:22] LINDA PARK: That looks like him, I think. The hoodie was grey though. His jacket is blue.
  `),
  },
  {
    id: "SRC-hale-vic",
    name: "Victim Statement - Sandra Okafor.txt",
    kind: "witness_statement",
    custodian: "Officer D. Reyes",
    origin: "Agency transfer (RMS export)",
    text: T(`
  STATEMENT OF SANDRA OKAFOR - March 14, 2026, 2230 hours.

  I left my house at about 7:00 p.m. to go to my sister's. I locked the rear sliding door before I left.

  My neighbor Linda called me at 9:12 p.m. and said someone was in my backyard.

  When I got home, my Dell laptop, a jewelry box containing two gold rings and a pearl necklace, and $300 in cash from the kitchen drawer were missing.

  The laptop has a blue "Riverbend Runners" sticker on the lid.
  `),
  },
  {
    id: "SRC-hale-prop",
    name: "Property and Evidence Log PE-26-1190.txt",
    kind: "evidence_log",
    custodian: "Riverbend PD - Property Room",
    origin: "Evidence system export",
    text: T(`
  PROPERTY AND EVIDENCE LOG - PE-26-1190 - Related report IR-26-08812.

  Item 1: Silver Dell laptop with "Riverbend Runners" sticker. Recovered from black backpack, Birch Street. Collected by Officer K. Tran, 2140 hours. Booked 2350 hours.

  Item 2: Wooden jewelry box containing one gold ring. Recovered from black backpack. Collected by Officer K. Tran, 2140 hours. Booked 2350 hours.

  Item 3: Black nylon backpack. Collected by Officer K. Tran, 2140 hours. Booked 2350 hours.

  Chain of custody: Items 1-3 transferred from Officer K. Tran to Evidence Technician R. Moss on March 15, 2026 at 0810 hours.

  No currency was recovered or booked.
  `),
  },
];

// ---------------------------------------------------------------------------
// Professional demo: Ramirez v. Northfield Logistics (fictional)

const RAM_DOCS = [
  {
    id: "SRC-ram-complaint",
    name: "Email - Ramirez to HR (2026-03-03).eml",
    kind: "email",
    custodian: "Client production (E. Ramirez)",
    origin: "Client upload",
    text: T(`
  From: Elena Ramirez <eramirez@northfield-logistics.example>
  To: HR Team <hr@northfield-logistics.example>
  Date: March 3, 2026 9:42 AM
  Subject: Formal complaint - supervisor conduct

  I am filing a formal complaint about comments my supervisor, Dale Whitcomb, made about my national origin at the February 26 shift meeting, in front of the night crew.

  This is the third time this has happened. I would like this investigated and I would like to be told what the process is.
  `),
  },
  {
    id: "SRC-ram-forward",
    name: "Email - HR forward to Whitcomb (2026-03-04).eml",
    kind: "email",
    custodian: "Defendant production NLI-000412",
    origin: "Opposing production",
    text: T(`
  From: Priya Natarajan <pnatarajan@northfield-logistics.example>
  To: Dale Whitcomb <dwhitcomb@northfield-logistics.example>
  Date: March 4, 2026 8:15 AM
  Subject: FW: Formal complaint - supervisor conduct

  Dale, forwarding Elena's complaint for your awareness. Please do not discuss it with her until we have scheduled the investigation interview.
  `),
  },
  {
    id: "SRC-ram-review",
    name: "Performance Review - Ramirez 2025.txt",
    kind: "business_record",
    custodian: "Defendant production NLI-000201",
    origin: "Opposing production",
    text: T(`
  ANNUAL PERFORMANCE REVIEW - Elena Ramirez, Shift Lead, Dock Operations. Review date: December 12, 2025. Reviewer: Dale Whitcomb.

  Overall rating: Exceeds Expectations.

  Comments: Elena consistently hits throughput targets and is the go-to lead for training new hires. No performance concerns.
  `),
  },
  {
    id: "SRC-ram-term",
    name: "Termination Letter (2026-03-28).txt",
    kind: "business_record",
    custodian: "Client production (E. Ramirez)",
    origin: "Client upload",
    text: T(`
  March 28, 2026

  Dear Ms. Ramirez,

  This letter confirms that your employment with Northfield Logistics, Inc. is terminated effective immediately due to repeated failure to meet performance standards.

  Sincerely, Dale Whitcomb, Operations Manager
  `),
  },
  {
    id: "SRC-ram-depo-dw",
    name: "Deposition Excerpt - Dale Whitcomb.txt",
    kind: "deposition",
    custodian: "Court reporter (certified transcript)",
    origin: "Deposition, October 6, 2026",
    text: T(`
  [Page 42]
  Q. When did you first learn that Ms. Ramirez had made a complaint to HR?

  A. Sometime in April, after she was already gone.

  Q. Before March 2026, had you documented any performance problems with Ms. Ramirez?

  A. I had talked to her about it verbally. There was nothing written.

  [Page 43]
  Q. Who made the decision to terminate her employment?

  A. I did. HR signed off on it.
  `),
  },
  {
    id: "SRC-ram-depo-pn",
    name: "Deposition Excerpt - Priya Natarajan.txt",
    kind: "deposition",
    custodian: "Court reporter (certified transcript)",
    origin: "Deposition, October 9, 2026",
    text: T(`
  [Page 18]
  Q. Did you inform Mr. Whitcomb that Ms. Ramirez had filed a complaint?

  A. Yes. I sent him a copy the next morning. That is our standard practice so the manager is aware.

  Q. Was an investigation interview ever scheduled?

  A. It was on the calendar for March 30. She was terminated before that.
  `),
  },
];

function pid(sourceId, snippet) {
  const p = store.all("passages", { sourceId }).find((x) => x.text.includes(snippet));
  if (!p) throw new Error(`Seed: passage not found in ${sourceId}: "${snippet}"`);
  return p.id;
}

const reviewed = (by, role, at, note = "") => [{ at, by, role, action: "accepted", note }];

// --- Fictional provenance for demo items -----------------------------------------
// The demo cases show the same mix a real case would: items a person added, items
// Nyaya found when someone ran Analyze or a scan, and Nyaya chat suggestions a
// person approved. Each spec is applied to a collection in insertion order, and
// matching audit entries are written so every item's History reads true.
const DEMO_MODEL = "claude-opus-5-5";
const DEMO_NYAYA = `Nyaya (${DEMO_MODEL})`;
const madeBy = (name, at) => ({ how: "manual", name, at });
const foundBy = (name, at) => ({ how: "ai", name, at });
const suggested = (name, at) => ({ how: "proposal", name, at });
const plus = (iso, minutes) => new Date(Date.parse(iso) + minutes * 60000).toISOString();

const setDemo = (collection, id, patch) => Object.assign(store.get(collection, id), patch);

function logAt(caseId, actor, role, action, target, detail, at) {
  store.insert("audit", { caseId, at, actor, role, action, target, detail }, { persist: false });
}

function applyDemoProvenance(c, plan) {
  const roleOf = (name) => c.team.find((t) => t.name === name)?.role ?? "";
  const log = (name, action, target, detail, at) => logAt(c.id, name, roleOf(name), action, target, detail, at);
  const fields = (spec) => {
    if (spec.how === "manual") return { method: "manual", model: null, createdBy: spec.name, createdAt: spec.at };
    if (spec.how === "ai") return { method: "ai", model: DEMO_MODEL, createdBy: spec.name, createdAt: spec.at };
    return { method: "nyaya_proposal", model: DEMO_MODEL, proposedBy: DEMO_NYAYA, approvedBy: spec.name, createdBy: spec.name, createdAt: spec.at };
  };
  const created = (kind, rec, spec, summary) => {
    if (spec.how === "ai") return; // Nyaya-found items: History shows "Added by Nyaya · run by …" from the item itself.
    const origin = spec.how === "proposal" ? { via: "nyaya_proposal", mode: "claude", model: DEMO_MODEL, edited: false } : undefined;
    log(spec.name, `${kind}.created`, rec.id, { ...summary, ...(origin ? { origin } : {}) }, spec.at);
  };
  const fromSource = (passageId) => (passageId ? String(passageId).split(".")[0] : undefined);

  const ensure = (collection, specs) => {
    const items = store.all(collection, { caseId: c.id });
    if (items.length !== specs.length) throw new Error(`demo provenance: ${c.id} has ${items.length} ${collection}, plan lists ${specs.length}`);
    return items.map((rec, i) => [rec, specs[i]]);
  };

  for (const [a, spec] of ensure("assertions", plan.assertions ?? [])) {
    setDemo("assertions", a.id, { ...fields(spec), ...(spec.how === "ai" ? { fromSource: fromSource(a.support[0]) } : {}) });
    created("assertion", a, spec, { text: a.text, support: a.support });
    for (const h of a.history ?? []) log(h.by, `assertion.${h.action}`, a.id, { before: { status: "unreviewed" }, after: { status: h.action, text: a.text }, note: h.note ?? "" }, h.at);
  }
  for (const [e, spec] of ensure("events", plan.events ?? [])) {
    setDemo("events", e.id, { ...fields(spec), ...(spec.how === "ai" ? { fromSource: fromSource(e.supports[0]?.passageId) } : {}) });
    created("event", e, spec, { title: e.title });
    if (e.state !== "unreviewed") log(plan.eventReviewer, "event.updated", e.id, { before: { state: "unreviewed" }, after: { state: e.state } }, plus(spec.at, 26 * 60));
  }
  for (const [x, spec] of ensure("contradictions", plan.contradictions ?? [])) {
    setDemo("contradictions", x.id, fields(spec));
    created("contradiction", x, spec, { a: x.a, b: x.b, category: x.category, description: x.description });
    if (x.reviewer) log(x.reviewer, "contradiction.reviewed", x.id, { before: { disposition: "open", rationale: "" }, after: { disposition: x.disposition, rationale: x.rationale } }, x.reviewedAt);
  }
  for (const [d, spec] of ensure("disclosures", plan.disclosures ?? [])) {
    const patch = spec.how === "proposal" ? { method: "nyaya_proposal", proposedBy: DEMO_NYAYA, approvedBy: spec.name } : {};
    setDemo("disclosures", d.id, { ...patch, flaggedBy: spec.name, flaggedAt: spec.at });
    log(spec.name, "disclosure.flagged", d.id, { passageId: d.passageId, concern: d.concern, note: d.note, ...(spec.how === "proposal" ? { origin: { via: "nyaya_proposal", mode: "claude", model: DEMO_MODEL } } : {}) }, spec.at);
    if (d.decidedBy) log(d.decidedBy, "disclosure.decided", d.id, { before: { status: "pending_review" }, after: { status: d.status, rationale: d.rationale, productionId: d.productionId } }, d.decidedAt);
  }
  if (plan.tableFill) {
    for (const t of store.all("tables", { caseId: c.id })) {
      if (!Object.keys(t.cells).length) continue;
      const { name, at } = plan.tableFill;
      for (const cell of Object.values(t.cells)) Object.assign(cell, { method: "ai", model: DEMO_MODEL, by: name, at });
      setDemo("tables", t.id, { cells: t.cells });
      log(name, "table.filled", t.id, { mode: "claude", model: DEMO_MODEL }, at);
    }
  }
  for (const [kind, name, at] of plan.runs ?? []) log(name, kind, c.id, { mode: "claude", model: DEMO_MODEL }, at);
}

function demoCaseCreated(c) {
  // Timestamp the case and its seeded sources at the case's own creation date.
  for (const r of store.all("audit", { caseId: c.id })) if (r.action === "source.ingested") setDemo("audit", r.id, { at: plus(c.createdAt, 5) });
  logAt(c.id, SYS.name, SYS.role, "case.created", c.id, { title: c.title }, c.createdAt);
}

async function ingestAll(caseId, docs) {
  for (const d of docs) {
    await ingestFile({
      caseId,
      originalName: d.name,
      buffer: Buffer.from(d.text, "utf8"),
      mime: "text/plain",
      meta: { id: d.id, kind: d.kind, custodian: d.custodian, origin: d.origin },
      actor: SYS,
    });
  }
}

async function seedHale() {
  const c = store.insert("cases", {
    id: "CASE-hale",
    mode: "prosecution",
    title: "People v. Marcus Hale",
    caseNumber: "26-CR-04417",
    jurisdiction: "California (fictional Riverbend County)",
    lawState: "CA",
    matterType: "Residential burglary - PC 459",
    status: "Pre-preliminary hearing",
    createdAt: "2026-03-16T15:00:00Z",
    team: [
      { name: "A. Mendoza", role: "Deputy District Attorney" },
      { name: "J. Whitfield", role: "Supervising DDA" },
      { name: "S. Liu", role: "DA Investigator" },
      { name: "T. Brooks", role: "Paralegal" },
    ],
    deadlines: [
      { label: "Preliminary hearing", date: "2026-12-08" },
      { label: "Discovery production 002 due", date: "2026-12-01" },
    ],
    expected: [
      { label: "911 call audio and CAD log", status: "missing", note: "Requested from dispatch 2026-03-18; not received." },
      { label: "Latent print report (rear sliding door)", status: "missing", note: "IR says request submitted. No report in file." },
      { label: "BWC-003 video file", status: "received", note: "Received as MP4; transcript only is searchable." },
      { label: "Officer Tran body-worn camera", status: "missing", note: "Not listed in agency transfer. Confirm whether it exists." },
      { label: "Neighborhood canvass / private camera footage", status: "missing", note: "No canvass documented." },
    ],
  });
  await ingestAll(c.id, HALE_DOCS);

  // Manifest edge cases: a duplicate, an unsupported media file, a corrupt PDF.
  await ingestFile({ caseId: c.id, originalName: "Park statement (scanned copy).txt", buffer: Buffer.from(HALE_DOCS[1].text, "utf8"), mime: "text/plain", meta: { kind: "witness_statement", custodian: "DA intake", origin: "Email attachment" }, actor: SYS });
  await ingestFile({ caseId: c.id, originalName: "BWC-003.mp4", buffer: Buffer.from("demo placeholder for a video file"), mime: "video/mp4", meta: { kind: "media", custodian: "Riverbend PD - Digital Evidence", origin: "Evidence system export" }, actor: SYS });
  await ingestFile({ caseId: c.id, originalName: "Dispatch CAD log.pdf", buffer: Buffer.from("%PDF-1.4\n%corrupted-demo-file"), mime: "application/pdf", meta: { kind: "dispatch_record", custodian: "Riverbend Dispatch", origin: "Email attachment" }, actor: SYS });

  const P = {
    dispatch: pid("SRC-hale-ir", "At 2107 hours"),
    arrive: pid("SRC-hale-ir", "I arrived on scene at 2114"),
    parkToOfficer: pid("SRC-hale-ir", "A neighbor, Linda Park"),
    detain: pid("SRC-hale-ir", "Officer Kim Tran detained"),
    search: pid("SRC-hale-ir", "A search of the backpack"),
    showup: pid("SRC-hale-ir", "in-field showup"),
    homeowner: pid("SRC-hale-ir", "The homeowner, Sandra Okafor"),
    prints: pid("SRC-hale-ir", "No fingerprints were collected"),
    parkTime: pid("SRC-hale-park", "At about 9:30 p.m."),
    parkSaw: pid("SRC-hale-park", "I saw a man come out"),
    parkDark: pid("SRC-hale-park", "I did not see his face clearly"),
    parkCall: pid("SRC-hale-park", "I called 911"),
    alvTime: pid("SRC-hale-alv", "around 9:05 p.m."),
    alvDumpster: pid("SRC-hale-alv", "standing by the dumpster"),
    alvSecond: pid("SRC-hale-alv", "a different man, taller"),
    bwcHeader: pid("SRC-hale-bwc", "Device clock at recording start"),
    bwcOnScene: pid("SRC-hale-bwc", "I'm on scene at Alder Court"),
    bwcSlider: pid("SRC-hale-bwc", "Rear slider's open"),
    bwcFace: pid("SRC-hale-bwc", "No, not really"),
    bwcShowup: pid("SRC-hale-bwc", "His jacket is blue"),
    vicLeft: pid("SRC-hale-vic", "I left my house"),
    vicCall: pid("SRC-hale-vic", "called me at 9:12"),
    vicMissing: pid("SRC-hale-vic", "were missing"),
    vicSticker: pid("SRC-hale-vic", "Riverbend Runners"),
    prop1: pid("SRC-hale-prop", "Item 1:"),
    prop2: pid("SRC-hale-prop", "Item 2:"),
    custody: pid("SRC-hale-prop", "Chain of custody"),
    nocash: pid("SRC-hale-prop", "No currency"),
  };

  const asr = (text, attributedTo, support, status = "unreviewed", extra = {}) =>
    store.insert("assertions", { caseId: c.id, text, attributedTo, kind: "fact", method: "demo", model: null, confidence: 0.9, support, conflicts: [], status, history: [], createdAt: "2026-03-17T10:00:00Z", ...extra }, { persist: false });

  asr("Officer Reyes reports he was dispatched to 2218 Alder Court at 2107 hours.", "Officer D. Reyes", [P.dispatch], "accepted", { history: reviewed("A. Mendoza", "Deputy District Attorney", "2026-03-18T16:02:00Z") });
  asr("Officer Reyes reports arriving on scene at 2114 hours.", "Officer D. Reyes", [P.arrive], "flagged", { conflicts: [P.bwcHeader, P.bwcOnScene], history: [{ at: "2026-03-18T16:05:00Z", by: "A. Mendoza", role: "Deputy District Attorney", action: "flagged", note: "BWC device clock suggests later arrival. Confirm device clock offset." }] });
  asr("The rear sliding door was open with pry marks near the latch.", "Officer D. Reyes", [P.arrive, P.bwcSlider], "accepted", { history: reviewed("A. Mendoza", "Deputy District Attorney", "2026-03-18T16:06:00Z", "Corroborated by BWC-003 at 00:01:40.") });
  asr("Linda Park states she saw a man in a grey hoodie leave through the side gate carrying a black backpack.", "Linda Park", [P.parkSaw, P.parkToOfficer, P.bwcFace], "accepted", { history: reviewed("A. Mendoza", "Deputy District Attorney", "2026-03-18T16:08:00Z") });
  asr("Linda Park states she did not see the man's face clearly.", "Linda Park", [P.parkDark, P.bwcFace], "unreviewed");
  asr("Marcus Hale was wearing a dark blue jacket when detained at approximately 2131 hours.", "Officer D. Reyes", [P.detain], "unreviewed", { conflicts: [P.parkSaw] });
  asr("A silver Dell laptop and a wooden jewelry box were found in the backpack Hale was carrying.", "Officer D. Reyes", [P.search, P.prop1, P.prop2], "accepted", { history: reviewed("T. Brooks", "Paralegal", "2026-03-19T09:30:00Z") });
  asr("Hale stated he found the bag by the dumpster.", "Marcus Hale (via Officer Reyes)", [P.search], "unreviewed");
  asr("Tom Alvarez states he saw a man in a dark blue jacket holding a black backpack by the Birch Street dumpster at around 9:05 p.m.", "Tom Alvarez", [P.alvTime, P.alvDumpster], "unreviewed");
  asr("Tom Alvarez states he saw a different, taller man in a light-colored hoodie running north across Birch Street.", "Tom Alvarez", [P.alvSecond], "unreviewed");
  asr("Sandra Okafor reports a laptop, jewelry box with two gold rings and a pearl necklace, and $300 cash missing.", "Sandra Okafor", [P.vicMissing], "accepted", { conflicts: [P.prop2, P.nocash], history: reviewed("A. Mendoza", "Deputy District Attorney", "2026-03-18T16:20:00Z") });
  asr("The recovered laptop bears a \"Riverbend Runners\" sticker matching the homeowner's description.", "Property log / Sandra Okafor", [P.prop1, P.vicSticker], "accepted", { history: reviewed("A. Mendoza", "Deputy District Attorney", "2026-03-18T16:21:00Z") });
  asr("Hale entered the residence.", "Nyaya inference (rejected)", [P.search], "rejected", { kind: "inference", method: "demo", confidence: 0.3, history: [{ at: "2026-03-18T16:25:00Z", by: "A. Mendoza", role: "Deputy District Attorney", action: "rejected", note: "Possession is not entry. No source places Hale inside the residence." }] });

  const ev = (title, start, supports, state, extra = {}) =>
    store.insert("events", { caseId: c.id, title, date: "2026-03-14", time: start, supports, state, location: extra.location ?? "", actors: extra.actors ?? [], note: extra.note ?? "", method: "demo" }, { persist: false });

  ev("Homeowner leaves residence", "19:00", [{ passageId: P.vicLeft, claimedTime: "about 7:00 p.m." }], "unreviewed", { location: "2218 Alder Court", actors: ["Sandra Okafor"] });
  ev("Man in dark blue jacket seen at Birch Street dumpster with backpack", "21:05", [{ passageId: P.alvTime, claimedTime: "around 9:05 p.m." }, { passageId: P.alvDumpster, claimedTime: "" }], "unreviewed", { location: "Birch Street laundromat", actors: ["Tom Alvarez", "Unidentified man"] });
  ev("Neighbor calls homeowner about someone in backyard", "21:12", [{ passageId: P.vicCall, claimedTime: "9:12 p.m." }], "unreviewed", { actors: ["Linda Park", "Sandra Okafor"] });
  ev("Dispatch to 2218 Alder Court", "21:07", [{ passageId: P.dispatch, claimedTime: "2107 hours" }], "confirmed", { actors: ["Officer D. Reyes"] });
  ev("Man seen leaving through side gate", "21:30", [{ passageId: P.parkTime, claimedTime: "about 9:30 p.m." }, { passageId: P.parkSaw, claimedTime: "" }, { passageId: P.dispatch, claimedTime: "before 2107 hours (implied by dispatch)" }], "disputed", { location: "2218 Alder Court side gate", actors: ["Linda Park", "Unidentified man"], note: "Park's estimate (9:30) is after the 2107 dispatch and her 9:12 call to the homeowner. Sequence unresolved." });
  ev("Officer Reyes arrives on scene", "21:14", [{ passageId: P.arrive, claimedTime: "2114 hours" }, { passageId: P.bwcOnScene, claimedTime: "21:20:53 (device clock 21:20:41 + 00:00:12)" }], "disputed", { location: "2218 Alder Court", actors: ["Officer D. Reyes"], note: "Report and BWC device clock differ by about 7 minutes." });
  ev("Taller man in light hoodie seen running north across Birch Street", "", [{ passageId: P.alvSecond, claimedTime: "a few minutes after 9:05 p.m." }], "unreviewed", { actors: ["Tom Alvarez", "Unidentified man"] });
  ev("Hale detained near Alder Court and Birch Street", "21:31", [{ passageId: P.detain, claimedTime: "approximately 2131 hours" }], "confirmed", { actors: ["Officer K. Tran", "Marcus Hale"] });
  ev("Items collected from backpack", "21:40", [{ passageId: P.prop1, claimedTime: "2140 hours" }], "confirmed", { actors: ["Officer K. Tran"] });
  ev("In-field showup with Linda Park", "21:48", [{ passageId: P.showup, claimedTime: "2148 hours" }, { passageId: P.bwcShowup, claimedTime: "21:48:03 (device clock + 00:27:22)" }], "confirmed", { location: "Birch Street", actors: ["Linda Park", "Marcus Hale"], note: "Report time and BWC device clock agree within a minute here." });
  ev("Homeowner arrives and identifies laptop", "22:15", [{ passageId: P.homeowner, claimedTime: "2215 hours" }], "unreviewed", { actors: ["Sandra Okafor"] });
  ev("Items booked into property", "23:50", [{ passageId: P.prop1, claimedTime: "Booked 2350 hours" }], "unreviewed", { note: "Who held items between 2140 and 2350 is not documented." });

  const iss = (label, kind, description, authority, links, missing, questions) =>
    store.insert("issues", { caseId: c.id, label, kind, description, authority, links, missing, questions }, { persist: false });

  iss("Element 1 - Entry into a building / inhabited dwelling", "element", "The defendant entered a building or inhabited dwelling.", "Cal. Penal Code § 459 (statute text should be verified against an official source before relying on it).",
    [{ passageId: P.arrive, relation: "supporting" }, { passageId: P.bwcSlider, relation: "supporting" }, { passageId: P.vicLeft, relation: "supporting" }],
    ["Latent print report for rear sliding door", "Any source placing a specific person inside the residence"],
    ["Was the rear door locked when the homeowner left? (victim says yes - confirm she checked)"]);
  iss("Element 2 - Intent to commit theft or a felony at the time of entry", "element", "At the time of entry, the person intended to commit theft or a felony.", "Cal. Penal Code § 459 (verify).",
    [{ passageId: P.vicMissing, relation: "supporting" }, { passageId: P.prop1, relation: "supporting" }],
    [],
    ["Can intent at the time of entry be shown independently of possession?"]);
  iss("Issue - Identity of the person who entered", "issue", "Whether the evidence identifies Marcus Hale as the person who entered the residence. (Not a statutory element; tracked because it is contested.)", "",
    [{ passageId: P.parkSaw, relation: "supporting" }, { passageId: P.search, relation: "supporting" }, { passageId: P.parkDark, relation: "contrary" }, { passageId: P.bwcFace, relation: "contrary" }, { passageId: P.detain, relation: "contrary" }, { passageId: P.alvSecond, relation: "contrary" }, { passageId: P.alvDumpster, relation: "contrary" }],
    ["911 call audio (first description given)", "Officer Tran body-worn camera of detention", "Private camera footage on Alder Court / Birch Street", "Latent print comparison"],
    ["Was a second person searched for after the Alvarez statement?", "Why is the $300 cash and the pearl necklace not accounted for?"]);

  const cx = (a, b, category, description, disposition = "open", extra = {}) =>
    store.insert("contradictions", { caseId: c.id, a, b, category, description, disposition, rationale: extra.rationale ?? "", reviewer: extra.reviewer ?? null, reviewedAt: extra.reviewedAt ?? null, method: "demo" }, { persist: false });

  cx(P.arrive, P.bwcOnScene, "non_comparable_time", "Report states arrival at 2114 hours; BWC-003 device clock places the on-scene radio call at about 21:20:53. Device clock accuracy is unknown.");
  cx(P.parkTime, P.dispatch, "direct_conflict", "Park places the man leaving at about 9:30 p.m. and says she called 911 right after, but dispatch occurred at 2107 hours.");
  cx(P.parkTime, P.vicCall, "direct_conflict", "Park estimates about 9:30 p.m.; the homeowner says Park called her at 9:12 p.m. about someone in the backyard.");
  cx(P.parkSaw, P.detain, "direct_conflict", "Park describes a grey hoodie; Hale was detained wearing a dark blue jacket.", "material", { rationale: "Clothing description is central to identity. Needs follow-up interview with Park and Tran BWC if it exists.", reviewer: "J. Whitfield", reviewedAt: "2026-03-20T14:10:00Z" });
  cx(P.parkDark, P.showup, "changed_recollection", "Park said she did not see the face clearly, then at the showup said \"That looks like him, I think.\"");
  cx(P.vicMissing, P.prop2, "omission", "Homeowner lists two gold rings, a pearl necklace and $300 cash; the log records one gold ring and no currency.");

  const dq = (passageId, concern, note, status = "pending_review", extra = {}) =>
    store.insert("disclosures", { caseId: c.id, passageId, concern, note, status, flaggedBy: extra.flaggedBy ?? "S. Liu", flaggedAt: extra.flaggedAt ?? "2026-03-19T11:00:00Z", decidedBy: extra.decidedBy ?? null, decidedAt: extra.decidedAt ?? null, rationale: extra.rationale ?? "", productionId: extra.productionId ?? null }, { persist: false });

  dq(P.alvSecond, "potentially_exculpatory", "Second man in a light-colored hoodie seen running from the area. May bear on identity.");
  dq(P.alvDumpster, "potentially_exculpatory", "Man in dark blue jacket at dumpster with backpack around 9:05 - consistent with Hale's 'found the bag' account.");
  dq(P.bwcFace, "potential_impeachment", "Identifying witness says she did not see the face. Bears on reliability of showup identification.");
  // Review table: one row per account, filled as Claude would, two rows reviewed.
  const bwcGate = pid("SRC-hale-bwc", "He went out the side gate");
  const rows = {
    "SRC-hale-ir": {
      times: ["Dispatched 2107 hours; arrived 2114 hours; Hale detained approximately 2131 hours; showup 2148 hours; homeowner arrived 2215 hours.", [P.dispatch, P.arrive, P.detain, P.showup, P.homeowner]],
      description: ["Per Park: man in a grey hooded sweatshirt carrying a black backpack. Hale was detained wearing a dark blue jacket, carrying a black backpack.", [P.parkToOfficer, P.detain]],
      identification: ["At the 2148 showup Park said, \"That looks like him, I think. The hoodie was grey though.\"", [P.showup]],
      vantage: null,
      property: ["Silver Dell laptop and wooden jewelry box found in the backpack; homeowner identified the laptop by a sticker on the lid.", [P.search, P.homeowner]],
    },
    "SRC-hale-park": {
      times: ["Heard a crack \"at about 9:30 p.m.\"; called 911 \"right after he left.\"", [P.parkTime, P.parkCall]],
      description: ["Man in a grey hoodie with the hood up, carrying a black backpack, walking fast toward Birch Street.", [P.parkSaw]],
      identification: ["\"I did not see his face clearly.\"", [P.parkDark]],
      vantage: ["From her kitchen window next door. Dark; the streetlight by the gate \"has been out for weeks.\"", [P.parkTime, P.parkDark]],
      property: ["Black backpack, carried by the man.", [P.parkSaw]],
    },
    "SRC-hale-alv": {
      times: ["Walking his dog on Birch Street \"at around 9:05 p.m.\"; saw a second man \"a few minutes later.\"", [P.alvTime, P.alvSecond]],
      description: ["Two men: one in a dark blue jacket holding a black backpack at the laundromat dumpster; a second, taller man in a light-colored hoodie running north.", [P.alvDumpster, P.alvSecond]],
      identification: null,
      vantage: ["On Birch Street near the dumpster behind the laundromat, walking his dog.", [P.alvTime, P.alvDumpster]],
      property: ["Black backpack, held and looked into by the man in the dark blue jacket.", [P.alvDumpster]],
    },
    "SRC-hale-bwc": {
      times: ["Device clock 21:20:41 at recording start; \"I'm on scene\" at 00:00:12 (about 21:20:53 by device clock).", [P.bwcHeader, P.bwcOnScene]],
      description: ["Park: \"Grey hoodie, hood up.\" At the showup: \"The hoodie was grey though. His jacket is blue.\"", [bwcGate, P.bwcShowup]],
      identification: ["Asked if she saw his face: \"No, not really.\" At the showup: \"That looks like him, I think.\"", [P.bwcFace, P.bwcShowup]],
      vantage: ["Park: \"It was too dark back there.\"", [P.bwcFace]],
      property: null,
    },
    "SRC-hale-vic": {
      times: ["Left home \"at about 7:00 p.m.\"; Park called her \"at 9:12 p.m.\"", [P.vicLeft, P.vicCall]],
      description: null,
      identification: ["Identifies the laptop (not a person) by its blue \"Riverbend Runners\" sticker.", [P.vicSticker]],
      vantage: ["Not present; she was at her sister's.", [P.vicLeft]],
      property: ["Missing: Dell laptop, jewelry box with two gold rings and a pearl necklace, and $300 cash.", [P.vicMissing, P.vicSticker]],
    },
    "SRC-hale-prop": {
      times: ["Collected 2140 hours; booked 2350 hours; transferred to R. Moss March 15, 2026 at 0810 hours.", [P.prop1, P.custody]],
      description: null,
      identification: null,
      vantage: null,
      property: ["Laptop, jewelry box containing one gold ring, and black backpack. \"No currency was recovered or booked.\"", [P.prop1, P.prop2, P.nocash]],
    },
  };
  const tpl = TEMPLATES.witness_accounts;
  const cells = {};
  for (const [row, cols] of Object.entries(rows)) {
    const src = store.get("sources", row);
    const done = row === "SRC-hale-ir" || row === "SRC-hale-park";
    for (const col of tpl.columns) {
      const v = cols[col.id];
      cells[cellKey(row, col.id)] = {
        value: v ? v[0] : "", passageIds: v ? v[1] : [], status: v ? "filled" : "not_stated", method: "demo", model: null,
        review: done ? "accepted" : "unreviewed", history: done ? reviewed("S. Liu", "DA Investigator", "2026-03-20T16:00:00Z") : [],
        sourceSha: src.sha256, question: col.question, at: "2026-03-20T15:30:00Z",
      };
    }
  }
  store.insert("tables", { caseId: c.id, title: tpl.title, columns: tpl.columns, rows: Object.keys(rows), cells, createdBy: "S. Liu", createdAt: "2026-03-20T15:30:00Z" }, { persist: false });

  dq(P.prints, "other_review", "No prints collected at time of report.", "disclose",{ decidedBy: "J. Whitfield", decidedAt: "2026-03-21T10:00:00Z", rationale: "Produce with the report; absence of forensic testing is discoverable.", productionId: "PROD-001" });

  applyDemoProvenance(c, {
    assertions: [
      foundBy("T. Brooks", "2026-03-17T09:40:00Z"), foundBy("T. Brooks", "2026-03-17T09:40:00Z"), foundBy("T. Brooks", "2026-03-17T09:40:00Z"),
      foundBy("T. Brooks", "2026-03-17T09:52:00Z"), suggested("A. Mendoza", "2026-03-18T15:50:00Z"), madeBy("S. Liu", "2026-03-17T14:20:00Z"),
      foundBy("T. Brooks", "2026-03-17T09:40:00Z"), madeBy("S. Liu", "2026-03-17T14:24:00Z"), madeBy("S. Liu", "2026-03-19T10:15:00Z"),
      suggested("S. Liu", "2026-03-19T10:40:00Z"), foundBy("T. Brooks", "2026-03-17T10:05:00Z"), madeBy("T. Brooks", "2026-03-17T10:30:00Z"),
      foundBy("A. Mendoza", "2026-03-18T16:00:00Z"),
    ],
    events: [
      foundBy("T. Brooks", "2026-03-17T10:05:00Z"), madeBy("S. Liu", "2026-03-19T10:20:00Z"), foundBy("T. Brooks", "2026-03-17T10:05:00Z"),
      foundBy("T. Brooks", "2026-03-17T09:40:00Z"), foundBy("T. Brooks", "2026-03-17T09:52:00Z"), suggested("A. Mendoza", "2026-03-18T15:55:00Z"),
      suggested("S. Liu", "2026-03-19T10:42:00Z"), foundBy("T. Brooks", "2026-03-17T09:40:00Z"), foundBy("T. Brooks", "2026-03-17T09:40:00Z"),
      foundBy("T. Brooks", "2026-03-17T09:40:00Z"), foundBy("T. Brooks", "2026-03-17T09:40:00Z"), madeBy("S. Liu", "2026-03-19T11:30:00Z"),
    ],
    eventReviewer: "A. Mendoza",
    contradictions: [
      foundBy("A. Mendoza", "2026-03-18T15:30:00Z"), foundBy("A. Mendoza", "2026-03-18T15:30:00Z"), foundBy("A. Mendoza", "2026-03-18T15:30:00Z"),
      madeBy("S. Liu", "2026-03-19T10:50:00Z"), foundBy("A. Mendoza", "2026-03-18T15:30:00Z"), madeBy("T. Brooks", "2026-03-19T09:45:00Z"),
    ],
    disclosures: [
      suggested("S. Liu", "2026-03-19T11:00:00Z"), madeBy("S. Liu", "2026-03-19T11:05:00Z"), madeBy("A. Mendoza", "2026-03-19T11:20:00Z"),
      madeBy("S. Liu", "2026-03-19T11:10:00Z"),
    ],
    tableFill: { name: "S. Liu", at: "2026-03-20T15:30:00Z" },
    runs: [["source.analyzed", "T. Brooks", "2026-03-17T09:40:00Z"], ["contradictions.scanned", "A. Mendoza", "2026-03-18T15:30:00Z"]],
  });
  demoCaseCreated(c);
  store.save();
}

async function seedRamirez() {
  const c = store.insert("cases", {
    id: "CASE-ramirez",
    mode: "professional",
    title: "Ramirez v. Northfield Logistics, Inc.",
    caseNumber: "2:26-cv-01873 (fictional)",
    jurisdiction: "U.S. District Court (fictional) - Title VII",
    lawState: "US",
    matterType: "Employment - retaliation",
    status: "Fact discovery",
    createdAt: "2026-05-02T15:00:00Z",
    client: "Elena Ramirez",
    team: [
      { name: "R. Okonkwo", role: "Partner" },
      { name: "M. Chen", role: "Associate" },
      { name: "D. Patel", role: "Paralegal" },
    ],
    deadlines: [
      { label: "Fact discovery cutoff", date: "2026-12-18" },
      { label: "Opposition to summary judgment (est.)", date: "2027-02-05" },
    ],
    expected: [
      { label: "Complete personnel file (Rule 34 request no. 3)", status: "missing", note: "Defendant produced review only." },
      { label: "Messaging (Teams/Slack) Feb-Mar 2026 for Whitcomb", status: "missing", note: "Meet-and-confer scheduled." },
      { label: "HR investigation notes / calendar entry for March 30 interview", status: "missing", note: "" },
      { label: "Whitcomb deposition (full certified transcript)", status: "received", note: "Excerpt loaded." },
    ],
  });
  await ingestAll(c.id, RAM_DOCS);

  const P = {
    complaint: pid("SRC-ram-complaint", "I am filing a formal complaint"),
    complaintHdr: pid("SRC-ram-complaint", "Date: March 3, 2026"),
    fwd: pid("SRC-ram-forward", "forwarding Elena's complaint"),
    fwdHdr: pid("SRC-ram-forward", "Date: March 4, 2026"),
    rating: pid("SRC-ram-review", "Exceeds Expectations"),
    reviewCmt: pid("SRC-ram-review", "No performance concerns"),
    term: pid("SRC-ram-term", "terminated effective immediately"),
    termDate: pid("SRC-ram-term", "March 28, 2026"),
    dwLearn: pid("SRC-ram-depo-dw", "Sometime in April"),
    dwVerbal: pid("SRC-ram-depo-dw", "nothing written"),
    dwDecide: pid("SRC-ram-depo-dw", "I did. HR signed off"),
    pnSent: pid("SRC-ram-depo-pn", "I sent him a copy the next morning"),
    pnInterview: pid("SRC-ram-depo-pn", "on the calendar for March 30"),
  };

  const asr = (text, attributedTo, support, status = "unreviewed", extra = {}) =>
    store.insert("assertions", { caseId: c.id, text, attributedTo, kind: "fact", method: "demo", model: null, confidence: 0.9, support, conflicts: [], status, history: [], createdAt: "2026-10-12T10:00:00Z", ...extra }, { persist: false });

  asr("Ramirez submitted a written HR complaint about national-origin comments by Whitcomb on March 3, 2026.", "E. Ramirez email", [P.complaint, P.complaintHdr], "accepted", { history: reviewed("M. Chen", "Associate", "2026-10-12T15:00:00Z") });
  asr("HR forwarded the complaint to Whitcomb on March 4, 2026 at 8:15 AM.", "P. Natarajan email", [P.fwd, P.fwdHdr], "accepted", { history: reviewed("M. Chen", "Associate", "2026-10-12T15:02:00Z") });
  asr("Whitcomb testified he first learned of the complaint in April, after the termination.", "D. Whitcomb deposition 42", [P.dwLearn], "flagged", { conflicts: [P.fwd, P.pnSent], history: [{ at: "2026-10-12T15:05:00Z", by: "M. Chen", role: "Associate", action: "flagged", note: "Contradicted by NLI-000412 and Natarajan 18." }] });
  asr("Natarajan testified she sent Whitcomb a copy of the complaint the next morning.", "P. Natarajan deposition 18", [P.pnSent], "accepted", { history: reviewed("M. Chen", "Associate", "2026-10-12T15:06:00Z") });
  asr("Whitcomb rated Ramirez 'Exceeds Expectations' with 'No performance concerns' on December 12, 2025.", "Performance review", [P.rating, P.reviewCmt], "accepted", { history: reviewed("D. Patel", "Paralegal", "2026-10-13T09:00:00Z") });
  asr("Whitcomb testified there was no written documentation of performance problems before March 2026.", "D. Whitcomb deposition 42", [P.dwVerbal], "unreviewed");
  asr("Ramirez was terminated on March 28, 2026 for 'repeated failure to meet performance standards'.", "Termination letter", [P.term, P.termDate], "unreviewed");
  asr("An HR investigation interview was scheduled for March 30, 2026, two days after the termination.", "P. Natarajan deposition 18", [P.pnInterview], "unreviewed");

  const ev = (title, date, supports, state, extra = {}) =>
    store.insert("events", { caseId: c.id, title, date, time: extra.time ?? "", supports, state, location: "", actors: extra.actors ?? [], note: extra.note ?? "", method: "demo" }, { persist: false });

  ev("Performance review: Exceeds Expectations", "2025-12-12", [{ passageId: P.rating, claimedTime: "December 12, 2025" }], "confirmed", { actors: ["Dale Whitcomb", "Elena Ramirez"] });
  ev("Alleged national-origin comments at shift meeting", "2026-02-26", [{ passageId: P.complaint, claimedTime: "February 26 shift meeting" }], "unreviewed", { actors: ["Dale Whitcomb"] });
  ev("Ramirez files HR complaint", "2026-03-03", [{ passageId: P.complaintHdr, claimedTime: "March 3, 2026 9:42 AM" }], "confirmed", { time: "09:42", actors: ["Elena Ramirez"] });
  ev("HR forwards complaint to Whitcomb", "2026-03-04", [{ passageId: P.fwdHdr, claimedTime: "March 4, 2026 8:15 AM" }, { passageId: P.pnSent, claimedTime: "the next morning" }, { passageId: P.dwLearn, claimedTime: "Whitcomb: learned 'sometime in April'" }], "disputed", { time: "08:15", actors: ["Priya Natarajan", "Dale Whitcomb"], note: "Documentary and HR testimony vs Whitcomb's testimony on when he knew." });
  ev("Termination", "2026-03-28", [{ passageId: P.termDate, claimedTime: "March 28, 2026" }], "confirmed", { actors: ["Dale Whitcomb"] });
  ev("Scheduled HR investigation interview (did not occur)", "2026-03-30", [{ passageId: P.pnInterview, claimedTime: "March 30" }], "unreviewed", { actors: ["Priya Natarajan"] });

  const iss = (label, description, links, missing, questions) =>
    store.insert("issues", { caseId: c.id, label, kind: "issue", description, authority: "Title VII retaliation framework - confirm controlling circuit authority in a research tool before citing.", links, missing, questions }, { persist: false });

  iss("Protected activity", "Plaintiff opposed or complained of conduct she reasonably believed was unlawful discrimination.", [{ passageId: P.complaint, relation: "supporting" }], [], ["Did Ramirez complain about the earlier two incidents, and in what form?"]);
  iss("Materially adverse action", "Employer took an action that might dissuade a reasonable worker from complaining.", [{ passageId: P.term, relation: "supporting" }], [], []);
  iss("Causal connection - knowledge and timing", "Decision-maker knew of the protected activity, and the timing or other evidence links it to the adverse action.", [{ passageId: P.fwd, relation: "supporting" }, { passageId: P.pnSent, relation: "supporting" }, { passageId: P.termDate, relation: "supporting" }, { passageId: P.dwLearn, relation: "contrary" }], ["Whitcomb messaging Feb-Mar 2026", "Read receipt / mailbox logs for March 4 email"], ["Did Whitcomb open the March 4 email?"]);
  iss("Stated reason and pretext", "Employer's stated legitimate reason, and evidence that it is not the real reason.", [{ passageId: P.term, relation: "contrary" }, { passageId: P.rating, relation: "supporting" }, { passageId: P.reviewCmt, relation: "supporting" }, { passageId: P.dwVerbal, relation: "supporting" }], ["Complete personnel file", "Throughput metrics Jan-Mar 2026"], ["What specific standards does the letter refer to?"]);

  const cx = (a, b, category, description, disposition = "open", extra = {}) =>
    store.insert("contradictions", { caseId: c.id, a, b, category, description, disposition, rationale: extra.rationale ?? "", reviewer: extra.reviewer ?? null, reviewedAt: extra.reviewedAt ?? null, method: "demo" }, { persist: false });

  cx(P.dwLearn, P.fwd, "direct_conflict", "Whitcomb testified he learned of the complaint in April; HR emailed it to him on March 4.", "material", { rationale: "Key impeachment for causation. Use at summary judgment opposition.", reviewer: "R. Okonkwo", reviewedAt: "2026-10-14T17:00:00Z" });
  cx(P.dwLearn, P.pnSent, "direct_conflict", "Whitcomb's testimony on knowledge conflicts with Natarajan's testimony that she sent him a copy the next morning.");
  cx(P.term, P.reviewCmt, "direct_conflict", "Termination cites repeated failure to meet standards; the review three months earlier states no performance concerns.");

  const rt = TEMPLATES.termination_accounts;
  store.insert("tables", { caseId: c.id, title: rt.title, columns: rt.columns, rows: "all", cells: {}, createdBy: "R. Okonkwo", createdAt: "2026-10-14T17:30:00Z" }, { persist: false });

  applyDemoProvenance(c, {
    assertions: [
      foundBy("D. Patel", "2026-10-12T10:00:00Z"), foundBy("D. Patel", "2026-10-12T10:00:00Z"), madeBy("M. Chen", "2026-10-12T14:40:00Z"),
      foundBy("D. Patel", "2026-10-12T10:08:00Z"), foundBy("D. Patel", "2026-10-12T10:12:00Z"), suggested("M. Chen", "2026-10-12T14:55:00Z"),
      foundBy("D. Patel", "2026-10-12T10:15:00Z"), madeBy("M. Chen", "2026-10-12T15:10:00Z"),
    ],
    events: [
      foundBy("D. Patel", "2026-10-12T10:12:00Z"), foundBy("D. Patel", "2026-10-12T10:00:00Z"), foundBy("D. Patel", "2026-10-12T10:00:00Z"),
      madeBy("M. Chen", "2026-10-12T14:45:00Z"), foundBy("D. Patel", "2026-10-12T10:15:00Z"), suggested("M. Chen", "2026-10-12T15:12:00Z"),
    ],
    eventReviewer: "M. Chen",
    contradictions: [
      madeBy("M. Chen", "2026-10-12T15:05:00Z"), foundBy("R. Okonkwo", "2026-10-14T16:30:00Z"), foundBy("R. Okonkwo", "2026-10-14T16:30:00Z"),
    ],
    runs: [["source.analyzed", "D. Patel", "2026-10-12T10:00:00Z"], ["contradictions.scanned", "R. Okonkwo", "2026-10-14T16:30:00Z"]],
  });
  demoCaseCreated(c);
  store.save();
}

export async function seed() {
  store.reset();
  await seedHale();
  await seedRamirez();
  store.sealDemoLog();
  ensureTenancy();
}

// Test harness accounts (NYAYA_BOOTSTRAP_USERS, a JSON list of
// { username, name, role, admin, password }), added to the demo prosecution
// office. Only honoured while no real office exists, so it can never add an
// account to a live deployment.
export function bootstrapUsers() {
  const raw = process.env.NYAYA_BOOTSTRAP_USERS;
  if (!raw) return 0;
  if (store.all("offices").some((o) => !o.demo)) { console.warn("NYAYA_BOOTSTRAP_USERS ignored: a real office exists."); return 0; }
  const office = store.get("offices", "OFF-demo-da");
  if (!office) return 0;
  let n = 0;
  for (const u of JSON.parse(raw)) {
    if (!u?.username || !u.password || store.all("users").some((x) => x.username === u.username)) continue;
    store.insert("users", { id: `USR-${u.username}`, officeId: office.id, username: u.username, name: u.name ?? u.username, role: u.role ?? "Paralegal", admin: !!u.admin, active: true, licenses: Array.isArray(u.licenses) ? u.licenses : [], passwordHash: hashPassword(u.password), mustChangePassword: false, createdAt: new Date().toISOString(), createdBy: "Test harness" }, { persist: false });
    n += 1;
  }
  if (n) store.save();
  return n;
}

// ---------------------------------------------------------------------------
// Demo offices and accounts. These are local test accounts for the fictional
// demo cases only; the shared password is documented in the README. Real
// offices are set up by an administrator with their own accounts.

export const DEMO_PASSWORD = "nyaya-demo-2026";

const DEMO_OFFICES = [
  {
    id: "OFF-demo-da", name: "Riverbend County District Attorney (demo)", mode: "prosecution", legacyAudit: true,
    users: [
      ["jwhitfield", "J. Whitfield", "Supervising DDA", true, "edit", ["CA"]],
      ["amendoza", "A. Mendoza", "Deputy District Attorney", false, "edit", ["CA"]],
      ["sliu", "S. Liu", "DA Investigator"],
      ["tbrooks", "T. Brooks", "Paralegal"],
      ["kdavis", "K. Davis", "Deputy District Attorney", false, "none", ["CA"]],
    ],
  },
  {
    id: "OFF-demo-firm", name: "Okonkwo & Chen LLP (demo)", mode: "professional",
    users: [
      ["rokonkwo", "R. Okonkwo", "Partner", true, "edit", ["CA", "NY"]],
      ["mchen", "M. Chen", "Associate", false, "edit", ["CA"]],
      ["dpatel", "D. Patel", "Paralegal", false, "view"],
    ],
  },
];

// Creates the demo offices and accounts when there are none, and gives every
// case, template and precedent without an office to the demo office for its
// kind of work. Returns true when anything was added.
export function ensureTenancy() {
  if (store.all("offices").length) return false;
  const hash = hashPassword(DEMO_PASSWORD);
  const at = new Date().toISOString();
  for (const o of DEMO_OFFICES) {
    store.insert("offices", { id: o.id, name: o.name, demo: true, legacyAudit: !!o.legacyAudit, createdAt: at, settings: { requireDraftApproval: true, retention: { closedCaseYears: 7 }, homeState: "CA", possibleCharges: true } }, { persist: false });
    const members = [];
    for (const [username, name, role, admin = false, access = "edit", licenses = []] of o.users) {
      const u = store.insert("users", { id: `USR-${username}`, officeId: o.id, username, name, role, admin, active: true, licenses, passwordHash: hash, mustChangePassword: false, createdAt: at, createdBy: "Demo seed" }, { persist: false });
      if (access !== "none") members.push({ userId: u.id, access });
    }
    for (const c of store.all("cases").filter((x) => !x.officeId && x.mode === o.mode)) {
      Object.assign(c, { officeId: o.id, members: members.map((m) => ({ ...m })) });
    }
    for (const col of ["office_templates", "precedents"]) {
      for (const x of store.all(col).filter((r) => !r.officeId && (!r.mode || r.mode === o.mode || o.mode === "prosecution"))) x.officeId = o.id;
    }
  }
  store.save();
  return true;
}
