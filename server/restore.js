// Restore from a backup made by Nyaya (NIST CP-10). Run with the server stopped:
//
//   npm run restore -- <backup folder>            check the backup only
//   npm run restore -- <backup folder> --apply    replace the live data
//
// The backup is checked first (hashes, and every record and file decrypted
// with the current key). With --apply, the live data is moved aside to
// data/pre-restore-<time>/ before the backup is copied in.
import "./env.js";
import fs from "node:fs";
import path from "node:path";
import * as store from "./store.js";
import { refuseIfRunning } from "./ops.js";

const [dir, flag] = process.argv.slice(2);
if (!dir) {
  console.error("Usage: npm run restore -- <backup folder> [--apply]");
  process.exit(1);
}
await refuseIfRunning("restore");
const from = path.resolve(dir);
store.load(); // loads the current key and checks it against the live data
try {
  const v = store.verifyBackup(from);
  console.log(`Backup checked: ${v.records} records and ${v.files} files decrypt with the current key.`);
} catch (err) {
  console.error(`The backup failed its check: ${err.message}`);
  process.exit(1);
}
store.close();
if (flag !== "--apply") {
  console.log("Nothing was changed. Add --apply to replace the live data with this backup.");
  process.exit(0);
}
const aside = path.join(store.DATA_DIR, `pre-restore-${new Date().toISOString().replace(/[:.]/g, "-")}`);
fs.mkdirSync(aside, { recursive: true });
for (const f of ["nyaya.db", "nyaya.db-wal", "nyaya.db-shm", "audit-head.json", "files"]) {
  const p = path.join(store.DATA_DIR, f);
  if (fs.existsSync(p)) fs.renameSync(p, path.join(aside, f));
}
fs.copyFileSync(path.join(from, "nyaya.db"), path.join(store.DATA_DIR, "nyaya.db"));
if (fs.existsSync(path.join(from, "audit-head.json"))) fs.copyFileSync(path.join(from, "audit-head.json"), path.join(store.DATA_DIR, "audit-head.json"));
fs.cpSync(path.join(from, "files"), store.FILES_DIR, { recursive: true });
store.load();
const chain = store.verifyAudit();
store.audit("system", { name: "Nyaya", role: "system" }, "data.restored", path.basename(from), { previousDataMovedTo: path.basename(aside) });
store.close();
console.log(`Restored. The previous data is in ${aside}. Audit chain: ${chain.ok ? "verified" : `PROBLEM: ${chain.problem}`}.`);