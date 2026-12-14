// Loads KEY=value lines from the project's .env file (if there is one) into
// process.env. Variables already set in the environment win, so a test
// harness or a shell override is never replaced by the file. .env is listed
// in .gitignore: it holds secrets such as ANTHROPIC_API_KEY.
//
// Import this module first, before anything that reads process.env.
import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ENV_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", ".env");

export function parseEnv(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let value = m[2].trim();
    if (/^(["']).*\1$/.test(value)) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, "");
    out[m[1]] = value;
  }
  return out;
}

if (fs.existsSync(ENV_FILE)) {
  for (const [k, v] of Object.entries(parseEnv(fs.readFileSync(ENV_FILE, "utf8")))) {
    if (process.env[k] === undefined && v !== "") process.env[k] = v;
  }
}

// Compliance profile. NYAYA_COMPLIANCE=cjis switches on what the CJIS
// Security Policy requires (see server/compliance.js, which also refuses to
// start the server while a mandatory part is missing): two-step sign-in for
// everyone and FIPS 140 validated cryptography.
if (process.env.NYAYA_COMPLIANCE === "cjis") {
  process.env.NYAYA_REQUIRE_MFA = "1";
  process.env.NYAYA_FIPS ??= "1";
}

// FIPS mode: every cryptographic operation goes through the FIPS 140
// validated OpenSSL module. Node must be run with an OpenSSL that has the
// FIPS provider installed and configured (see docs/compliance-implementation-plan.md).
export const FIPS_REQUESTED = process.env.NYAYA_FIPS === "1";
export let FIPS_ERROR = null;
if (FIPS_REQUESTED && crypto.getFips() !== 1) {
  try {
    crypto.setFips(true);
  } catch (err) {
    FIPS_ERROR = `FIPS mode was requested (NYAYA_FIPS=1) but this Node.js has no FIPS provider configured: ${err.message}`;
  }
}
