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
const MEDIA_EXT = new Set([".mp3", ".wav", ".m4a", ".mp4", ".mov", ".avi", ".webm", ".jpg", ".jpeg", ".png", ".tif", ".tiff", ".heic"]);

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
  const stored = path.join(store.FILES_DIR, `${hash}${ext}`);
  if (!fs.existsSync(stored)) fs.writeFileSync(stored, buffer);
  source.storedAs = path.basename(stored);

  try {
    if (existing) {
      source.status = "duplicate";
      source.duplicateOf = existing.id;
      source.error = `Identical content (SHA-256) to ${existing.name}. Not re-indexed.`;
    } else if (MEDIA_EXT.has(ext)) {
      source.status = "unsupported";
      source.error = "Audio, video and image processing (transcription / OCR) is not available in this build. The original is preserved but not searchable.";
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
          ? "No extractable text. This may be a scanned PDF that needs OCR (not available in this build)."
          : "File contains no text.";
      } else {
        source.passageCount = storePassages(caseId, source, parts);
        source.status = "processed";
      }
    }
  } catch (err) {
    source.status = err.unsupported ? "unsupported" : "failed";
    source.error = err.unsupported ? err.message : `Extraction failed: ${err.message}`;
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
