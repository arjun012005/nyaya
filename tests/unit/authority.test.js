// Binding vs persuasive authority (server/authority.js): weight of a cited
// authority in the case's own courts, worked out from the citation alone.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// A throwaway data folder: the server modules never see data/.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nyaya-auth-"));
process.env.NYAYA_DATA_DIR = dir;
const { weighText, GOOD_LAW } = await import("../../server/authority.js");
const { annotateLawClaim } = await import("../../server/ai.js");
after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

const byRaw = (list) => Object.fromEntries(list.map((a) => [a.raw, a]));

test("California court: Supreme Courts and published Court of Appeal decisions bind; federal circuits and other states persuade", () => {
  const w = byRaw(weighText(
    "See People v. Smith (2010) 50 Cal.4th 1, Miranda v. Arizona, 384 U.S. 436 (1966), People v. Roe (2015) 240 Cal.App.4th 300, United States v. Jones, 565 F.3d 112 (9th Cir. 2009), State v. Lee, 22 P.3d 45 (Wash. 2001) and People v. Brown.",
    "CA",
  ));
  assert.equal(w["People v. Smith (2010) 50 Cal.4th 1"].weight, "binding");
  assert.equal(w["People v. Smith (2010) 50 Cal.4th 1"].court, "California Supreme Court");
  assert.equal(w["Miranda v. Arizona, 384 U.S. 436"].weight, "binding");
  assert.equal(w["People v. Roe (2015) 240 Cal.App.4th 300"].court, "California Court of Appeal");
  assert.equal(w["People v. Roe (2015) 240 Cal.App.4th 300"].weight, "binding");
  assert.equal(w["United States v. Jones, 565 F.3d 112"].weight, "persuasive");
  assert.equal(w["State v. Lee, 22 P.3d 45"].weight, "persuasive", "the (Wash. 2001) parenthetical names another state's court");
  assert.equal(w["People v. Brown"].weight, "unclear", "a case name without a reporter cannot be placed");
});

test("each citation is read with its own court, not the next citation's", () => {
  const [smith, jones] = weighText("People v. Smith (2010) 50 Cal.4th 1, United States v. Jones, 565 F.3d 112 (9th Cir. 2009)", "CA");
  assert.equal(smith.court, "California Supreme Court");
  assert.equal(jones.court, "Federal court of appeals");
});

test("unpublished opinions are flagged as possibly not citable in California", () => {
  const [doe] = weighText("People v. Doe, 2019 WL 123456 (Cal. Ct. App. 2019) (unpublished)", "CA");
  assert.equal(doe.weight, "not_citable");
  assert.match(doe.reason, /8\.1115/);
  const [tx] = weighText("State v. Doe, 2019 WL 123456 (unpublished)", "TX");
  assert.equal(tx.weight, "unclear", "other states' rules differ; Nyaya does not guess");
});

test("in another state, California decisions are persuasive and the U.S. Supreme Court still binds", () => {
  const w = byRaw(weighText("People v. Smith (2010) 50 Cal.4th 1 and Miranda v. Arizona, 384 U.S. 436 (1966)", "TX"));
  assert.equal(w["People v. Smith (2010) 50 Cal.4th 1"].weight, "persuasive");
  assert.equal(w["Miranda v. Arizona, 384 U.S. 436"].weight, "binding");
});

test("statutes and jury instructions: the forum's code binds, federal law depends, other states' codes do not govern", () => {
  const w = byRaw(weighText("Penal Code section 1538.5, 18 U.S.C. § 3501, Texas Penal Code § 30.02 and CALCRIM No. 3160", "CA"));
  assert.equal(w["Penal Code section 1538.5"].weight, "binding");
  assert.equal(w["18 U.S.C. § 3501"].weight, "depends");
  assert.equal(w["Texas Penal Code § 30.02"].weight, "persuasive");
  assert.equal(w["CALCRIM No. 3160"].weight, "guidance");
});

test("whether a case is still good law is never claimed: every case carries the citator warning", () => {
  for (const a of weighText("People v. Smith (2010) 50 Cal.4th 1 and Miranda v. Arizona, 384 U.S. 436 (1966)", "CA")) assert.equal(a.goodLaw, GOOD_LAW);
  const [statute] = weighText("Penal Code section 459", "CA");
  assert.equal(statute.goodLaw, null);
});

test("incoming documents: law claims carry each authority's weight in the case's courts", () => {
  const claim = annotateLawClaim({ kind: "law", text: "Under United States v. Jones, 565 F.3d 112 (9th Cir. 2009) and Penal Code section 1538.5 the evidence must be suppressed.", explanation: "" }, "CA");
  const jones = claim.lawCheck.authorities.find((a) => a.raw.startsWith("United States v. Jones"));
  assert.equal(jones.weight, "persuasive");
  assert.match(claim.explanation, /Weight in a California court: United States v\. Jones, 565 F\.3d 112: persuasive only \(Federal court of appeals\)/);
});
