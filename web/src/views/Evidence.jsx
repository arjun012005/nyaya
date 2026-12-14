import React, { useRef, useState } from "react";
import { AudioLines, Check, FileText, ScanText, Sparkles, Upload as UploadIcon } from "lucide-react";
import { api } from "../api.js";
import { ErrorNote, Modal, Notice, PageHead, Pill, Seg, SourceIcon, Working, costNote, fmtDate, label, useAction, useCase, useTracked } from "../ui.jsx";

// Where a source's text came from when it was not in the file itself.
export function textFromLabel(tf) {
  if (!tf) return null;
  const who = `${tf.by}, ${fmtDate(tf.at)}`;
  if (tf.method === "ocr") return `Text read from the scan by Claude (${tf.model}) at the request of ${who}${tf.illegible ? `; ${tf.illegible} place(s) marked illegible` : ""}. Check quotations against the original.`;
  if (tf.method === "transcription") return `Machine transcript from ${tf.service} (${tf.model}), requested by ${who}. Speakers are not identified; check quotations against the recording.`;
  return `Transcript added by ${who}${tf.preparedBy ? `, prepared by ${tf.preparedBy}` : ""}${tf.file ? ` (${tf.file})` : ""}.`;
}

function AddTranscript({ s, onClose }) {
  const ctx = useCase();
  const [text, setText] = useState("");
  const [file, setFile] = useState(null);
  const [preparedBy, setPreparedBy] = useState("");
  const { busy, error, run } = useAction();
  const save = () => run(async () => {
    const form = new FormData();
    if (file) form.append("file", file); else form.append("text", text);
    form.append("preparedBy", preparedBy);
    await api.upload(`/api/sources/${s.id}/transcript`, form);
    await ctx.reload();
    onClose();
  });
  return (
    <Modal title={`Add a transcript: ${s.name}`} onClose={onClose} wide>
      <p className="small muted">Paste or upload the text of this file. The original stays the evidence; the transcript is labelled with who added it. For recordings, lines like <code>[00:01:23] OFFICER TRAN: Stop right there.</code> become timecoded passages with the speaker. For documents, <code>[Page 2]</code> starts a new page.</p>
      <textarea rows={12} value={text} disabled={!!file} onChange={(e) => setText(e.target.value)} placeholder={"[00:00:04] DISPATCH: 911, what is the address of your emergency?\n[00:00:07] CALLER: 2218 Alder Court..."} />
      <div className="wp-fields two" style={{ marginTop: 10 }}>
        <label className="field">Or upload a file (text, Word or PDF)<input type="file" accept=".txt,.md,.docx,.pdf" onChange={(e) => setFile(e.target.files[0] ?? null)} /></label>
        <label className="field">Prepared by (optional)<input value={preparedBy} onChange={(e) => setPreparedBy(e.target.value)} placeholder="e.g. Certified transcriptionist, ABC Reporting" /></label>
      </div>
      <ErrorNote error={error} />
      <div className="modal-actions">
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy || (!file && !text.trim())} onClick={save}>{busy ? "Adding…" : "Add transcript"}</button>
      </div>
    </Modal>
  );
}

const KINDS = ["police_report", "witness_statement", "transcript", "evidence_log", "dispatch_record", "media", "email", "deposition", "business_record", "contract", "pleading", "other"];

function fmtSize(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function Upload() {
  const ctx = useCase();
  const input = useRef(null);
  const [kind, setKind] = useState("other");
  const [custodian, setCustodian] = useState("");
  const [drag, setDrag] = useState(false);
  const [result, setResult] = useState(null);
  const { busy, error, run } = useAction();

  const send = (files) => run(async () => {
    if (!files?.length) return;
    const form = new FormData();
    for (const f of files) form.append("files", f);
    form.append("kind", kind);
    form.append("custodian", custodian);
    const out = await api.upload(`/api/cases/${ctx.c.id}/sources`, form);
    setResult(out);
    await ctx.reload();
  });

  return (
    <section className="panel">
      <div className="panel-head"><h2>Add evidence</h2></div>
      <div
        className={`dropzone ${drag ? "drag" : ""}`}
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); send(e.dataTransfer.files); }}
        onClick={() => input.current?.click()}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && input.current?.click()}
      >
        <UploadIcon aria-hidden />
        <strong>{busy ? "Ingesting…" : "Drop files or click to choose"}</strong>
        <span className="muted small">PDF, DOCX, TXT, EML, MD and CSV are indexed. Scans, photos and recordings are preserved; their text can be added afterwards.</span>
        <input ref={input} type="file" multiple hidden onChange={(e) => { send(e.target.files); e.target.value = ""; }} />
      </div>
      <div className="form-row">
        <label className="field">Source type<select value={kind} onChange={(e) => setKind(e.target.value)}>{KINDS.map((k) => <option key={k} value={k}>{label(k)}</option>)}</select></label>
        <label className="field">Custodian<input value={custodian} onChange={(e) => setCustodian(e.target.value)} placeholder="Who produced it" /></label>
      </div>
      <ErrorNote error={error} />
      {result && (
        <ul className="kv">
          {result.map((s) => <li key={s.id}><span>{s.name}{s.error && <span className="muted small"> — {s.error}</span>}</span><Pill value={s.status} /></li>)}
        </ul>
      )}
    </section>
  );
}

function Expected() {
  const ctx = useCase();
  const { c } = ctx;
  const [lbl, setLbl] = useState("");
  const { busy, error, run } = useAction();
  const save = (expected) => run(async () => { await api.patch(`/api/cases/${c.id}`, { expected }); await ctx.reload(); });
  const list = c.expected || [];
  const add = () => { if (!lbl.trim()) return; save([...list, { label: lbl.trim(), status: "missing", note: "" }]); setLbl(""); };
  return (
    <section className="panel">
      <div className="panel-head"><h2>Expected material</h2><span className="muted small ml-auto">{list.filter((x) => x.status === "received").length} of {list.length} received</span></div>
      <ul className="expected">
        {list.map((x, i) => (
          <li key={i}>
            <button className={`check ${x.status === "received" ? "on" : ""}`} aria-pressed={x.status === "received"} disabled={busy}
              onClick={() => save(list.map((y, j) => (j === i ? { ...y, status: y.status === "received" ? "missing" : "received" } : y)))}
              title={x.status === "received" ? "Mark as missing" : "Mark as received"}>{x.status === "received" && <Check />}</button>
            <div className="grow"><span className={x.status === "missing" ? "" : "muted"}>{x.label}</span>{x.note && <div className="muted small">{x.note}</div>}</div>
            {x.status === "missing" && <Pill tone="warn">Missing</Pill>}
          </li>
        ))}
      </ul>
      <div className="inline-add">
        <input value={lbl} onChange={(e) => setLbl(e.target.value)} placeholder="e.g. 911 call audio" onKeyDown={(e) => e.key === "Enter" && add()} />
        <button className="btn sm" disabled={!lbl.trim() || busy} onClick={add}>Add</button>
      </div>
      <ErrorNote error={error} />
    </section>
  );
}

export default function Evidence() {
  const ctx = useCase();
  const [filter, setFilter] = useState("all");
  const { busy, error, run } = useAction();
  const [analyzing, setAnalyzing] = useState(null);
  const tracked = useTracked("analyze");
  const [msg, setMsg] = useState(null);
  const processed = ctx.sources.filter((s) => s.status === "processed").length;
  const [manual, setManual] = useState(null);
  const [converting, setConverting] = useState(null);
  const claude = !!ctx.status?.aiFor?.ocr;
  const tx = ctx.status?.transcription;
  const convert = (s) => run(async () => {
    const ocr = s.conversion === "ocr";
    const where = ocr ? `Anthropic (Claude) to read the text` : `the transcription service at ${tx.host}`;
    if (!window.confirm(`Send "${s.name}" to ${where}? The original file stays unchanged; the text will be labelled as machine-produced.`)) return;
    setConverting(s.id);
    setMsg(null);
    try {
      const r = await api.post(`/api/sources/${s.id}/${ocr ? "read" : "transcribe"}`);
      setMsg(`${s.name}: ${r.passageCount} passages added. Check them against the original before relying on them.`);
      await ctx.reload();
    } finally {
      setConverting(null);
    }
  });
  const shown = ctx.sources.filter((s) => filter === "all" || (filter === "problems" ? s.status !== "processed" : s.status === filter));

  const analyze = (s) => run(async () => {
    setAnalyzing(s.id);
    setMsg(null);
    try {
      const r = await tracked.post(`/api/sources/${s.id}/analyze`);
      setMsg(`${s.name}: ${r.assertions} assertion and ${r.events} event candidates added for review (${r.mode === "claude" ? `Claude · ${r.model}` : "offline heuristic"}).${r.skippedRejected ? ` ${r.skippedRejected} item(s) rejected or removed earlier were not added again.` : ""}${costNote(r.cost)}`);
      await ctx.reload();
    } finally {
      setAnalyzing(null);
    }
  });

  return (
    <>
      <PageHead title="Evidence" sub="Every file received, with its fingerprint, processing status and any failure. Nothing fails silently." />
      <div className="grid-2">
        <div>
          <div className="toolbar">
            <Seg value={filter} onChange={setFilter} options={[["all", "All", ctx.sources.length], ["processed", "Processed", processed], ["problems", "Needs attention", ctx.sources.length - processed]]} />
          </div>
          <Working tracked={tracked} idleLabel="Extracting facts and events" />
          {msg && <div className="ok-note">{msg} <a href={`#/case/${ctx.c.id}/assertions`}>Review in ledger →</a></div>}
          <ErrorNote error={error} />
          <div className="table-card">
            <table className="table">
              <thead><tr><th>Source</th><th>Status</th><th className="right">Size</th><th></th></tr></thead>
              <tbody>
                {shown.map((s) => {
                  const tone = ["failed", "unsupported", "empty"].includes(s.status) ? "bad" : s.status === "duplicate" ? "warn" : "";
                  return (
                    <tr key={s.id}>
                      <td>
                        <div className="row" style={{ alignItems: "flex-start", gap: 12 }}>
                          <span className={`file-ic ${tone}`}><SourceIcon kind={s.kind} name={s.name} /></span>
                          <div className="grow">
                            <button className="link plain" style={{ fontWeight: 500 }} onClick={() => ctx.openSource(s.id)}>{s.name}</button>
                            <div className="muted small">{label(s.kind)} · {s.custodian || "No custodian"} · {s.pageCount} pp · {s.passageCount} ¶</div>
                            <div className="faint tiny mono" title={s.sha256}>sha256 {s.sha256.slice(0, 16)}… · {fmtDate(s.ingestedAt)}</div>
                            {s.error && <div className={`small ${tone === "warn" ? "t-warn" : "t-bad"}`} style={{ marginTop: 4 }}>{s.error}</div>}
                            {s.textFrom && <div className="small t-warn" style={{ marginTop: 4 }}>{textFromLabel(s.textFrom)}</div>}
                          </div>
                        </div>
                      </td>
                      <td><Pill value={s.status} /></td>
                      <td className="small right muted nowrap">{fmtSize(s.size)}</td>
                      <td className="right">
                        {s.conversion && (
                          <div className="row wrap" style={{ gap: 6, justifyContent: "flex-end" }}>
                            {s.conversion === "ocr" && <button className="btn sm" disabled={busy || !claude} title={claude ? "Claude reads the text exactly as written" : "Needs Claude (offline mode): attach a typed transcript instead"} onClick={() => convert(s)}><ScanText />{converting === s.id ? "Reading…" : "Read with Claude"}</button>}
                            {s.conversion === "transcribe" && <button className="btn sm" disabled={busy || !tx?.configured} title={tx?.configured ? `Send to ${tx.host}` : "No transcription service is connected (NYAYA_TRANSCRIBE_URL)"} onClick={() => convert(s)}><AudioLines />{converting === s.id ? "Transcribing…" : "Transcribe"}</button>}
                            <button className="btn sm ghost" onClick={() => setManual(s)}><FileText />Add transcript</button>
                          </div>
                        )}
                        {s.status === "processed" && (
                          <button className="btn sm" disabled={busy} onClick={() => analyze(s)} title="Extract assertion and event candidates for human review">
                            <Sparkles />{analyzing === s.id ? "Extracting…" : "Extract"}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
        <div className="stack">
          {ctx.sources.some((s) => s.conversion) && (
            <Notice>
              Scans, photos and recordings have no text until it is added. {claude ? "Claude can read scans and photos." : "Reading scans needs Claude (offline mode now)."} {tx?.configured ? `Recordings can be transcribed by ${tx.host}.` : "No transcription service is connected for recordings."} A typed transcript can always be added.
            </Notice>
          )}
          <Upload />
          <Expected />
        </div>
      </div>
      {manual && <AddTranscript s={manual} onClose={() => setManual(null)} />}
    </>
  );
}
