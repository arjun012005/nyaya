// Ideas taken from Vivek's nyayagrid repo, through the real server:
// - the suppression checklist (decisions kept, new material flagged);
// - linking each element to its statute text (law-to-evidence);
// - remembering what people already turned down (rescans, re-analysis and
//   Ask Nyaya do not bring it back).
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer, client, newCase, auditActions, ATTORNEY, OUTSIDER } from "../helpers/server.js";

let srv;
let api;
let outsider;
before(async () => {
  srv = await startServer();
  api = client(srv.url, ATTORNEY);
  outsider = client(srv.url, OUTSIDER);
});
after(async () => srv?.stop());

const DUI = `ARREST REPORT (fictional)

At 2210 hours I activated my emergency lights and stopped the vehicle for weaving across the lane line.

The driver, Dana Quill, had slurred speech and an odor of an alcoholic beverage. Quill stated, "I had two beers."

A preliminary alcohol screening (PAS) test showed 0.10. I arrested Quill at 2231 hours.`;

// --- Suppression checklist ----------------------------------------------------------

test("suppression checklist: raised areas, validated decisions that are kept and audited", async () => {
  const c = await newCase(api, "People v. Dana Quill (fictional)");
  await api.upload(c.id, [{ name: "Arrest report.txt", text: DUI }]);
  const r = await api.get(`/api/cases/${c.id}/suppression`);
  assert.equal(r.available, true);
  const raised = r.items.filter((x) => x.raised).map((x) => x.id);
  for (const id of ["SUP-STOP", "SUP-ARREST", "SUP-MIRANDA", "SUP-CHEMICAL"]) assert.ok(raised.includes(id), id);
  assert.ok(!raised.includes("SUP-ID") && !raised.includes("SUP-HOME"));
  assert.ok(r.decisions.not_applicable);

  const url = `/api/cases/${c.id}/suppression`;
  assert.equal((await api.call("PATCH", `${url}/SUP-NOPE`, { status: "checked" })).status, 400);
  assert.equal((await api.call("PATCH", `${url}/SUP-STOP`, { status: "suppressed" })).status, 400, "Nyaya records review decisions, never a ruling");
  assert.equal((await api.call("PATCH", `${url}/SUP-STOP`, { status: "not_applicable" })).status, 400, "turning an item down needs a note");
  assert.equal((await outsider.call("PATCH", `${url}/SUP-STOP`, { status: "checked" })).status, 404);
  const after1 = await api.patch(`${url}/SUP-STOP`, { status: "checked", note: "Weaving is on the body-worn camera." });
  const stop = after1.items.find((x) => x.id === "SUP-STOP");
  assert.equal(stop.decision.status, "checked");
  assert.equal(stop.decision.by, ATTORNEY.name);
  assert.equal(stop.newSinceDecision, 0);
  assert.ok((await auditActions(api, c.id)).includes("suppression.reviewed"));

  // A new document raising the same area after the decision is pointed out.
  await api.upload(c.id, [{ name: "Supplemental.txt", text: "SUPPLEMENTAL (fictional)\n\nA second deputy also stopped the vehicle and noted the plate." }]);
  const again = (await api.get(url)).items.find((x) => x.id === "SUP-STOP");
  assert.equal(again.decision.status, "checked", "the decision survives a re-run");
  assert.equal(again.newSinceDecision, 1);

  // Back to open removes the decision.
  const reopened = (await api.patch(`${url}/SUP-STOP`, { status: "open" })).items.find((x) => x.id === "SUP-STOP");
  assert.equal(reopened.decision, null);
});

// --- Law to evidence -------------------------------------------------------------------

test("elements carry their statute text: set when a charge is added, linkable by citation, only from the library", async () => {
  const c = await newCase(api, "People v. Law Link (fictional)");
  await api.upload(c.id, [{ name: "report.txt", text: "INCIDENT REPORT (fictional)\n\nOffense: Residential burglary (PC 459).\n\nThe homeowner reported that someone broke in through the rear window and took a laptop." }]);
  const found = await api.get(`/api/cases/${c.id}/law-search?q=${encodeURIComponent("Penal Code 459")}`);
  assert.equal(found[0].id, "LAW-CA-PEN-459.p1");
  assert.deepEqual(await api.get(`/api/cases/${c.id}/law-search?q=`), []);

  const i = await api.post(`/api/cases/${c.id}/issues`, { label: "Entry", description: "Entered a house." });
  assert.equal((await api.call("PATCH", `/api/issues/${i.id}`, { addLaw: "LAW-CA-PEN-99999.p1" })).status, 400, "only law in Nyaya's library");
  await api.patch(`/api/issues/${i.id}`, { addLaw: "LAW-CA-PEN-459.p1" });
  await api.patch(`/api/issues/${i.id}`, { addLaw: "LAW-CA-PEN-459.p1" });
  let issue = (await api.get(`/api/cases/${c.id}`)).issues.find((x) => x.id === i.id);
  assert.deepEqual(issue.lawIds, ["LAW-CA-PEN-459.p1"], "linked once");
  await api.patch(`/api/issues/${i.id}`, { removeLaw: "LAW-CA-PEN-459.p1" });
  issue = (await api.get(`/api/cases/${c.id}`)).issues.find((x) => x.id === i.id);
  assert.deepEqual(issue.lawIds, []);

  const a = await api.post(`/api/cases/${c.id}/possible-charges`);
  await api.post(`/api/charge-analyses/${a.id}/adopt`, { offenseId: "CA-BURGLARY" });
  const elements = (await api.get(`/api/cases/${c.id}`)).issues.filter((x) => x.origin?.offenseId === "CA-BURGLARY");
  assert.ok(elements.length >= 2);
  for (const el of elements) assert.ok(el.lawIds.length && el.lawIds.every((id) => id.startsWith("LAW-CA-PEN-")), `${el.label} links its statute`);

  // The case report prints the law under each element.
  const report = await api.call("GET", `/api/cases/${c.id}/export/report`);
  assert.equal(report.status, 200);
  assert.match(report.raw, /Law: Cal\. Pen\. Code § 459/);
});

// --- Remembering what was turned down -----------------------------------------------------

const ROE = `WRITTEN STATEMENT OF JANE ROE (fictional)

At 10:45 p.m. I saw a man in a red jacket leave the store.

He got into a white van and drove east on Main Street.`;

test("re-analysing a source adds no duplicate events, and a rejected event stays rejected", async () => {
  const c = await newCase(api);
  const [s] = await api.upload(c.id, [{ name: "Roe statement.txt", text: ROE }]);
  const first = await api.post(`/api/sources/${s.id}/analyze`);
  assert.ok(first.events >= 1);
  const again = await api.post(`/api/sources/${s.id}/analyze`);
  assert.equal(again.events, 0, "no duplicate events");
  const [e] = (await api.get(`/api/cases/${c.id}`)).events;
  await api.patch(`/api/events/${e.id}`, { state: "rejected" });
  const third = await api.post(`/api/sources/${s.id}/analyze`);
  assert.equal(third.events, 0);
  assert.ok(third.skippedRejected >= 1, "the response says a rejected item was left out");
});

test("a contradiction someone reviewed does not come back when a document is replaced", async () => {
  const c = await newCase(api);
  const [a, b] = await api.upload(c.id, [
    { name: "Roe statement.txt", text: ROE },
    { name: "Officer note.txt", text: "Officer note (fictional).\n\nCaller reported the man leaving at 2310 hours." },
  ]);
  const e = await api.post(`/api/cases/${c.id}/events`, { title: "Man leaves store", passageId: `${a.id}.p002`, claimedTime: "10:45 p.m." });
  await api.patch(`/api/events/${e.id}`, { addSupport: { passageId: `${b.id}.p002`, claimedTime: "2310 hours" } });
  assert.equal((await api.post(`/api/cases/${c.id}/contradictions/scan`)).added, 1);
  const [x] = (await api.get(`/api/cases/${c.id}`)).contradictions;
  await api.patch(`/api/contradictions/${x.id}`, { disposition: "not_a_conflict", rationale: "Roe's watch was set 25 minutes slow." });

  // Replace Roe's statement: same sentence, new passage ids.
  const f = new FormData();
  f.append("reason", "Signed copy");
  f.append("file", new Blob([`${ROE}\n\nSigned, Jane Roe.`], { type: "text/plain" }), "Roe statement v2.txt");
  const rep = await api.post(`/api/sources/${a.id}/replace`, f);
  const newPassage = `${rep.source.id}.p002`;
  await api.patch(`/api/events/${e.id}`, { addSupport: { passageId: newPassage, claimedTime: "10:45 p.m." } });
  const scan = await api.post(`/api/cases/${c.id}/contradictions/scan`);
  assert.equal(scan.added, 0, "the same two statements are not flagged again");
  assert.equal(scan.alreadyReviewed, 1);
});

test("Ask Nyaya does not suggest a card someone already dismissed", async () => {
  const c = await newCase(api);
  await api.upload(c.id, [{ name: "Roe statement.txt", text: ROE }]);
  const t = await api.post(`/api/cases/${c.id}/threads`, {});
  const say = (text) => api.post(`/api/threads/${t.id}/messages`, { text });
  const r1 = await say("Add a note: Check the white van's plates");
  const [p] = r1.assistant.proposals.filter((x) => x.type === "add_board_note");
  assert.ok(p);
  await api.post(`/api/messages/${r1.assistant.id}/proposals/${p.id}`, { action: "dismiss", note: "Already done." });
  const r2 = await say("Add a note: Check the white van's plates");
  assert.equal(r2.assistant.proposals.filter((x) => x.type === "add_board_note").length, 0);
  assert.equal(r2.assistant.alreadyDecidedProposals, 1);
  const r3 = await say("Add a note: Ask Roe about the van's colour");
  assert.equal(r3.assistant.proposals.filter((x) => x.type === "add_board_note").length, 1, "a different note is still suggested");
});
