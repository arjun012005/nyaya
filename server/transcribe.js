// Speech-to-text for audio and video evidence.
//
// Nyaya does not ship a speech model. It sends the file to a transcription
// service you choose, using the widely supported OpenAI-compatible endpoint
// (POST multipart to .../audio/transcriptions, response_format=verbose_json).
// That covers self-hosted servers such as faster-whisper-server, whisper.cpp
// and LocalAI, so recordings never have to leave your network, as well as
// hosted services that offer the same API.
//
//   NYAYA_TRANSCRIBE_URL    full endpoint URL, e.g. http://localhost:8000/v1/audio/transcriptions
//   NYAYA_TRANSCRIBE_KEY    bearer token, if the service needs one
//   NYAYA_TRANSCRIBE_MODEL  model name to request (default "whisper-1")
//
// The result is timecoded text ("[00:01:23] words"), one passage per segment.
// Speakers are not identified; a person can attach a corrected transcript.
import path from "node:path";
import { outsideServicesAllowed } from "./compliance.js";

export const MEDIA = new Set([".mp3", ".wav", ".m4a", ".mp4", ".mov", ".webm", ".ogg", ".flac", ".mpeg", ".mpga", ".avi"]);

export function transcribeStatus() {
  const url = process.env.NYAYA_TRANSCRIBE_URL;
  if (!url) return { configured: false, reason: "No transcription service is set up (NYAYA_TRANSCRIBE_URL)." };
  let host = "";
  try { host = new URL(url).host; } catch { return { configured: false, reason: "NYAYA_TRANSCRIBE_URL is not a valid URL." }; }
  const gate = outsideServicesAllowed(host);
  if (!gate.allowed) return { configured: false, reason: gate.reason };
  return { configured: true, host, model: process.env.NYAYA_TRANSCRIBE_MODEL || "whisper-1" };
}

const clock = (s) => {
  const t = Math.max(0, Math.floor(Number(s) || 0));
  return [Math.floor(t / 3600), Math.floor((t % 3600) / 60), t % 60].map((n) => String(n).padStart(2, "0")).join(":");
};

// Turns a verbose_json result into lines the passage splitter understands.
export function segmentsToText(result) {
  const segs = Array.isArray(result?.segments) ? result.segments : [];
  if (!segs.length) return String(result?.text ?? "").trim();
  return segs.map((s) => `[${clock(s.start)}] ${String(s.text ?? "").trim()}`).filter((l) => !/^\[[\d:]+\]\s*$/.test(l)).join("\n");
}

export async function transcribe({ buffer, name, mime }) {
  const st = transcribeStatus();
  const fail = (msg, status) => Object.assign(new Error(msg), { status });
  if (!st.configured) throw fail(`${st.reason} Attach a typed transcript instead, or ask your administrator to connect a service.`, 400);
  const ext = path.extname(name).toLowerCase();
  if (!MEDIA.has(ext)) throw fail(`${ext} files cannot be transcribed.`, 400);
  const fd = new FormData();
  fd.append("file", new Blob([buffer], { type: mime || "application/octet-stream" }), name);
  fd.append("model", st.model);
  fd.append("response_format", "verbose_json");
  fd.append("timestamp_granularities[]", "segment");
  const headers = process.env.NYAYA_TRANSCRIBE_KEY ? { Authorization: `Bearer ${process.env.NYAYA_TRANSCRIBE_KEY}` } : {};
  let res;
  try {
    res = await fetch(process.env.NYAYA_TRANSCRIBE_URL, { method: "POST", headers, body: fd, signal: AbortSignal.timeout(30 * 60e3) });
  } catch (e) {
    throw fail(`Could not reach the transcription service at ${st.host}: ${e.message}`, 502);
  }
  if (!res.ok) throw fail(`The transcription service at ${st.host} returned ${res.status}: ${(await res.text()).slice(0, 300)}`, 502);
  const result = await res.json();
  const text = segmentsToText(result);
  return { text, language: result.language ?? null, duration: result.duration ?? null, service: st.host, model: st.model, segments: result.segments?.length ?? 0 };
}
