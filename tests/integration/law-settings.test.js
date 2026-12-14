// Office home state, per-case law, bar licences, law in Ask Nyaya, and
// Possible charges (attorney-only, audited, office toggle, adopt).
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer, client, newCase, auditActions, ATTORNEY, PARALEGAL, OUTSIDER } from "../helpers/server.js";

let srv;
let dda;
let para;
let outsider;
before(async () => {
  srv = await startServer();
  dda = client(srv.url, ATTORNEY);
  para = client(srv.url, PARALEGAL);
  outsider = client(srv.url, OUTSIDER);
});
after(async () => srv?.stop());

const BURGLARY = `INCIDENT REPORT (fictional)

Offense: Residential burglary (PC 459).

The homeowner reported that someone broke in through the rear window and took a laptop.

A neighbour saw a man climb out of the window at about 2100 hours carrying a backpack.`;

// Office-level audit entries (settings, licences), as an administrator sees them.
const globalAudit = async () => (await dda.get("/api/office/audit")).map((a) => a.action);

async function burglaryCase(extra = {}) {
  const c = await newCase(dda, "People v. Law Fixture (fictional)");
  if (Object.keys(extra).length) await dda.patch(`/api/cases/${c.id}`, extra);
  await dda.upload(c.id, [{ name: "report.txt", text: BURGLARY }]);
  return c;
}

test("office settings: California by default, federal always listed, admin-only changes", async () => {
  const o = await dda.get("/api/office");
  assert.equal(o.office.homeState, "CA");
  assert.equal(o.office.possibleCharges, true);
  const codes = o.jurisdictions.map((j) => j.code);
  assert.equal(codes.length, 52);
  assert.ok(codes.includes("US") && codes.includes("DC"));
  assert.equal(o.jurisdictions.find((j) => j.code === "TX").law, "live");
  assert.notEqual(o.jurisdictions.find((j) => j.code === "CA").law, "live");

  assert.equal((await outsider.call("PATCH", "/api/admin/office", { homeState: "NY" })).status, 403);
  assert.equal((await dda.call("PATCH", "/api/admin/office", { homeState: "ZZ" })).status, 400);
  assert.equal((await dda.call("PATCH", "/api/admin/office", { possibleCharges: "yes" })).status, 400);
  const next = await dda.patch("/api/admin/office", { homeState: "NY" });
  assert.equal(next.homeState, "NY");
  const c = await newCase(dda);
  assert.equal(c.lawState, "NY", "a new case starts with the office home state");
  await dda.patch("/api/admin/office", { homeState: "CA" });
  assert.ok((await globalAudit()).includes("office.settings_changed"));
});

test("case law state: validated, set at creation or later, and shown with the library source", async () => {
  assert.equal((await dda.call("POST", "/api/cases", { mode: "prosecution", title: "Bad state (fictional)", lawState: "XX" })).status, 400);
  const c = await dda.post("/api/cases", { mode: "prosecution", title: "Federal (fictional)", lawState: "US" });
  assert.equal(c.lawState, "US");
  assert.equal((await dda.call("PATCH", `/api/cases/${c.id}`, { lawState: "Narnia" })).status, 400);
  await dda.patch(`/api/cases/${c.id}`, { lawState: "CA" });
  const L = await dda.get(`/api/cases/${c.id}/law`);
  assert.equal(L.state, "CA");
  assert.equal(L.fromOffice, false);
  assert.equal(L.law.loaded, true);
  assert.ok(L.federal.loaded, "federal law is always loaded");
  assert.equal(L.checklists, true);
  const bundle = await dda.get(`/api/cases/${c.id}`);
  assert.equal(bundle.law.state, "CA");
  assert.equal(bundle.office.homeState, "CA");
});

test("warnings: no licensed lawyer on the team, a state Nyaya does not store, and documents from another state", async () => {
  const c = await newCase(dda);
  await dda.patch(`/api/cases/${c.id}`, { lawState: "NY", team: [{ name: ATTORNEY.name, role: ATTORNEY.role }] });
  await dda.patch("/api/me", { licenses: [] });
  let L = await dda.get(`/api/cases/${c.id}/law`);
  const types = () => L.warnings.map((w) => w.type);
  assert.ok(types().includes("no_licensed_lawyer"));
  assert.ok(types().includes("no_library"), "New York law is looked up live");
  assert.equal((await dda.call("PATCH", "/api/me", { licenses: ["NY", "US"] })).status, 400, "US is not a bar licence");
  assert.equal((await dda.call("PATCH", "/api/me", { licenses: ["zz9"] })).status, 400);
  const me = await dda.patch("/api/me", { licenses: ["ny", " CA ", "NY"] });
  assert.deepEqual(me.licenses.sort(), ["CA", "NY"], "licences are cleaned to unique state codes");
  L = await dda.get(`/api/cases/${c.id}/law`);
  assert.ok(!types().includes("no_licensed_lawyer"));
  assert.equal(L.team[0].licensedHere, true);
  await dda.patch(`/api/cases/${c.id}`, { lawState: "CA" });
  await dda.upload(c.id, [{ name: "tx.txt", text: "The suspect was previously charged under Texas Penal Code § 30.02 in Dallas." }]);
  L = await dda.get(`/api/cases/${c.id}/law`);
  assert.ok(types().includes("documents_other_state"));
  assert.equal(L.warnings.find((w) => w.type === "documents_other_state").state, "TX");
  assert.ok((await globalAudit()).includes("user.licenses"));
});

test("only an administrator can change someone else's licences", async () => {
  const users = await dda.get("/api/admin/users");
  const target = users.find((u) => u.username === OUTSIDER.username);
  assert.equal((await outsider.call("PATCH", `/api/admin/users/${target.id}`, { licenses: ["CA"] })).status, 403);
  const u = await dda.patch(`/api/admin/users/${target.id}`, { licenses: ["CA"] });
  assert.deepEqual(u.licenses, ["CA"]);
  assert.equal(u.lawyer, false);
});

test("Ask Nyaya: a legal question returns verified California law alongside the record", async () => {
  const c = await burglaryCase();
  const t = await dda.post(`/api/cases/${c.id}/threads`, {});
  const r = await dda.post(`/api/threads/${t.id}/messages`, { text: "What are the elements of burglary under the Penal Code?" });
  const a = r.assistant;
  assert.ok(a.law["LAW-CA-PEN-459.p1"], "the burglary statute is cited");
  assert.equal(a.law["LAW-CA-PEN-459.p1"].citation, "Cal. Pen. Code § 459");
  assert.ok(a.sentences.some((s) => s.kind === "law" && s.lawIds.includes("LAW-CA-PEN-459.p1")));
  assert.equal(a.lawState, "CA");
  const law = await dda.get("/api/law/LAW-CA-PEN-459.p1");
  assert.match(law.text, /burglary/i);
  assert.equal((await dda.call("GET", "/api/law/LAW-CA-NOPE.p1")).status, 404);
  // A plain fact question brings no law.
  const r2 = await dda.post(`/api/threads/${t.id}/messages`, { text: "What did the neighbour see?" });
  assert.deepEqual(r2.assistant.law, {});
});

test("Possible charges: attorneys only, audited, and nothing joins the case until adopted", async () => {
  const c = await burglaryCase();
  const denied = await para.call("POST", `/api/cases/${c.id}/possible-charges`);
  assert.equal(denied.status, 403, "a paralegal (even an administrator) cannot ask");
  const issuesBefore = (await dda.get(`/api/cases/${c.id}`)).issues.length;
  const a = await dda.post(`/api/cases/${c.id}/possible-charges`);
  assert.equal(a.mode, "offline");
  assert.equal(a.state, "CA");
  const burg = a.charges.find((x) => x.offenseId === "CA-BURGLARY");
  assert.ok(burg, "burglary is listed for a burglary report");
  assert.equal(burg.cite, "Penal Code § 459");
  assert.ok(burg.elements.every((e) => e.status === "unassessed"), "offline mode does not assess elements");
  assert.equal((await dda.get(`/api/cases/${c.id}`)).issues.length, issuesBefore, "asking adds nothing to the case");
  assert.ok((await auditActions(dda, c.id)).includes("charges.requested"));

  assert.equal((await para.call("POST", `/api/charge-analyses/${a.id}/adopt`, { offenseId: "CA-BURGLARY" })).status, 403);
  assert.equal((await dda.call("POST", `/api/charge-analyses/${a.id}/adopt`, { offenseId: "CA-NOPE" })).status, 400);
  const out = await dda.post(`/api/charge-analyses/${a.id}/adopt`, { offenseId: "CA-BURGLARY" });
  assert.equal(out.issueIds.length, burg.elements.length);
  const issues = (await dda.get(`/api/cases/${c.id}`)).issues.filter((i) => out.issueIds.includes(i.id));
  assert.ok(issues.every((i) => i.kind === "element" && /Penal Code § 459/.test(i.authority)));
  assert.equal((await dda.call("POST", `/api/charge-analyses/${a.id}/adopt`, { offenseId: "CA-BURGLARY" })).status, 400, "cannot add the same charge twice");
  assert.ok((await auditActions(dda, c.id)).includes("charges.adopted"));
  const list = await dda.get(`/api/cases/${c.id}/possible-charges`);
  assert.equal(list[0].adopted[0].offenseId, "CA-BURGLARY");
  assert.equal((await outsider.call("GET", `/api/cases/${c.id}/possible-charges`)).status, 404, "outside the case team");
  assert.equal((await outsider.call("POST", `/api/charge-analyses/${a.id}/adopt`, { offenseId: "CA-THEFT" })).status, 404);
});

test("Possible charges: off when the office turns it off, prosecution only, needs checklists", async () => {
  const c = await burglaryCase();
  await dda.patch("/api/admin/office", { possibleCharges: false });
  try {
    assert.equal((await dda.call("POST", `/api/cases/${c.id}/possible-charges`)).status, 403);
  } finally {
    await dda.patch("/api/admin/office", { possibleCharges: true });
  }
  const pro = await newCase(dda, "Roe v. Fixture (fictional)", "professional");
  assert.equal((await dda.call("POST", `/api/cases/${pro.id}/possible-charges`)).status, 400);
  await dda.patch(`/api/cases/${c.id}`, { lawState: "TX" });
  const tx = await dda.call("POST", `/api/cases/${c.id}/possible-charges`);
  assert.equal(tx.status, 400);
  assert.match(tx.data.error, /checklists/);
});
