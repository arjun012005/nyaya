// Creating real offices and removing the demo ones.
import crypto from "node:crypto";
import * as store from "./store.js";
import { hashPassword } from "./auth.js";

// Everything that belongs to a case.
export const CASE_CONTENT = ["sources", "passages", "assertions", "events", "issues", "contradictions", "disclosures", "qa", "tables", "documents", "revisions", "incoming", "chargeAnalyses"];

const USERNAME = /^[a-z0-9][a-z0-9._-]{1,39}$/;

// A temporary password, shown once; the person must change it at first sign-in.
export function temporaryPassword() {
  const words = crypto.randomBytes(12).toString("base64url").replace(/[-_]/g, "x");
  return `${words.slice(0, 4)}-${words.slice(4, 8)}-${words.slice(8, 12)}-${words.slice(12, 16)}`;
}

export function createOffice({ name, adminUsername, adminName, adminRole }) {
  name = String(name ?? "").trim();
  adminUsername = String(adminUsername ?? "").trim().toLowerCase();
  adminName = String(adminName ?? "").trim();
  adminRole = String(adminRole ?? "").trim() || "Office administrator";
  if (!name) throw new Error("Give the office a name.");
  if (/\(demo\)/i.test(name)) throw new Error('A real office cannot be called "(demo)".');
  if (!USERNAME.test(adminUsername)) throw new Error("Usernames are 2–40 lowercase letters, digits, dots, dashes or underscores.");
  if (!adminName) throw new Error("Give the administrator's name.");
  if (store.all("users").some((u) => u.username === adminUsername)) throw new Error(`The username "${adminUsername}" is taken.`);
  if (store.all("offices").some((o) => o.name.toLowerCase() === name.toLowerCase())) throw new Error(`An office called "${name}" already exists.`);
  const at = new Date().toISOString();
  const office = store.insert("offices", { name, demo: false, createdAt: at, settings: { requireDraftApproval: true, retention: { closedCaseYears: 7 }, homeState: "CA", possibleCharges: true } }, { persist: false });
  const password = temporaryPassword();
  const admin = store.insert("users", { officeId: office.id, username: adminUsername, name: adminName, role: adminRole, admin: true, active: true, passwordHash: hashPassword(password), mustChangePassword: true, createdAt: at, createdBy: "Setup" }, { persist: false });
  store.audit(`office:${office.id}`, { name: "Setup", role: "system" }, "office.created", office.id, { name, admin: adminUsername }, { persist: false });
  store.save();
  return { office, admin, password };
}

// Deletes the demo offices with their people, sessions, cases, evidence,
// templates and precedents. Audit entries stay (the log cannot be edited);
// they belong to case and office IDs no real office can open.
export function removeDemoOffices(actor = { name: "Setup", role: "system" }, auditTo = null) {
  const demo = new Set(store.all("offices").filter((o) => o.demo).map((o) => o.id));
  if (!demo.size) return null;
  const users = new Set(store.all("users").filter((u) => demo.has(u.officeId)).map((u) => u.id));
  const cases = new Set(store.all("cases").filter((c) => demo.has(c.officeId) || !c.officeId).map((c) => c.id));
  const counts = { offices: demo.size, users: users.size, cases: cases.size, files: 0 };
  const files = new Set(store.all("sources").filter((s) => cases.has(s.caseId)).map((s) => s.storedAs).filter(Boolean));
  const stillUsed = new Set(store.all("sources").filter((s) => !cases.has(s.caseId)).map((s) => s.storedAs));
  for (const col of CASE_CONTENT) store.remove(col, (r) => cases.has(r.caseId));
  store.remove("cases", (c) => cases.has(c.id));
  for (const col of ["office_templates", "precedents"]) store.remove(col, (r) => demo.has(r.officeId) || !r.officeId);
  store.remove("sessions", (s) => users.has(s.userId));
  store.remove("users", (u) => users.has(u.id));
  store.remove("offices", (o) => demo.has(o.id));
  for (const f of files) if (!stillUsed.has(f)) { store.removeFile(f); counts.files += 1; }
  store.audit(auditTo ?? "system", actor, "office.demo_removed", null, counts);
  return counts;
}
