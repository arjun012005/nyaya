// Ingestion: hash, dedupe, extract text, split into addressable passages.
// Rule from the strategy report: no silent ingestion failures. Every file gets
// a manifest row with an explicit status, even when nothing could be read.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import * as store from "./store.js";

const require = createRequire(import.meta.url);

const TEXT_EXT = new Set([".txt", ".md", ".csv", ".eml", ".log", ".json", ".html", ".htm"]);
const AUDIO_VIDEO = new Set([".mp3", ".wav", ".m4a", ".mp4", ".mov", ".avi", ".webm", ".ogg", ".flac", ".mpeg", ".mpga"]);
const IMAGES = new Set([".jpg", ".jpeg", ".png", ".gif", ".webp", ".tif", ".tiff", ".heic"]);
const MEDIA_EXT = new Set([...AUDIO_VIDEO, ...IMAGES]);

// How the text of a source with none could be obtained: "ocr" (scanned PDF
// or photo, read by Claude), "transcribe" (audio/video, by the configured
// speech service), "manual" (only a typed transcript, e.g. a damaged PDF),
// or null. A typed transcript can always be attached.
export function conversionFor(source) {
  if (source.passageCount > 0 || source.status === "duplicate") return null;
  const ext = path.extname(source.name).toLowerCase();
  if (AUDIO_VIDEO.has(ext)) return "transcribe";
  if (IMAGES.has(ext)) return "ocr";
  // A PDF that opened but had no text is a scan; one that could not be
  // opened at all is damaged, and only a typed transcript can help.
  if (ext === ".pdf") return source.status === "empty" ? "ocr" : "manual";
  return null;
}

export function sha256(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

async function extractPdf(buf) {
  // Import the inner module to avoid pdf-parse's debug-mode self test.
  const pdfParse = require("pdf-parse/lib/pdf-parse.js");
  const pages = [];
  await pdfParse(buf, {
    pagerender: async (pageData) => {
      const tc = await pageData.getTextContent({ normalizeWhitespace: true });
      let lastY = null;
      let text = "";
      for (const item of tc.items) {
        const y = item.transform[5];
        if (lastY !== null && Math.abs(y - lastY) > 2) text += "\n";
        text += item.str;
        lastY = y;
      }
      pages.push(text);
      return text;
    },
  });
  return pages;
}

async function extractDocx(buf) {
  const mammoth = require("mammoth");
  const { value } = await mammoth.extractRawText({ buffer: buf });
  return [value];
}

// Text of a document that is not evidence (office templates, precedents,
// documents received from the other side). Returns an array of page texts.
export async function extractText(buffer, name, mime) {
  const ext = path.extname(name).toLowerCase();
  if (ext === ".pdf") return extractPdf(buffer);
  if (ext === ".docx") return extractDocx(buffer);
  if (TEXT_EXT.has(ext) || mime?.startsWith("text/")) return [buffer.toString("utf8")];
  throw Object.assign(new Error(`"${name}": only PDF, Word (.docx) and text files can be read.`), { status: 400 });
}

// Split a page of text into passages. Lines like "[00:14:12] SPEAKER: text"
// become timecoded, speaker-attributed passages (transcripts).
const TIMECODE = /^\[(\d{1,2}:\d{2}:\d{2})\]\s*(?:([A-Z][A-Z .'\-]{1,40}):\s*)?(.*)$/;
const PAGE_MARK = /^\[Page (\d+)\]\s*$/i;

export function splitPassages(pages) {
  const out = [];
  pages.forEach((pageText, pi) => {
    let page = pi + 1;
    let para = 0;
    const blocks = [];
    let current = [];
    for (const raw of pageText.replace(/\r/g, "").split("\n")) {
      const line = raw.trimEnd();
      const pm = line.match(PAGE_MARK);
      if (pm) {
        if (current.length) blocks.push({ page, lines: current });
        current = [];
        page = Number(pm[1]);
        continue;
      }
      if (TIMECODE.test(line.trim())) {
        if (current.length) blocks.push({ page, lines: current });
        blocks.push({ page, lines: [line.trim()], timecoded: true });
        current = [];
        continue;
      }
      if (!line.trim()) {
        if (current.length) blocks.push({ page, lines: current });
        current = [];
      } else current.push(line.trim());
    }
    if (current.length) blocks.push({ page, lines: current });

    let lastPage = null;
    for (const b of blocks) {
      if (b.page !== lastPage) {
        para = 0;
        lastPage = b.page;
      }
      const text = b.lines.join(" ").replace(/\s+/g, " ").trim();
      if (!text) continue;
      // Long unbroken blocks (typical of PDF text) are cut at sentence
      // boundaries so each citation points at a few sentences, not a page.
      if (!b.timecoded && text.length > 700) {
        const sents = text.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) ?? [text];
        let chunk = "";
        for (const s of sents) {
          if (chunk && chunk.length + s.length > 450) {
            para += 1;
            out.push({ page: b.page, para, text: chunk.trim() });
            chunk = "";
          }
          chunk += s;
        }
        if (chunk.trim()) {
          para += 1;
          out.push({ page: b.page, para, text: chunk.trim() });
        }
        continue;
      }
      para += 1;
      const rec = { page: b.page, para, text };
      if (b.timecoded) {
        const m = text.match(TIMECODE);
        rec.timecode = m[1];
        if (m[2]) rec.speaker = m[2].trim();
        rec.text = m[3].trim() || text;
      }
      out.push(rec);
    }
  });
  return out;
}

// Turn a passage list into stored records with stable, human-readable anchors.
function storePassages(caseId, source, parts) {
  let n = 0;
  for (const p of parts) {
    n += 1;
    store.insert(
      "passages",
      {
        id: `${source.id}.p${String(n).padStart(3, "0")}`,
        caseId,
        sourceId: source.id,
        seq: n,
        page: p.page,
        para: p.para,
        timecode: p.timecode ?? null,
        speaker: p.speaker ?? null,
        text: p.text,
      },
      { persist: false },
    );
  }
  return n;
}

export async function ingestFile({ caseId, originalName, buffer, mime, meta = {}, actor }) {
  const hash = sha256(buffer);
  const ext = path.extname(originalName).toLowerCase();
  const existing = store.all("sources", { caseId }).find((s) => s.sha256 === hash && !["duplicate", "retracted"].includes(s.status));

  const source = store.insert(
    "sources",
    {
      id: meta.id,
      caseId,
      name: originalName,
      kind: meta.kind || "other",
      custodian: meta.custodian || "",
      origin: meta.origin || "Upload",
      mime: mime || "application/octet-stream",
      size: buffer.length,
      sha256: hash,
      ingestedAt: new Date().toISOString(),
      ingestedBy: actor?.name ?? "system",
      version: 1,
      status: "processing",
      error: null,
      pageCount: 0,
      passageCount: 0,
      duplicateOf: null,
      expected: false,
    },
    { persist: false },
  );

  // Keep the original bytes, named by hash, so the source is immutable.
  // Encrypted at rest; see store.writeFile.
  source.storedAs = `${hash}${ext}`;
  store.writeFile(source.storedAs, buffer);

  try {
    if (existing) {
      source.status = "duplicate";
      source.duplicateOf = existing.id;
      source.error = `Identical content (SHA-256) to ${existing.name}. Not re-indexed.`;
    } else if (MEDIA_EXT.has(ext)) {
      source.status = "unsupported";
      source.error = AUDIO_VIDEO.has(ext)
        ? "Audio/video: no text yet. Transcribe it with your office's transcription service, or attach a typed transcript. The original is preserved."
        : "Image: no text yet. Have Claude read it, or attach a typed transcript. The original is preserved.";
    } else {
      let pages;
      if (ext === ".pdf") pages = await extractPdf(buffer);
      else if (ext === ".docx") pages = await extractDocx(buffer);
      else if (TEXT_EXT.has(ext) || mime?.startsWith("text/")) pages = [buffer.toString("utf8")];
      else throw Object.assign(new Error(`File type "${ext || mime}" is not supported for text extraction.`), { unsupported: true });

      const parts = splitPassages(pages);
      source.pageCount = Math.max(pages.length, ...parts.map((p) => p.page), 0);
      if (parts.length === 0) {
        source.status = "empty";
        source.error = ext === ".pdf"
          ? "No extractable text: probably a scanned PDF. Have Claude read it, or attach a typed transcript."
          : "File contains no text.";
      } else {
        source.passageCount = storePassages(caseId, source, parts);
        source.status = "processed";
      }
    }
  } catch (err) {
    source.status = err.unsupported ? "unsupported" : "failed";
    source.error = err.unsupported ? err.message : `Extraction failed: ${err.message}.${ext === ".pdf" ? " The file may be damaged: ask for a new copy, or add a typed transcript." : ""}`;
  }

  store.audit(caseId, actor, "source.ingested", source.id, {
    name: source.name,
    status: source.status,
    sha256: hash,
    passages: source.passageCount,
  }, { persist: false });
  store.save();
  return source;
}

// Text obtained for a source after upload: read by Claude from a scan, from a
// transcription service, or typed by a person. The original file stays the
// evidence; `textFrom` records exactly where the text came from so every
// citation to it can say so.
export function attachText({ source, pages, textFrom, actor }) {
  if (source.passageCount > 0) throw Object.assign(new Error("This source already has text. Its passages may be cited, so they are not replaced."), { status: 409 });
  const parts = splitPassages(pages);
  if (!parts.length) throw Object.assign(new Error("No text was found."), { status: 422 });
  source.passageCount = storePassages(source.caseId, source, parts);
  source.pageCount = Math.max(pages.length, ...parts.map((p) => p.page), 0);
  source.status = "processed";
  source.error = null;
  source.textFrom = { ...textFrom, by: actor?.name ?? "system", role: actor?.role ?? "system", at: new Date().toISOString() };
  store.audit(source.caseId, actor, "source.text_added", source.id, { name: source.name, method: textFrom.method, model: textFrom.model ?? null, service: textFrom.service ?? null, passages: source.passageCount, ...(textFrom.illegible ? { illegible: textFrom.illegible } : {}) }, { persist: false });
  store.save();
  return source;
}
