// Word (.docx) export of one document revision, laid out like real legal work
// product:
//   pleading — court caption, numbered headings (I., II.), signature-style body
//   memo     — MEMORANDUM block (To / From / Date / Re)
//   letter   — case reference line, plain body
// Citation tokens become footnotes that name the source and quote the passage,
// so every fact can be checked without an appendix. Placeholders stay visible
// but quiet. Drafting information (revision, who exported it, cite-check
// results, open items) goes on a separate last page for drafts only.
import {
  AlignmentType, BorderStyle, Document, Footer, FootnoteReferenceRun, Header, Packer, PageNumber,
  Paragraph, ShadingType, Table, TableCell, TableRow, TextRun, WidthType,
} from "docx";
import { CITE_RE, PLACEHOLDER_RE } from "./drafts.js";
import { lawPassage } from "./law.js";

const FONT = "Times New Roman";
const SIZE = 24; // 12 pt
const SMALL = 20; // 10 pt
const shortName = (name = "") => name.replace(/\.(txt|eml|pdf|docx|md)$/i, "");
const ROMAN = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII", "XIII", "XIV", "XV", "XVI", "XVII", "XVIII", "XIX", "XX"];
const NONE = { style: BorderStyle.NONE, size: 0, color: "FFFFFF" };
const NO_BORDERS = { top: NONE, bottom: NONE, left: NONE, right: NONE, insideHorizontal: NONE, insideVertical: NONE };
const LINE = { style: BorderStyle.SINGLE, size: 6, color: "000000" };
const fmtDay = (iso) => new Date(iso).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
const run = (text, o = {}) => new TextRun({ text, font: FONT, size: SIZE, ...o });

const PLEADING_TYPES = new Set(["opposition_suppression", "motion_in_limine", "sentencing_memo", "pc_declaration", "response"]);
const LETTER_PARTS = /^(addressee|greeting|recipient|closing|signature( block)?|body|message|letter)$/i;
const LETTER_TYPES = new Set(["disclosure_letter", "victim_update", "demand_letter", "client_update"]);

export function layoutFor(doc, officeTemplate) {
  const g = doc.generatedWith ?? {};
  if (PLEADING_TYPES.has(doc.type) || ["brief", "declaration"].includes(g.format) || officeTemplate?.category === "Motions and briefs") return "pleading";
  if (LETTER_TYPES.has(doc.type) || ["letter", "email"].includes(g.format) || ["Letters and notices", "Client communication"].includes(officeTemplate?.category)) return "letter";
  return "memo";
}

// "California (fictional Riverbend County)" -> "CALIFORNIA"
const state = (j = "") => j.split(/[(,]/)[0].trim().toUpperCase();

// "People v. Marcus Hale" -> ["PEOPLE", "MARCUS HALE"]
function parties(title = "") {
  const m = title.split(/\s+v\.?\s+/i);
  return m.length === 2 ? m.map((x) => x.trim().toUpperCase()) : null;
}

function captionTable(c, title, mode) {
  const p = parties(c.title);
  const left = p
    ? [
      new Paragraph({ children: [run(mode === "prosecution" && /^PEOPLE$/.test(p[0]) ? `THE PEOPLE OF THE STATE OF ${state(c.jurisdiction)},`.replace(" OF THE STATE OF ,", ",") : `${p[0]},`)] }),
      new Paragraph({ indent: { left: 720 }, children: [run("Plaintiff,")] }),
      new Paragraph({ spacing: { before: 120, after: 120 }, indent: { left: 360 }, children: [run("v.")] }),
      new Paragraph({ children: [run(`${p[1]},`)] }),
      new Paragraph({ indent: { left: 720 }, spacing: { after: 120 }, children: [run("Defendant.")] }),
    ]
    : [new Paragraph({ spacing: { after: 120 }, children: [run(c.title.toUpperCase())] })];
  const right = [
    new Paragraph({ spacing: { after: 240 }, children: [run(`Case No. ${c.caseNumber || "[ATTORNEY TO COMPLETE]"}`)] }),
    new Paragraph({ children: [run(title.toUpperCase(), { bold: true })] }),
  ];
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: NO_BORDERS,
    rows: [new TableRow({
      children: [
        new TableCell({ width: { size: 52, type: WidthType.PERCENTAGE }, borders: { top: NONE, left: NONE, bottom: LINE, right: LINE }, margins: { right: 200 }, children: left }),
        new TableCell({ width: { size: 48, type: WidthType.PERCENTAGE }, borders: { top: NONE, left: NONE, bottom: NONE, right: NONE }, margins: { left: 300 }, children: right }),
      ],
    })],
  });
}

function memoBlock(c, title, by) {
  const row = (label, value) => new TableRow({
    children: [
      new TableCell({ width: { size: 14, type: WidthType.PERCENTAGE }, borders: NO_BORDERS, children: [new Paragraph({ spacing: { after: 80 }, children: [run(`${label}:`, { bold: true })] })] }),
      new TableCell({ width: { size: 86, type: WidthType.PERCENTAGE }, borders: NO_BORDERS, children: [new Paragraph({ spacing: { after: 80 }, children: value })] }),
    ],
  });
  return [
    new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 240 }, children: [run("MEMORANDUM", { bold: true, size: 28, characterSpacing: 40 })] }),
    new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      borders: NO_BORDERS,
      rows: [
        row("TO", placeholderRuns("[ATTORNEY TO COMPLETE: recipient]")),
        row("FROM", [run(by)]),
        row("DATE", [run(fmtDay(new Date().toISOString()))]),
        row("RE", [run(`${c.title}${c.caseNumber ? `, No. ${c.caseNumber}` : ""} — ${title}`)]),
      ],
    }),
    new Paragraph({ border: { bottom: LINE }, spacing: { after: 240 }, children: [] }),
  ];
}

function placeholderRuns(text) {
  return [new TextRun({ text, font: FONT, size: SIZE, italics: true, shading: { type: ShadingType.CLEAR, fill: "EDEDED", color: "auto" } })];
}

// Text with citation tokens and placeholders -> runs. Adjacent citation tokens
// become one footnote.
function bodyRuns(text, footnote) {
  const runs = [];
  const re = new RegExp(`((?:\\s*${CITE_RE.source})+)|${PLACEHOLDER_RE.source}`, "g");
  let last = 0;
  for (const m of text.matchAll(re)) {
    // Whitespace-only text after a footnote mark is kept as a no-break space;
    // some Word processors drop a plain space there.
    if (m.index > last) { const between = text.slice(last, m.index); runs.push(run(/^\s+$/.test(between) ? " " : between)); }
    if (m[1]) {
      const ids = [...m[1].matchAll(CITE_RE)].map((x) => x[1]);
      runs.push(new FootnoteReferenceRun(footnote(ids)));
      // Keep a space after the reference if the text continues mid-sentence.
    } else runs.push(...placeholderRuns(m[0]));
    last = m.index + m[0].length;
  }
  if (last < text.length) runs.push(run(text.slice(last).replace(/^\s+(?=[.,;:])/, "")));
  return runs;
}

const headingText = (h, i, layout) => {
  if (layout !== "pleading") return h;
  if (/^(?:[IVXLC]+|\d+|[A-Z])[.)]\s/.test(h)) return h.toUpperCase();
  return `${ROMAN[i] ?? i + 1}. ${h.toUpperCase()}`;
};

// The court, from the jurisdiction when it is clear; otherwise a placeholder.
// "California (fictional Riverbend County)" -> superior court, county of Riverbend.
export function courtLines(jurisdiction = "") {
  const m = String(jurisdiction).match(/^\s*California\b.*?\b([A-Z][A-Za-z .'-]+?) County\b/);
  if (m) return ["SUPERIOR COURT OF THE STATE OF CALIFORNIA", `COUNTY OF ${m[1].replace(/^fictional\s+/i, "").trim().toUpperCase()}`];
  return null;
}

// Privilege marking. Internal work product and client communications are
// marked; documents meant for the court or the other side are not.
export function confidentiality(doc, layout, mode) {
  const g = doc.generatedWith ?? {};
  if (layout === "pleading") return null;
  if (doc.type === "client_update" || g.format === "email" && mode === "professional") return "PRIVILEGED & CONFIDENTIAL — ATTORNEY-CLIENT COMMUNICATION";
  if (layout === "letter") return null;
  return mode === "professional" ? "PRIVILEGED & CONFIDENTIAL — ATTORNEY WORK PRODUCT" : "CONFIDENTIAL — ATTORNEY WORK PRODUCT";
}

function attorneyBlock(c, office) {
  const line = (t, ph = false) => new Paragraph({ spacing: { after: 0, line: 240 }, children: ph ? placeholderRuns(t) : [run(t)] });
  return [
    line("[ATTORNEY TO COMPLETE: attorney name, title and bar number]", true),
    line(office?.name && !office.demo ? office.name : "[ATTORNEY TO COMPLETE: office name]", !(office?.name && !office.demo)),
    line("[ATTORNEY TO COMPLETE: address, telephone and email]", true),
    new Paragraph({ spacing: { before: 120, after: 360 }, children: c.mode === "prosecution" ? [run("Attorneys for the People")] : [run("Attorneys for "), ...placeholderRuns("[ATTORNEY TO COMPLETE: party represented]")] }),
  ];
}

export async function renderDocx({ doc, revision, rec, check, exportedBy, layout = layoutFor(doc), office = null }) {
  const pById = Object.fromEntries(rec.passages.map((p) => [p.id, p]));
  const sById = Object.fromEntries(rec.sources.map((s) => [s.id, s]));
  const c = rec.case;
  const final = doc.status === "final";

  const footnotes = {};
  let fn = 0;
  const footnote = (ids) => {
    fn += 1;
    const parts = ids.map((id) => {
      if (id.startsWith("LAW-")) {
        const l = lawPassage(id);
        if (!l) return [run(`Unresolved law citation ${id}.`, { size: SMALL, bold: true })];
        const quote = l.text.length > 220 ? `${l.text.slice(0, 217).replace(/\s+\S*$/, "")}…` : l.text;
        return [run(l.citation, { size: SMALL }), run(` (“${quote}”)`, { size: SMALL }), run(".", { size: SMALL })];
      }
      const p = pById[id];
      if (!p) return [run(`Unresolved citation ${id}.`, { size: SMALL, bold: true })];
      const s = sById[p.sourceId];
      const where = `${shortName(s?.name)}, p. ${p.page}, ¶ ${p.para}${p.timecode ? `, at ${p.timecode}` : ""}`;
      const quote = `${p.speaker ? `${p.speaker}: ` : ""}${p.text.length > 180 ? `${p.text.slice(0, 177).replace(/\s+\S*$/, "")}…` : p.text}`;
      return [run(`${where}`, { size: SMALL }), run(` (“${quote}”)`, { size: SMALL }), run(".", { size: SMALL })];
    });
    footnotes[fn] = { children: [new Paragraph({ children: parts.flatMap((r, i) => [...(i ? [run(" See also ", { size: SMALL, italics: true })] : []), ...r]) })] };
    return fn;
  };

  const children = [];
  if (layout === "pleading") {
    children.push(...attorneyBlock(c, office));
    const court = courtLines(c.jurisdiction);
    if (court) court.forEach((l, i) => children.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: i === court.length - 1 ? 360 : 0 }, children: [run(l, { bold: true })] })));
    else children.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 360 }, children: placeholderRuns("[ATTORNEY TO COMPLETE: name of the court]") }));
    children.push(captionTable(c, revision.title, c.mode));
    children.push(new Paragraph({ spacing: { after: 240 }, children: [] }));
  } else if (layout === "memo") {
    children.push(...memoBlock(c, revision.title, doc.createdBy ?? revision.by));
  } else {
    // Letter: the letter's own sections carry the address and Re: line.
    children.push(new Paragraph({ spacing: { after: 360 }, children: [run(fmtDay(new Date().toISOString()))] }));
  }

  const sections = revision.sections.filter((s) => s.heading.trim() || s.body.trim());
  let n = 0;
  sections.forEach((sec) => {
    const signature = /^signature( block)?$/i.test(sec.heading.trim());
    const i = signature ? -1 : n++;
    // Signature blocks, and the address/closing parts of a letter, print
    // without a heading.
    const bare = signature || (layout === "letter" && LETTER_PARTS.test(sec.heading.trim()));
    const subject = layout === "letter" && /^subject$/i.test(sec.heading.trim());
    if (sec.heading.trim() && !bare && !subject) {
      children.push(new Paragraph({
        keepNext: true,
        spacing: { before: 240, after: 120 },
        alignment: layout === "pleading" ? AlignmentType.LEFT : AlignmentType.LEFT,
        children: [run(headingText(sec.heading.trim(), i, layout), { bold: true })],
      }));
    }
    for (const para of sec.body.split(/\n\s*\n/)) {
      if (!para.trim()) continue;
      const lines = para.split("\n");
      const list = lines.length > 1;
      lines.forEach((line, k) => {
        if (!line.trim()) return;
        children.push(new Paragraph({
          spacing: { after: list && k < lines.length - 1 ? 60 : 200, line: layout === "pleading" ? 480 : 300 },
          indent: signature ? { left: 4680 } : layout === "pleading" && !list ? { firstLine: 720 } : list ? { left: 360 } : undefined,
          keepNext: signature,
          alignment: AlignmentType.LEFT,
          children: subject ? [run("Subject: ", { bold: true }), ...bodyRuns(line.trim(), footnote)] : /^Re:\s/.test(line.trim()) ? [run(line.trim(), { bold: true })] : bodyRuns(line.trim(), footnote),
        }));
      });
    }
  });

  // Drafting information: a separate last page, drafts only.
  if (!final) {
    const { bad, warn, placeholders } = check.summary;
    const open = [...new Set(revision.sections.flatMap((s) => [...s.body.matchAll(PLACEHOLDER_RE)].map((m) => `${s.heading}: ${m[0]}`)))];
    const note = (text, o = {}) => new Paragraph({ spacing: { after: 80 }, children: [run(text, { size: SMALL, ...o })] });
    children.push(new Paragraph({ pageBreakBefore: true, spacing: { after: 160 }, children: [run("Drafting information — remove before filing or sending", { bold: true, size: SMALL })] }));
    children.push(note(`Revision ${revision.number}, saved by ${revision.by} (${revision.role}), ${fmtDay(revision.at)}. Exported from Nyaya by ${exportedBy.name} on ${fmtDay(new Date().toISOString())}. Status: ${doc.status.replace("_", " ")}.`));
    children.push(note(bad || warn || placeholders
      ? `Cite check at export: ${bad} problem(s), ${warn} warning(s), ${placeholders} item(s) still to complete. Resolve these in Nyaya before relying on this document.`
      : "Cite check at export: every factual sentence is cited to a reviewed passage; nothing left to complete."));
    if (open.length) {
      children.push(note("Still to complete:", { bold: true }));
      for (const o of open.slice(0, 40)) children.push(new Paragraph({ indent: { left: 360 }, spacing: { after: 40 }, children: [run(`• ${o}`, { size: SMALL })] }));
    }
  }

  const marking = confidentiality(doc, layout, c.mode);
  const header = [
    ...(marking ? [new Paragraph({ alignment: AlignmentType.CENTER, children: [run(marking, { size: 16, bold: true, characterSpacing: 20 })] })] : []),
    ...(final ? [] : [new Paragraph({ alignment: AlignmentType.RIGHT, children: [run(`DRAFT — NOT FOR FILING · Rev. ${revision.number}`, { size: 16, color: "8A8A8A", characterSpacing: 20 })] })]),
  ];

  const document = new Document({
    creator: "Nyaya",
    title: revision.title,
    description: `${c.title} — revision ${revision.number}`,
    styles: {
      default: { document: { run: { font: FONT, size: SIZE }, paragraph: { spacing: { line: 300 } } } },
      paragraphStyles: [{ id: "FootnoteText", name: "footnote text", basedOn: "Normal", run: { size: SMALL, font: FONT }, paragraph: { spacing: { after: 60, line: 240 } } }],
    },
    footnotes,
    sections: [{
      properties: { page: { margin: { top: 1440, right: 1440, bottom: 1440, left: 1440 } } },
      headers: { default: new Header({ children: header }) },
      footers: {
        default: new Footer({
          children: [new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [new TextRun({ children: [PageNumber.CURRENT], size: SMALL, font: FONT })],
          }), new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [run(revision.title, { size: 16, color: "8A8A8A" })],
          })],
        }),
      },
      children,
    }],
  });
  return Packer.toBuffer(document);
}
