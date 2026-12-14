// Key rotation (NIST SC-12): re-encrypts every record and evidence file with a
// new data key. Run with the server stopped:
//
//   1. Make a backup (it is encrypted with the current key; keep that key
//      until the backup is no longer needed).
//   2. Create the new key in your key manager.
//   3. npm run rotate-key   with the current key set as usual and the new one
//      in NYAYA_NEW_DATA_KEY_COMMAND, NYAYA_NEW_DATA_KEY_FILE or NYAYA_NEW_DATA_KEY.
//   4. Point NYAYA_DATA_KEY_COMMAND (or _FILE) at the new key and start Nyaya.
import "./env.js";
import * as store from "./store.js";
import { refuseIfRunning } from "./ops.js";

await refuseIfRunning("key rotation");
const next = store.loadNewKey();
if (!next) {
  console.error("No new key. Set NYAYA_NEW_DATA_KEY_COMMAND, NYAYA_NEW_DATA_KEY_FILE or NYAYA_NEW_DATA_KEY.");
  process.exit(1);
}
try {
  const r = store.rekey(next);
  store.audit("system", { name: "Nyaya", role: "system" }, "data.key_rotated", "data", { records: r.records, files: r.files });
  store.close();
  console.log(`Re-encrypted ${r.records} records and ${r.files} files with the new key.`);
  console.log("Now point NYAYA_DATA_KEY_COMMAND / NYAYA_DATA_KEY_FILE / NYAYA_DATA_KEY at the new key before starting Nyaya.");
} catch (err) {
  console.error(`Key rotation failed; nothing was changed in the database: ${err.message}`);
  process.exit(1);
}