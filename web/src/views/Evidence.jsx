import React, { useRef, useState } from "react";
import { Check, Sparkles, Upload as UploadIcon } from "lucide-react";
import { api } from "../api.js";
import { ErrorNote, PageHead, Pill, Seg, SourceIcon, Working, costNote, fmtDate, label, useAction, useCase, useTracked } from "../ui.jsx";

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
        <span className="muted small">PDF, DOCX, TXT, EML, MD and CSV are indexed. Audio, video and images are preserved and listed, not transcribed.</span>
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
  const shown = ctx.sources.filter((s) => filter === "all" || (filter === "problems" ? s.status !== "processed" : s.status === filter));

  const analyze = (s) => run(async () => {
    setAnalyzing(s.id);
    setMsg(null);
    try {
      const r = await tracked.post(`/api/sources/${s.id}/analyze`);
      setMsg(`${s.name}: ${r.assertions} assertion and ${r.events} event candidates added for review (${r.mode === "claude" ? `Claude · ${r.model}` : "offline heuristic"}).${costNote(r.cost)}`);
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
                          </div>
                        </div>
                      </td>
                      <td><Pill value={s.status} /></td>
                      <td className="small right muted nowrap">{fmtSize(s.size)}</td>
                      <td className="right">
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
          <Upload />
          <Expected />
        </div>
      </div>
    </>
  );
}
