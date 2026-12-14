#!/usr/bin/env node
// Builds Nyaya's law library from official sources.
//
//   npm run law:build            download what is missing, then build
//   npm run law:build -- --offline   build only from files already downloaded
//
// Sources (public law, official publishers):
//   US  Title 18, U.S. Code (Crimes and Criminal Procedure), annual edition
//       from govinfo.gov (U.S. Government Publishing Office).
//   CA  Penal, Vehicle and Evidence Codes from the California Legislature's
//       "pubinfo" download (downloads.leginfo.legislature.ca.gov).
//
// Downloads go to <data>/law-sources/, the built libraries to <data>/law/.
// The app loads <data>/law/<code>.json when present and otherwise falls back
// to the small core library committed in law/core/ (the sections the
// checklists cite), so it works without running this script.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openZip } from "./zip.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.NYAYA_DATA_DIR ? path.resolve(process.env.NYAYA_DATA_DIR) : path.resolve(here, "..", "data");
const SRC_DIR = path.join(DATA_DIR, "law-sources");
const OUT_DIR = path.join(DATA_DIR, "law");
const offline = process.argv.includes("--offline");

export const SOURCES = {
  US: { file: "USCODE-2024-title18.htm", url: "https://www.govinfo.gov/content/pkg/USCODE-2024-title18/html/USCODE-2024-title18.htm" },
  CA: { file: "pubinfo_2027.zip", url: "https://downloads.leginfo.legislature.ca.gov/pubinfo_2027.zip" },
};
const CA_CODES = { PEN: "Penal Code", VEH: "Vehicle Code", EVID: "Evidence Code" };

const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", sect: "§", mdash: "—", ndash: "–", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", hellip: "…", para: "¶" };
export function decode(s) {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m);
}
const clean = (s) => decode(s.replace(/<!--[^]*?-->/g, "").replace(/<span class="EnSpace"\s*\/>/g, " ").replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();

async function ensure(code) {
  const { file, url } = SOURCES[code];
  const dest = path.join(SRC_DIR, file);
  if (fs.existsSync(dest)) return dest;
  if (offline) throw new Error(`${dest} is missing (run without --offline to download it)`);
  fs.mkdirSync(SRC_DIR, { recursive: true });
  console.log(`Downloading ${url} ...`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  fs.writeFileSync(dest + ".part", Buffer.from(await res.arrayBuffer()));
  fs.renameSync(dest + ".part", dest);
  return dest;
}

export function buildUS(file) {
  const html = fs.readFileSync(file, "utf8");
  const through = html.match(/SEARCHABLE-LAWS-ENACTED-THROUGH-DATE:([^-]+?)\s*-->/)?.[1]?.trim() ?? "";
  const sections = [];
  let chapter = "";
  const parts = html.split(/(?=<h3 class="section-head">)|(?=<h3 class="chapter-head">)/);
  for (const part of parts) {
    const ch = part.match(/^<h3 class="chapter-head">([^]*?)<\/h3>/);
    if (ch) { chapter = clean(ch[1]); continue; }
    const head = part.match(/^<h3 class="section-head">([^]*?)<\/h3>/);
    if (!head) continue;
    const title = clean(head[1]);
    const m = title.match(/^§(\d+[A-Za-z]*(?:-\d+)?)\.\s*(.*)$/);
    if (!m) continue; // "[§1. Repealed ...]", omitted and transferred sections
    if (/^(Repealed|Omitted|Transferred|Renumbered)\b/i.test(m[2])) continue;
    const body = part.match(/<!-- field-start:statute -->([^]*?)<!-- field-end:statute -->/)?.[1];
    if (!body) continue;
    const paras = [...body.matchAll(/<p class="statutory-body[^"]*">([^]*?)<\/p>/g)].map((x) => clean(x[1])).filter(Boolean);
    if (!paras.length) continue;
    const history = clean(part.match(/<p class="source-credit">([^]*?)<\/p>/)?.[1] ?? "");
    sections.push({ key: `18-${m[1]}`, code: "18", num: m[1], heading: m[2].replace(/\.$/, ""), group: chapter, history, url: `https://uscode.house.gov/view.xhtml?req=granuleid:USC-prelim-title18-section${m[1]}&num=0&edition=prelim`, text: paras });
  }
  return {
    jurisdiction: "US",
    name: "Federal",
    codes: { 18: "Title 18, U.S. Code (Crimes and Criminal Procedure)" },
    source: { publisher: "U.S. Government Publishing Office (govinfo.gov), 2024 main edition", url: SOURCES.US.url, currentThrough: through ? `laws enacted through ${through}` : "2024 main edition", retrieved: fs.statSync(file).mtime.toISOString().slice(0, 10) },
    sections,
  };
}

// pubinfo .dat files: tab-separated, text fields wrapped in backticks, NULL unquoted.
const field = (v) => (v === "NULL" || v === undefined ? null : v.replace(/^`|`$/g, ""));
export function buildCA(file) {
  const zip = openZip(file);
  const rows = zip.read("LAW_SECTION_TBL.dat").toString("utf8").split("\n").filter(Boolean).map((l) => l.split("\t").map(field));
  const toc = new Map();
  for (const l of zip.read("LAW_TOC_TBL.dat").toString("utf8").split("\n").filter(Boolean)) {
    const f = l.split("\t").map(field);
    toc.set(f.slice(0, 6).map((x) => x ?? "NULL").join("|"), f[6]);
  }
  const headingFor = (code, div, title, part, chapter, article) => {
    // Most specific TOC heading that exists: article, then chapter, title...
    const tries = [[div, title, part, chapter, article], [div, title, part, chapter, null], [div, title, part, null, null], [div, title, null, null, null]];
    for (const t of tries) {
      const h = toc.get([code, ...t].map((x) => x ?? "NULL").join("|"));
      if (h) return h.replace(/\s*\[[^\]]*\]\s*$/, "").trim();
    }
    return "";
  };
  const latest = rows.reduce((m, r) => (r[17] && r[17] > m ? r[17] : m), "");
  const sections = [];
  for (const r of rows) {
    const [, code, num, , , , effective, , division, title, part, chapter, article, history, lob, active] = r;
    if (!CA_CODES[code] || active !== "Y" || !zip.has(lob)) continue;
    const xml = zip.read(lob).toString("utf8");
    const paras = [...xml.matchAll(/<p>([^]*?)<\/p>/g)].map((x) => clean(x[1])).filter(Boolean);
    if (!paras.length) continue;
    const n = num.replace(/\.$/, "");
    sections.push({ key: `${code}-${n}`, code, num: n, heading: "", group: headingFor(code, division, title, part, chapter, article), history: history ?? "", effective: effective?.slice(0, 10) ?? null, url: `https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=${code}&sectionNum=${encodeURIComponent(n)}.`, text: paras });
  }
  // Two versions of one section can be active at once (one operative until a
  // date, one from it). Keep both, distinguished by key.
  const seen = new Map();
  for (const s of sections) {
    const c = (seen.get(s.key) ?? 0) + 1;
    seen.set(s.key, c);
    if (c > 1) s.key = `${s.key}~${c}`;
  }
  sections.sort((a, b) => a.code.localeCompare(b.code) || a.num.localeCompare(b.num, "en", { numeric: true }));
  return {
    jurisdiction: "CA",
    name: "California",
    codes: CA_CODES,
    source: { publisher: "California Legislature, Legislative Counsel (leginfo.legislature.ca.gov)", url: SOURCES.CA.url, currentThrough: latest ? `official database as updated ${latest.slice(0, 10)}` : "official database", retrieved: fs.statSync(file).mtime.toISOString().slice(0, 10) },
    sections,
  };
}

// The core library committed to the repo: every section a checklist cites,
// plus a few federal sections, so the app and tests work without a download.
const CORE_EXTRA = { US: ["18-2", "18-3", "18-371", "18-922", "18-924", "18-1111", "18-1512", "18-1951", "18-2113", "18-2119", "18-2261", "18-2262"], CA: ["PEN-7", "PEN-664"] };
function coreOf(lib) {
  const keys = new Set(CORE_EXTRA[lib.jurisdiction] ?? []);
  const file = path.join(here, "checklists", `${lib.jurisdiction}.json`);
  if (fs.existsSync(file)) {
    const walk = (o) => {
      if (Array.isArray(o)) o.forEach(walk);
      else if (o && typeof o === "object") {
        if (Array.isArray(o.law)) for (const r of o.law) keys.add(r.replace(/\.p\d+$/, ""));
        Object.values(o).forEach(walk);
      }
    };
    walk(JSON.parse(fs.readFileSync(file, "utf8")));
  }
  return { ...lib, core: true, sections: lib.sections.filter((s) => keys.has(s.key)) };
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.mkdirSync(path.join(here, "core"), { recursive: true });
  for (const [code, build] of [["US", buildUS], ["CA", buildCA]]) {
    const file = await ensure(code);
    const t = Date.now();
    const lib = build(file);
    lib.builtAt = new Date().toISOString();
    fs.writeFileSync(path.join(OUT_DIR, `${code}.json`), JSON.stringify(lib));
    const words = lib.sections.reduce((s, x) => s + x.text.join(" ").split(/\s+/).length, 0);
    console.log(`${code}: ${lib.sections.length} sections, ${(words / 1e6).toFixed(1)}M words, ${lib.source.currentThrough} (${Date.now() - t} ms) -> ${path.join(OUT_DIR, `${code}.json`)}`);
    const core = coreOf(lib);
    fs.writeFileSync(path.join(here, "core", `${code}.json`), JSON.stringify(core, null, 1) + "\n");
    console.log(`${code} core: ${core.sections.length} sections -> law/core/${code}.json`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
