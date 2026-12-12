// Loads KEY=value lines from the project's .env file (if there is one) into
// process.env. Variables already set in the environment win, so a test
// harness or a shell override is never replaced by the file. .env is listed
// in .gitignore: it holds secrets such as ANTHROPIC_API_KEY.
//
// Import this module first, before anything that reads process.env.
import fs from "node:fs";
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
