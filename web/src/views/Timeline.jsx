import React, { useEffect, useMemo, useRef, useState } from "react";
import { ChartGantt, List, Maximize, Merge, Minus, Plus, Waypoints, X } from "lucide-react";
import { api } from "../api.js";
import { HistoryButton } from "../History.jsx";
import { Byline, Cite, ErrorNote, Pill, RemoveControl, RemovedButton, Seg, SourceIcon, StaleNote, label, shortName, useAction, useCase } from "../ui.jsx";

// ---------------------------------------------------------------------------
// Time parsing. Sources state times loosely ("about 9:30 p.m.", "2114 hours",
// "21:20:53 (device clock…)", "sometime in April"). We place what we can and
// say so when a statement is approximate or can't be placed at all.

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const VAGUE = /\b(about|around|approx|approximately|few|after|before|sometime|implied|roughly|later|earlier|next)\b/i;
const MIN = 60000;

function dayStart(date) {
  return date ? new Date(`${date}T00:00:00`).getTime() : null;
}

function parseClock(s) {
  let m = s.match(/\b(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?/i);
  if (m) {
    let h = Number(m[1]);
    const ap = m[4]?.toLowerCase();
    if (ap?.startsWith("p") && h < 12) h += 12;
    if (ap?.startsWith("a") && h === 12) h = 0;
    return (h * 60 + Number(m[2]) + Number(m[3] ?? 0) / 60) * MIN;
  }
  m = s.match(/\b([01]\d|2[0-3])([0-5]\d)\s*(hours|hrs|h)\b/i);
  if (m) return (Number(m[1]) * 60 + Number(m[2])) * MIN;
  return null;
}

function parseDate(s, fallbackYear) {
  const m = s.toLowerCase().match(new RegExp(`\\b(${MONTHS.join("|")})\\b(?:\\s+(\\d{1,2})(?:st|nd|rd|th)?)?(?:,?\\s+(\\d{4}))?`));
  if (!m) return null;
  const month = MONTHS.indexOf(m[1]);
  const year = m[3] ? Number(m[3]) : fallbackYear;
  return { t: new Date(year, month, m[2] ? Number(m[2]) : 1).getTime(), dayKnown: !!m[2] };
}

export function eventTime(e) {
  const d = dayStart(e.date);
  if (d === null) return null;
  const clock = e.time ? parseClock(e.time) : null;
  return d + (clock ?? 12 * 60 * MIN);
}

function claimTime(text, e) {
  if (!text) return { t: null };
  const year = e.date ? Number(e.date.slice(0, 4)) : new Date().getFullYear();
  const date = parseDate(text, year);
  const clock = parseClock(text);
  const base = date?.t ?? dayStart(e.date);
  if (base === null) return { t: null };
  if (!date && clock === null) return { t: null };
  const t = base + (clock ?? (date ? 12 * 60 * MIN : 0));
  return { t, vague: VAGUE.test(text) || (date && !date.dayKnown) };
}

function fmtDelta(ms, dayScale) {
  const sign = ms > 0 ? "+" : "−";
  const a = Math.abs(ms);
  if (dayScale || a >= 1440 * MIN) return `${sign}${Math.round(a / (1440 * MIN))}d`;
  if (a >= 60 * MIN) return `${sign}${Math.floor(a / (60 * MIN))}h ${Math.round((a % (60 * MIN)) / MIN)}m`;
  return `${sign}${Math.round(a / MIN)} min`;
}

// ---------------------------------------------------------------------------

// Fold this event into another one (a duplicate). The other event keeps both
// sets of citations; this one is removed with a pointer to where it went.
function MergeControl({ e }) {
  const ctx = useCase();
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState("");
  const [why, setWhy] = useState("");
  const { busy, error, run } = useAction();
  const others = ctx.events.filter((x) => x.id !== e.id).sort((a, b) => `${a.date} ${a.time || "99"}`.localeCompare(`${b.date} ${b.time || "99"}`));
  if (!others.length) return null;
  if (!open) return <button className="btn xs ghost" onClick={(x) => { x.stopPropagation(); setOpen(true); }} title="This event is a duplicate of another one"><Merge />Merge into…</button>;
  const go = () => run(async () => { await api.post(`/api/cases/${ctx.c.id}/events/merge`, { keepId: target, mergeId: e.id, reason: why }); setOpen(false); await ctx.reload(); });
  return (
    <div className="mini-form" onClick={(x) => x.stopPropagation()} style={{ flexBasis: "100%" }}>
      <select value={target} onChange={(x) => setTarget(x.target.value)} autoFocus>
        <option value="">Merge this event into…</option>
        {others.map((x) => <option key={x.id} value={x.id}>{x.date || "undated"} {x.time || "--:--"} · {x.title.slice(0, 80)}</option>)}
      </select>
      <input value={why} onChange={(x) => setWhy(x.target.value)} placeholder="Reason (optional; defaults to “duplicate of …”)" />
      <div className="btn-row"><button className="btn sm primary" disabled={busy || !target} onClick={go}>Merge</button><button className="btn sm" onClick={() => setOpen(false)}>Cancel</button><span className="faint tiny">The other event keeps both sets of citations. Recoverable.</span></div>
      <ErrorNote error={error} />
    </div>
  );
}

function EventDetail({ e, onClose }) {
  const ctx = useCase();
  const [note, setNote] = useState(e.note);
  const [editing, setEditing] = useState(false);
  const { busy, error, run } = useAction();
  const patch = (body) => run(async () => { await api.patch(`/api/events/${e.id}`, body); setEditing(false); await ctx.reload(); });
  const claimed = e.supports.map((s) => s.claimedTime).filter(Boolean);
  const differing = new Set(claimed).size > 1;
  return (
    <>
      <div className="row" style={{ alignItems: "flex-start" }}>
        <div className="grow">
          <div className="eyebrow">{e.date || "Undated"} · {e.time || "time unknown"}</div>
          <h3 className="serif" style={{ fontSize: 18, fontWeight: 450, marginTop: 4 }}>{e.title}</h3>
        </div>
        {onClose && <button className="icon-btn sm" onClick={onClose} aria-label="Close"><X /></button>}
      </div>
      <StaleNote item={e} collection="events" compact />
      <div className="row wrap" style={{ margin: "10px 0" }}>
        <Pill value={e.state} />
        <span className="muted small">{e.supports.length} source{e.supports.length === 1 ? "" : "s"}</span>
      </div>
      <div style={{ margin: "0 0 10px" }}><Byline item={e} collection="events" />
      </div>
      {(e.location || e.actors?.length > 0) && <p className="muted small">{[e.location, e.actors?.join(", ")].filter(Boolean).join(" · ")}</p>}
      <ul className="claims">
        {e.supports.map((s, i) => (
          <li key={i}><Cite id={s.passageId} compact />{s.claimedTime && <span className={`claimed ${differing ? "differs" : ""}`}>“{s.claimedTime}”</span>}</li>
        ))}
      </ul>
      {differing && e.state !== "disputed" && <p className="small t-warn" style={{ marginBottom: 8 }}>Sources state different times. Consider marking this disputed.</p>}
      {editing ? (
        <div className="mini-form">
          <textarea rows={2} value={note} onChange={(x) => setNote(x.target.value)} placeholder="Reviewer note" />
          <div className="btn-row"><button className="btn sm primary" disabled={busy} onClick={() => patch({ note })}>Save note</button><button className="btn sm" onClick={() => setEditing(false)}>Cancel</button></div>
        </div>
      ) : e.note ? <p className="small" style={{ margin: "8px 0", padding: "8px 10px", background: "var(--surface-2)", borderRadius: 8 }}>{e.note}</p> : null}
      <div className="btn-row" style={{ marginTop: 8 }}>
        {["confirmed", "disputed", "unreviewed", "rejected"].filter((s) => s !== e.state).map((s) => (
          <button key={s} className="btn xs" disabled={busy} onClick={() => patch({ state: s })}>Mark {label(s).toLowerCase()}</button>
        ))}
        <button className="btn xs ghost" onClick={() => setEditing(true)}>Note</button>
        <HistoryButton id={e.id} title={`History: ${e.title}`} />
        <MergeControl e={e} />
        <RemoveControl collection="events" item={e} />
      </div>
      <ErrorNote error={error} />
    </>
  );
}

function ListView({ events }) {
  const byDate = events.reduce((m, e) => ((m[e.date || "Undated"] ||= []).push(e), m), {});
  return (
    <div className="content" style={{ maxWidth: 880 }}>
      {Object.entries(byDate).map(([d, list]) => (
        <section key={d} className="tl-day">
          <h2 className="tl-day-head">{d === "Undated" ? d : new Date(d + "T12:00:00").toLocaleDateString(undefined, { weekday: "long", year: "numeric", month: "long", day: "numeric" })}</h2>
          <ol className="tl">
            {list.map((e) => (
              <li key={e.id} className={`tl-ev ev-${e.state}`}>
                <div className="tl-time">{e.time || "—:—"}</div>
                <div className="tl-dot" aria-hidden />
                <div className="tl-card"><EventDetail e={e} /></div>
              </li>
            ))}
          </ol>
        </section>
      ))}
      {!events.length && <p className="muted">No events yet. Run “Extract” on a source in Evidence.</p>}
    </div>
  );
}

const EV_W = 190;
const EV_H = 66;
const LANE_H = 64;
const LEFT = 250;

function CanvasView({ events }) {
  const ctx = useCase();
  const vp = useRef(null);
  const [sel, setSel] = useState(null);
  const [zoom, setZoom] = useState(null);
  const pan = useRef(null);

  const model = useMemo(() => {
    const placed = [];
    const untimed = [];
    for (const e of events) {
      let t = eventTime(e);
      let derived = false;
      if (t !== null && !e.time) {
        const c = e.supports.map((s) => claimTime(s.claimedTime, e)).find((x) => x.t !== null);
        if (c) { t = c.t; derived = true; }
      }
      if (t === null) untimed.push(e); else placed.push({ e, t, derived });
    }
    const claims = [];
    for (const { e, t } of placed) {
      for (const s of e.supports) {
        const p = ctx.byPassage[s.passageId];
        if (!p) continue;
        const c = claimTime(s.claimedTime, e);
        claims.push({ e, et: t, s, sourceId: p.sourceId, t: c.t, vague: c.vague, unplaced: c.t === null });
      }
    }
    const times = [...placed.map((x) => x.t), ...claims.filter((c) => c.t !== null).map((c) => c.t)];
    const t0 = Math.min(...times);
    const t1 = Math.max(...times);
    const daySpan = (t1 - t0) / (1440 * MIN);
    const dayScale = daySpan > 2;
    const unit = dayScale ? 1440 * MIN : MIN;
    const laneIds = [];
    for (const c of claims) if (!laneIds.includes(c.sourceId)) laneIds.push(c.sourceId);
    return { placed, untimed, claims, t0, t1, dayScale, unit, laneIds };
  }, [events, ctx.byPassage]);

  const { placed, claims, t0, t1, dayScale, unit, laneIds } = model;
  const spanUnits = Math.max(1, (t1 - t0) / unit);
  // Rows needed to lay out every event card without overlap at a given scale.
  const rowsAt = (scale) => {
    const ends = [];
    for (const t of placed.map((p) => p.t).sort((a, b) => a - b)) {
      const left = ((t - t0) / unit) * scale - 14;
      const r = ends.findIndex((end) => end < left - 10);
      if (r === -1) ends.push(left + EV_W); else ends[r] = left + EV_W;
    }
    return ends.length;
  };
  // Fit the span to the window, then widen until cards need at most four rows.
  const fitPx = () => {
    const w = (vp.current?.clientWidth ?? 1200) - LEFT - 260;
    const max = dayScale ? 60 : 40;
    let scale = Math.max(dayScale ? 2 : 3, Math.min(max, w / spanUnits));
    while (rowsAt(scale) > 4 && scale < (dayScale ? max : 24)) scale *= 1.2;
    return Math.min(scale, max);
  };
  useEffect(() => { setZoom(fitPx()); }, [model]); // eslint-disable-line react-hooks/exhaustive-deps
  const px = zoom ?? 6;
  const x = (t) => LEFT + ((t - t0) / unit) * px;

  // Pack event cards into rows so none overlap.
  const rows = [];
  const cards = placed.slice().sort((a, b) => a.t - b.t).map((p) => {
    const left = x(p.t) - 14;
    let r = rows.findIndex((end) => end < left - 10);
    if (r === -1) { rows.push(0); r = rows.length - 1; }
    rows[r] = left + EV_W;
    return { ...p, left, row: r };
  });
  const bandTop = 34 + 40;
  const bandH = rows.length * (EV_H + 14);
  const laneTop = bandTop + bandH + 60;
  const laneY = (sid) => laneTop + laneIds.indexOf(sid) * LANE_H;
  const width = x(t1) + 320;
  const height = laneTop + laneIds.length * LANE_H + 40;

  // Axis ticks.
  const steps = dayScale ? [1, 2, 7, 14, 30, 61] : [1, 2, 5, 10, 15, 30, 60, 120, 240];
  const step = steps.find((s) => s * px >= 84) ?? steps.at(-1);
  const ticks = [];
  if (dayScale) {
    const start = new Date(t0); start.setHours(0, 0, 0, 0);
    for (let t = start.getTime(); t <= t1 + unit; t += step * unit) {
      const d = new Date(t);
      ticks.push({ t, label: d.toLocaleDateString(undefined, { month: "short", day: "numeric" }), major: d.getDate() <= step });
    }
  } else {
    const base = new Date(t0); base.setHours(0, 0, 0, 0);
    const startMin = Math.floor((t0 - base.getTime()) / MIN / step) * step;
    for (let m = startMin; base.getTime() + m * MIN <= t1 + step * MIN; m += step) {
      const t = base.getTime() + m * MIN;
      const d = new Date(t);
      ticks.push({ t, label: d.toTimeString().slice(0, 5), major: d.getMinutes() === 0 });
    }
  }

  const tol = dayScale ? 1440 * MIN : 2 * MIN;
  const startPan = (e) => {
    if (e.button !== 0 || e.target.closest("button,a,.tlc-detail")) return;
    pan.current = { sx: e.clientX, sy: e.clientY, l: vp.current.scrollLeft, t: vp.current.scrollTop };
    vp.current.classList.add("panning");
  };
  useEffect(() => {
    const move = (e) => { const p = pan.current; if (!p) return; vp.current.scrollLeft = p.l - (e.clientX - p.sx); vp.current.scrollTop = p.t - (e.clientY - p.sy); };
    const up = () => { pan.current = null; vp.current?.classList.remove("panning"); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    const el = vp.current;
    const wheel = (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      setZoom((z) => Math.max(1, Math.min(120, (z ?? 6) * Math.exp(-e.deltaY * 0.004))));
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); el.removeEventListener("wheel", wheel); };
  }, []);

  const selEvent = sel && events.find((e) => e.id === sel);

  return (
    <div className="fill-col" style={{ position: "relative" }}>
      <div className="grow-area">
        <div className="tlc-viewport" ref={vp} onPointerDown={startPan}>
          <div className="tlc-world" style={{ width, height }}>
            <div className="tlc-axis" style={{ width }}>
              {ticks.map((tk) => <div key={tk.t} className={`tlc-tick ${tk.major ? "major" : ""}`} style={{ left: x(tk.t) }}>{tk.label}</div>)}
            </div>
            {ticks.map((tk) => <div key={`g${tk.t}`} className={`tlc-grid ${tk.major ? "major" : ""}`} style={{ left: x(tk.t), top: 34, height: height - 34 }} />)}
            <div className="tlc-band" style={{ top: bandTop - 26, left: 16 }}>Events · reviewer time</div>
            <div className="tlc-band" style={{ top: laneTop - 46, left: 16 }}>Time as each source states it</div>

            <svg className="tlc-svg" width={width} height={height} aria-hidden>
              {cards.map((c) => <line key={c.e.id} x1={x(c.t)} x2={x(c.t)} y1={bandTop + c.row * (EV_H + 14) + EV_H} y2={laneTop - 20} stroke="var(--line-strong)" strokeDasharray="2 4" />)}
              {claims.map((cl, i) => {
                const card = cards.find((c) => c.e.id === cl.e.id);
                if (!card) return null;
                const cx = cl.t === null ? x(cl.et) : x(cl.t);
                const off = cl.t !== null && Math.abs(cl.t - cl.et) > tol;
                const y0 = laneTop - 20;
                const y1 = laneY(cl.sourceId);
                const ex = x(cl.et);
                const active = sel === cl.e.id;
                return <path key={i} d={`M${ex},${y0} C${ex},${(y0 + y1) / 2} ${cx},${(y0 + y1) / 2} ${cx},${y1}`} fill="none" stroke={off ? "var(--bad)" : "var(--ink-2)"} strokeOpacity={active ? 0.9 : off ? 0.55 : 0.25} strokeWidth={active ? 2 : 1.3} />;
              })}
            </svg>

            {laneIds.map((sid) => {
              const s = ctx.bySource[sid];
              return (
                <div key={sid} className="tlc-lane" style={{ top: laneY(sid), width }}>
                  <button className="tlc-lane-label" onClick={() => ctx.openSource(sid)} title={s?.name}><SourceIcon kind={s?.kind} name={s?.name} /><span>{shortName(s)}</span></button>
                </div>
              );
            })}

            {claims.map((cl, i) => {
              const off = cl.t !== null && Math.abs(cl.t - cl.et) > tol;
              const cx = cl.t === null ? x(cl.et) : x(cl.t);
              const text = cl.s.claimedTime || "no time stated";
              const cls = cl.unplaced ? "vague" : off ? "off" : cl.vague ? "vague" : "";
              return (
                <div key={i} className={`tlc-claim ${cls}`} style={{ left: cx, top: laneY(cl.sourceId) }}>
                  <button onClick={() => ctx.openPassage(cl.s.passageId)} title={`${cl.e.title}: ${ctx.byPassage[cl.s.passageId]?.text ?? ""}`} aria-label={`Open passage: ${text}`} />
                  {(sel === cl.e.id || off || !sel) && <span>{text.length > 44 ? `${text.slice(0, 42)}…` : text}{off ? ` (${fmtDelta(cl.t - cl.et, dayScale)})` : ""}{cl.unplaced && cl.s.claimedTime ? " · not placeable" : ""}</span>}
                </div>
              );
            })}

            {cards.map((c) => (
              <button key={c.e.id} className={`tlc-ev ${c.e.state} ${sel === c.e.id ? "sel" : ""}`} style={{ left: c.left, top: bandTop + c.row * (EV_H + 14) }} onClick={() => setSel(sel === c.e.id ? null : c.e.id)}>
                <div className="t"><span className="dot" />{dayScale ? `${new Date(c.t).toLocaleDateString(undefined, { month: "short", day: "numeric" })}${c.e.time ? ` · ${c.e.time}` : ""}` : `${c.derived ? "~" : ""}${new Date(c.t).toTimeString().slice(0, 5)}`}{c.e.state === "disputed" ? " · disputed" : ""}</div>
                <div className="title">{c.e.title.length > 62 ? `${c.e.title.slice(0, 60)}…` : c.e.title}</div>
              </button>
            ))}
          </div>
        </div>
        {selEvent && <div className="tlc-detail"><EventDetail e={selEvent} onClose={() => setSel(null)} /></div>}
        {model.untimed.length > 0 && !selEvent && (
          <div className="tlc-detail" style={{ top: "auto", bottom: 16, width: 300 }}>
            <div className="eyebrow">Not placed ({model.untimed.length})</div>
            <ul className="claims">{model.untimed.map((e) => <li key={e.id}><button className="link plain" onClick={() => setSel(e.id)}>{e.title}</button></li>)}</ul>
          </div>
        )}
        <div className="board-ui glass" style={{ right: 16, bottom: 16, display: selEvent || model.untimed.length ? "none" : "flex" }}>
          <div className="glass-group">
            <button className="btn sm" onClick={() => setZoom((z) => Math.max(1, z / 1.3))} aria-label="Zoom out"><Minus /></button>
            <button className="btn sm" onClick={() => setZoom(fitPx())} aria-label="Fit"><Maximize /></button>
            <button className="btn sm" onClick={() => setZoom((z) => Math.min(120, z * 1.3))} aria-label="Zoom in"><Plus /></button>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function Timeline() {
  const ctx = useCase();
  const [mode, setMode] = useState(() => localStorage.getItem("nyaya.timeline") || "canvas");
  const [hideRejected, setHide] = useState(true);
  const [onlyDisputed, setOnlyDisputed] = useState(false);
  useEffect(() => localStorage.setItem("nyaya.timeline", mode), [mode]);
  const events = ctx.events
    .filter((e) => (!hideRejected || e.state !== "rejected") && (!onlyDisputed || e.state === "disputed"))
    .sort((a, b) => `${a.date} ${a.time || "99:99"}`.localeCompare(`${b.date} ${b.time || "99:99"}`));

  return (
    <div className="fill-col">
      <div className="view-head">
        <div>
          <h1>Timeline</h1>
          <div className="sub">Each event shows the time as every source states it. Conflicting accounts stay visible.</div>
        </div>
        <div className="ml-auto row wrap" style={{ gap: 14 }}>
          {mode === "canvas" && (
            <div className="tlc-legend">
              <span><i />Agrees</span><span><i className="off" />Differs from event time</span><span><i className="vague" />Approximate or not placeable</span>
            </div>
          )}
          <label className="toggle"><input type="checkbox" checked={onlyDisputed} onChange={(e) => setOnlyDisputed(e.target.checked)} />Disputed only</label>
          <label className="toggle"><input type="checkbox" checked={hideRejected} onChange={(e) => setHide(e.target.checked)} />Hide rejected</label>
          <RemovedButton collection="events" />
          <Seg value={mode} onChange={setMode} options={[["canvas", "Canvas", undefined, ChartGantt], ["list", "List", undefined, List]]} />
          <a className="btn sm" href={`#/case/${ctx.c.id}/board`}><Waypoints />Board</a>
        </div>
      </div>
      <div className="grow-area" style={{ overflow: mode === "list" ? "auto" : "hidden" }}>
        {mode === "list" || !events.length ? <ListView events={events} /> : <CanvasView events={events} />}
      </div>
    </div>
  );
}
