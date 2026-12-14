import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChartGantt, ExternalLink, Layers, LayoutGrid, Maximize, Minus, Plus, StickyNote, Trash2, TriangleAlert, UserRound, X,
} from "lucide-react";
import { api, getIdentity } from "../api.js";
import { Byline, Cite, ErrorNote, Pill, Quote, SourceIcon, initials, label, shortName, useAction, useCase } from "../ui.jsx";

// Investigation board: people, events, sources and conflicts pinned to a
// board and joined by thread. Every derived thread comes from the case model
// (event actors, event sources, conflicts). Reviewers can add their own
// threads and sticky notes; those are saved with the case and audited.

const W = { event: 210, person: 132, source: 188, conflict: 156, note: 184 };
const H = { event: 120, person: 170, source: 100, conflict: 80, note: 130 };
const TINTS = ["#6f6a5f", "#5d6670", "#6c5f58", "#5f6a5e", "#6a5d6b", "#5b6466", "#72665a"];

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
const tilt = (id, max) => ((hash(id) % 1000) / 1000 - 0.5) * 2 * max;
const evKey = (e) => `${e.date || "9999"} ${e.time || "99:99"}`;
const isPersonName = (s) => s && !/^(nyaya|riverbend|client|defendant|court|da intake)/i.test(s) && !/production|records|evidence|room|dispatch/i.test(s);

function buildGraph(ctx) {
  const nodes = new Map();
  const edges = [];
  const add = (n) => (nodes.has(n.id) ? nodes.get(n.id) : (nodes.set(n.id, n), n));
  const edge = (from, to, kind, extra = {}) => {
    const id = `${kind}:${from}:${to}`;
    if (from === to || edges.some((x) => x.id === id)) return;
    edges.push({ id, from, to, kind, ...extra });
  };
  const events = ctx.events.filter((e) => e.state !== "rejected").sort((a, b) => evKey(a).localeCompare(evKey(b)));

  for (const e of events) {
    add({ id: `ev:${e.id}`, type: "event", ref: e });
    for (const name of e.actors ?? []) {
      add({ id: `p:${name}`, type: "person", name });
      edge(`p:${name}`, `ev:${e.id}`, "involve");
    }
    for (const s of e.supports) {
      const p = ctx.byPassage[s.passageId];
      if (!p) continue;
      add({ id: `src:${p.sourceId}`, type: "source", ref: ctx.bySource[p.sourceId] });
      edge(`ev:${e.id}`, `src:${p.sourceId}`, "cites", { claimed: s.claimedTime, passageId: s.passageId });
    }
  }
  for (const a of ctx.assertions) {
    if (a.status === "rejected" || !isPersonName(a.attributedTo)) continue;
    for (const pid of a.support) {
      const p = ctx.byPassage[pid];
      if (!p) continue;
      add({ id: `p:${a.attributedTo}`, type: "person", name: a.attributedTo });
      add({ id: `src:${p.sourceId}`, type: "source", ref: ctx.bySource[p.sourceId] });
      edge(`p:${a.attributedTo}`, `src:${p.sourceId}`, "said");
    }
  }
  for (const s of ctx.sources) {
    if (nodes.has(`p:${s.custodian}`)) {
      add({ id: `src:${s.id}`, type: "source", ref: s });
      edge(`p:${s.custodian}`, `src:${s.id}`, "said");
    }
  }
  // Unreviewed minor differences stay off the board (they are listed under
  // Contradictions); a person can promote one by reviewing it.
  for (const x of ctx.contradictions.filter((c) => !(c.minor && c.disposition === "open"))) {
    if (x.disposition === "not_a_conflict") continue;
    const pa = ctx.byPassage[x.a];
    const pb = ctx.byPassage[x.b];
    if (!pa || !pb) continue;
    add({ id: `cx:${x.id}`, type: "conflict", ref: x });
    for (const p of [pa, pb]) {
      add({ id: `src:${p.sourceId}`, type: "source", ref: ctx.bySource[p.sourceId] });
      edge(`cx:${x.id}`, `src:${p.sourceId}`, "conflict");
    }
  }
  // Sources nothing points at yet still belong on the board: they are the
  // unexamined pile. Exact duplicates are left off.
  for (const s of ctx.sources) if (s.status !== "duplicate") add({ id: `src:${s.id}`, type: "source", ref: s, loose: !edges.some((x) => x.to === `src:${s.id}`) });
  return { nodes, edges, events };
}

function autoLayout(graph) {
  const pos = {};
  const { nodes, edges, events } = graph;
  events.forEach((e, i) => { pos[`ev:${e.id}`] = { x: i * 250, y: i % 2 ? 40 : -10 }; });
  const neighbours = (id) => edges.filter((x) => x.from === id || x.to === id).map((x) => (x.from === id ? x.to : x.from));
  const avgX = (ids, fallback) => { const xs = ids.map((n) => pos[n]?.x).filter((v) => v !== undefined); return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : fallback; };
  const row = (type, y, gap, filter = () => true, start = 0) => {
    const list = [...nodes.values()].filter((n) => n.type === type && filter(n)).map((n) => ({ n, want: avgX(neighbours(n.id), start) }));
    list.sort((a, b) => a.want - b.want);
    let last = -Infinity;
    const placed = list.map(({ n, want }) => { const x = Math.max(want, last + gap); last = x; return { n, x, want }; });
    const shift = placed.length ? (placed.reduce((s, p) => s + p.want, 0) - placed.reduce((s, p) => s + p.x, 0)) / placed.length : 0;
    placed.forEach(({ n, x }, i) => { pos[n.id] = { x: x + shift, y: y + (i % 2 ? 26 : 0) }; });
  };
  row("person", -330, 165);
  row("source", 330, 222, (n) => !n.loose);
  row("conflict", 610, 190);
  const maxX = Math.max(0, ...Object.values(pos).map((p) => p.x));
  [...nodes.values()].filter((n) => n.loose).forEach((n, i) => { pos[n.id] = { x: maxX + 320 + (i % 2) * 222, y: -200 + Math.floor(i / 2) * 190 }; });
  return pos;
}

function threadPath(a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dist = Math.hypot(dx, dy);
  const sag = Math.min(150, Math.max(18, dist * 0.17));
  const c = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 + sag };
  return { d: `M${a.x},${a.y} Q${c.x},${c.y} ${b.x},${b.y}`, mid: { x: 0.25 * a.x + 0.5 * c.x + 0.25 * b.x, y: 0.25 * a.y + 0.5 * c.y + 0.25 * b.y } };
}

const THREAD = {
  involve: { stroke: "#cfc2a8", width: 1.5, opacity: 0.5 },
  cites: { stroke: "#a8987a", width: 1.2, opacity: 0.45 },
  said: { stroke: "#cfc2a8", width: 1.4, opacity: 0.5, dash: "5 5" },
  conflict: { stroke: "#d2453a", width: 2.2, opacity: 0.95, shadow: true },
  user: { stroke: "#e2574a", width: 2.4, opacity: 1, shadow: true },
};

function nodeTitle(n, ctx) {
  if (n.type === "event") return n.ref.title;
  if (n.type === "person") return n.name;
  if (n.type === "source") return n.ref?.name ?? "Source";
  if (n.type === "conflict") return label(n.ref.category);
  if (n.type === "note") return n.ref.text?.slice(0, 40) || "Note";
  return n.id;
}

function Card({ n, ctx, stats }) {
  if (n.type === "event") {
    const e = n.ref;
    return (
      <div className="bnode-card">
        <div className="time"><span>{e.time || "time ?"}{e.date ? ` · ${new Date(e.date + "T12:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" })}` : ""}</span>{e.state === "disputed" && <span className="flag">Disputed</span>}{e.state === "confirmed" && <span className="flag" style={{ color: "#4c7a5a" }}>Confirmed</span>}</div>
        <div className="title">{e.title}</div>
        <div className="foot">{e.location || `${e.supports.length} source${e.supports.length === 1 ? "" : "s"}`}</div>
      </div>
    );
  }
  if (n.type === "person") {
    const unknown = /unidentified|unknown/i.test(n.name);
    const role = /^officer/i.test(n.name) ? "Officer" : unknown ? "Unidentified" : null;
    return (
      <div className="bnode-card">
        <div className={`photo ${unknown ? "unknown" : ""}`} style={{ "--tint": TINTS[hash(n.name) % TINTS.length] }}>
          <UserRound aria-hidden />
          <b>{unknown ? "?" : initials(n.name)}</b>
        </div>
        <div className="name">{n.name.replace(/^Officer\s+/i, "")}</div>
        <div className="role">{role ? `${role} · ` : ""}{stats.events} event{stats.events === 1 ? "" : "s"}</div>
      </div>
    );
  }
  if (n.type === "source") {
    const s = n.ref;
    return (
      <div className="bnode-card">
        <div className="kind"><SourceIcon kind={s.kind} name={s.name} />{label(s.kind)}</div>
        <div className="name">{shortName(s)}</div>
        <div className="cust">{s.custodian}</div>
        {s.status !== "processed" && <div className="stamp">{label(s.status)}</div>}
      </div>
    );
  }
  if (n.type === "conflict") {
    return (
      <div className="bnode-card">
        <div className="lbl"><TriangleAlert aria-hidden />{n.ref.disposition === "open" ? "Open conflict" : label(n.ref.disposition)}</div>
        <div className="txt">{label(n.ref.category)}</div>
      </div>
    );
  }
  return (
    <div className="bnode-card">
      <div className={`txt ${n.ref.text ? "" : "placeholder"}`}>{n.ref.text || "Empty note"}</div>
      <div className="by">{n.ref.proposedBy ? `Nyaya · approved by ${n.ref.by}` : n.ref.by}</div>
    </div>
  );
}

const PIN = { person: "", event: "brass", source: "steel", conflict: "brass", note: "" };

export default function Board() {
  const ctx = useCase();
  const saved = ctx.c.board ?? { positions: {}, notes: [], links: [] };
  const [notes, setNotes] = useState(saved.notes ?? []);
  const [links, setLinks] = useState(saved.links ?? []);
  const graph = useMemo(() => buildGraph(ctx), [ctx]);
  const [positions, setPositions] = useState(() => ({ ...autoLayout(graph), ...saved.positions }));
  const [view, setView] = useState({ x: 0, y: 0, k: 0.7 });
  const [sel, setSel] = useState(null);
  const [layers, setLayers] = useState({ person: true, event: true, source: true, conflict: true, note: true, derived: true });
  const [drag, setDrag] = useState(null);
  const [linking, setLinking] = useState(null);
  const [hoverTarget, setHoverTarget] = useState(null);
  const [legendOpen, setLegendOpen] = useState(() => window.innerHeight > 760);
  const boardRef = useRef(null);
  const gesture = useRef(null);
  const dirty = useRef(false);
  const [tick, setTick] = useState(0);
  const { error, run } = useAction();

  // All nodes, including notes.
  const allNodes = useMemo(() => {
    const m = new Map(graph.nodes);
    for (const nt of notes) m.set(`note:${nt.id}`, { id: `note:${nt.id}`, type: "note", ref: nt });
    return m;
  }, [graph, notes]);

  const visible = (n) => n && layers[n.type];
  const allEdges = useMemo(() => [
    ...(layers.derived ? graph.edges : graph.edges.filter((e) => e.kind === "conflict")),
    ...links.map((l) => ({ id: `user:${l.id}`, from: l.from, to: l.to, kind: "user", label: l.label, link: l })),
  ].filter((e) => visible(allNodes.get(e.from)) && visible(allNodes.get(e.to))), [graph, links, layers, allNodes]); // eslint-disable-line react-hooks/exhaustive-deps

  const stats = useMemo(() => {
    const out = {};
    for (const e of graph.edges) if (e.kind === "involve") out[e.from] = { events: (out[e.from]?.events ?? 0) + 1 };
    return out;
  }, [graph]);

  // Persist board changes (debounced).
  useEffect(() => {
    if (!dirty.current) return undefined;
    const t = setTimeout(() => {
      dirty.current = false;
      run(() => api.put(`/api/cases/${ctx.c.id}/board`, { positions, notes, links }));
    }, 600);
    return () => clearTimeout(t);
  }, [tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const touch = () => { dirty.current = true; setTick((t) => t + 1); };

  // Cards that appear after the board was laid out (new events, sources or
  // conflicts) get a default position.
  useEffect(() => {
    const missing = [...graph.nodes.keys()].filter((id) => !positions[id]);
    if (!missing.length) return;
    const auto = autoLayout(graph);
    setPositions((p) => ({ ...p, ...Object.fromEntries(missing.map((id) => [id, auto[id]])) }));
  }, [graph]); // eslint-disable-line react-hooks/exhaustive-deps

  const toWorld = useCallback((cx, cy) => {
    const r = boardRef.current.getBoundingClientRect();
    return { x: (cx - r.left - view.x) / view.k, y: (cy - r.top - view.y) / view.k };
  }, [view]);

  const fit = useCallback((ids) => {
    const el = boardRef.current;
    if (!el) return;
    const list = (ids ?? [...allNodes.keys()]).filter((id) => positions[id] && visible(allNodes.get(id)));
    if (!list.length) return;
    let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
    for (const id of list) {
      const t = allNodes.get(id).type;
      const p = positions[id];
      x0 = Math.min(x0, p.x - W[t] / 2); x1 = Math.max(x1, p.x + W[t] / 2);
      y0 = Math.min(y0, p.y - 10); y1 = Math.max(y1, p.y + H[t]);
    }
    const r = el.getBoundingClientRect();
    const pad = 70;
    const k = Math.min(1.1, Math.max(0.1, Math.min((r.width - pad * 2) / (x1 - x0), (r.height - pad * 2 - 40) / (y1 - y0))));
    setView({ k, x: (r.width - (x1 - x0) * k) / 2 - x0 * k, y: (r.height - (y1 - y0) * k) / 2 - y0 * k + 20 });
  }, [allNodes, positions, layers]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { fit(); const t = setTimeout(() => fit(), 50); return () => clearTimeout(t); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Wheel zoom around the cursor (non-passive so the page doesn't scroll).
  useEffect(() => {
    const el = boardRef.current;
    const on = (e) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const mx = e.clientX - r.left;
      const my = e.clientY - r.top;
      setView((v) => {
        const k = Math.min(2.2, Math.max(0.1, v.k * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0016))));
        return { k, x: mx - (mx - v.x) * (k / v.k), y: my - (my - v.y) * (k / v.k) };
      });
    };
    el.addEventListener("wheel", on, { passive: false });
    return () => el.removeEventListener("wheel", on);
  }, []);

  const zoomBy = (f) => {
    const r = boardRef.current.getBoundingClientRect();
    setView((v) => { const k = Math.min(2.2, Math.max(0.1, v.k * f)); return { k, x: r.width / 2 - (r.width / 2 - v.x) * (k / v.k), y: r.height / 2 - (r.height / 2 - v.y) * (k / v.k) }; });
  };

  // Pointer gestures: pan the board, drag a card, or pull a thread.
  useEffect(() => {
    const move = (e) => {
      const g = gesture.current;
      if (!g) return;
      if (g.mode === "pan") setView((v) => ({ ...v, x: g.vx + e.clientX - g.sx, y: g.vy + e.clientY - g.sy }));
      if (g.mode === "drag") {
        const dx = (e.clientX - g.sx) / g.k;
        const dy = (e.clientY - g.sy) / g.k;
        if (!g.moved && Math.hypot(dx, dy) < 3) return;
        g.moved = true;
        setDrag(g.id);
        setPositions((p) => ({ ...p, [g.id]: { x: g.ox + dx, y: g.oy + dy } }));
      }
      if (g.mode === "link") {
        const r = boardRef.current.getBoundingClientRect();
        setLinking({ from: g.from, x: (e.clientX - r.left - g.vx) / g.k, y: (e.clientY - r.top - g.vy) / g.k });
        const t = document.elementFromPoint(e.clientX, e.clientY)?.closest("[data-node]")?.dataset.node;
        setHoverTarget(t && t !== g.from ? t : null);
      }
    };
    const up = (e) => {
      const g = gesture.current;
      gesture.current = null;
      if (!g) return;
      boardRef.current?.classList.remove("panning");
      if (g.mode === "pan" && Math.hypot(e.clientX - g.sx, e.clientY - g.sy) < 3) setSel(null);
      if (g.mode === "drag") {
        setDrag(null);
        if (g.moved) touch(); else setSel({ kind: "node", id: g.id });
      }
      if (g.mode === "link") {
        const t = document.elementFromPoint(e.clientX, e.clientY)?.closest("[data-node]")?.dataset.node;
        setLinking(null);
        setHoverTarget(null);
        if (t && t !== g.from) {
          const id = Math.random().toString(36).slice(2, 10);
          setLinks((ls) => [...ls, { id, from: g.from, to: t, label: "", by: getIdentity().name }]);
          setSel({ kind: "link", id });
          touch();
        }
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
  }, []);

  const startPan = (e) => {
    if (e.button !== 0) return;
    gesture.current = { mode: "pan", sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y };
    boardRef.current.classList.add("panning");
  };
  const startDrag = (e, id) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const p = positions[id];
    gesture.current = { mode: "drag", id, sx: e.clientX, sy: e.clientY, ox: p.x, oy: p.y, k: view.k, moved: false };
  };
  const startLink = (e, id) => {
    e.stopPropagation();
    e.preventDefault();
    gesture.current = { mode: "link", from: id, vx: view.x, vy: view.y, k: view.k };
  };

  const addNote = (at) => {
    const r = boardRef.current.getBoundingClientRect();
    const w = at ?? toWorld(r.left + r.width / 2, r.top + r.height / 2);
    const id = Math.random().toString(36).slice(2, 10);
    setNotes((ns) => [...ns, { id, text: "", color: "yellow", by: getIdentity().name }]);
    setPositions((p) => ({ ...p, [`note:${id}`]: { x: w.x, y: w.y - 40 } }));
    setLayers((l) => ({ ...l, note: true }));
    setSel({ kind: "node", id: `note:${id}`, focus: true });
    touch();
  };

  const arrange = () => {
    if (!confirm("Re-arrange the board? Cards you moved go back to the default layout. Notes and threads are kept.")) return;
    const auto = autoLayout(graph);
    setPositions((p) => ({ ...Object.fromEntries(Object.entries(p).filter(([k]) => k.startsWith("note:"))), ...auto }));
    touch();
    setTimeout(() => fit(), 0);
  };

  const removeSel = useCallback(() => {
    if (!sel) return;
    if (sel.kind === "link") { setLinks((ls) => ls.filter((l) => l.id !== sel.id)); touch(); setSel(null); }
    if (sel.kind === "node" && sel.id.startsWith("note:")) {
      const id = sel.id.slice(5);
      setNotes((ns) => ns.filter((n) => n.id !== id));
      setLinks((ls) => ls.filter((l) => l.from !== sel.id && l.to !== sel.id));
      touch();
      setSel(null);
    }
  }, [sel]);

  useEffect(() => {
    const on = (e) => {
      if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return;
      if (e.key === "Escape") setSel(null);
      if (e.key === "Delete" || e.key === "Backspace") removeSel();
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [removeSel]);

  // Focus: when a card is selected, everything not connected to it fades.
  const focusId = sel?.kind === "node" ? sel.id : sel?.kind === "link" ? null : null;
  const related = useMemo(() => {
    if (!focusId) return null;
    const s = new Set([focusId]);
    for (const e of allEdges) { if (e.from === focusId) s.add(e.to); if (e.to === focusId) s.add(e.from); }
    return s;
  }, [focusId, allEdges]);

  const nodeList = [...allNodes.values()].filter((n) => visible(n) && positions[n.id]);
  const empty = nodeList.length === 0;
  const selNode = sel?.kind === "node" ? allNodes.get(sel.id) : null;
  const selLink = sel?.kind === "link" ? links.find((l) => l.id === sel.id) : null;
  const counts = { person: 0, event: 0, source: 0, conflict: 0, note: 0 };
  for (const n of allNodes.values()) counts[n.type] += 1;

  return (
    <div className="board" ref={boardRef} onPointerDown={startPan} onDoubleClick={(e) => { if (!e.target.closest("[data-node]") && !e.target.closest(".board-ui,.inspector")) addNote(toWorld(e.clientX, e.clientY)); }}>
      <div className="board-world" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}>
        <svg className="board-svg" aria-hidden>
          {allEdges.map((e) => {
            const a = positions[e.from];
            const b = positions[e.to];
            if (!a || !b) return null;
            const st = THREAD[e.kind];
            const { d, mid } = threadPath(a, b);
            const dim = related && !(related.has(e.from) && related.has(e.to) && (e.from === focusId || e.to === focusId));
            const showLabel = e.kind === "user" ? !!e.label : e.kind === "cites" && related && !dim && e.claimed;
            const selected = sel?.kind === "link" && e.link?.id === sel.id;
            return (
              <g key={e.id} className={`thread-g ${dim ? "dim" : ""}`}>
                {st.shadow && <path d={d} className="thread" stroke="rgba(0,0,0,.45)" strokeWidth={st.width + 0.6} transform="translate(2.5 4)" />}
                <path d={d} className="thread" stroke={selected ? "#f2c57c" : st.stroke} strokeWidth={selected ? st.width + 1 : st.width} strokeOpacity={st.opacity} strokeDasharray={st.dash} />
                {e.kind === "user" && <path d={d} className="thread-hit" onPointerDown={(ev) => { ev.stopPropagation(); setSel({ kind: "link", id: e.link.id }); }} />}
                {showLabel && <text x={mid.x} y={mid.y + 4} textAnchor="middle" className={`thread-label ${e.kind === "user" ? "red" : ""}`}>{e.kind === "user" ? e.label : `“${e.claimed.length > 38 ? `${e.claimed.slice(0, 36)}…` : e.claimed}”`}</text>}
              </g>
            );
          })}
          {linking && positions[linking.from] && (
            <path d={threadPath(positions[linking.from], linking).d} className="thread" stroke="#e2574a" strokeWidth={2.4} strokeDasharray="6 5" />
          )}
        </svg>
        {nodeList.map((n) => {
          const p = positions[n.id];
          const w = W[n.type];
          const rot = n.type === "person" || n.type === "note" ? tilt(n.id, 2.6) : tilt(n.id, 1.2);
          const pinCls = n.type === "event" && n.ref.state === "disputed" ? "" : PIN[n.type];
          const classes = ["bnode", `bn-${n.type}`, n.type === "note" ? n.ref.color : "", sel?.id === n.id && sel.kind === "node" ? "sel" : "", drag === n.id ? "dragging" : "", related && !related.has(n.id) ? "dim" : "", hoverTarget === n.id ? "link-target" : ""].join(" ");
          return (
            <div key={n.id} data-node={n.id} className={classes} style={{ left: p.x - w / 2, top: p.y, transform: `rotate(${drag === n.id ? 0 : rot}deg)` }}
              onPointerDown={(e) => startDrag(e, n.id)}
              onDoubleClick={(e) => { e.stopPropagation(); if (n.type === "source") ctx.openSource(n.ref.id); }}
              title={n.type === "source" ? "Double-click to open the source" : undefined}>
              <span className={`pin ${pinCls}`} />
              <Card n={n} ctx={ctx} stats={stats[n.id] ?? { events: 0 }} />
              <span className="handle" title="Drag to another card to connect them with a thread" onPointerDown={(e) => startLink(e, n.id)} />
            </div>
          );
        })}
      </div>

      <div className="board-ui board-bar glass" onPointerDown={(e) => e.stopPropagation()}>
        <div className="glass-group">
          <button className="btn sm" onClick={() => addNote()}><StickyNote />Note</button>
          <button className="btn sm" onClick={arrange}><LayoutGrid />Arrange</button>
          <button className="btn sm" onClick={() => fit()}><Maximize />Fit</button>
          <span className="sep" />
          <a className="btn sm" href={`#/case/${ctx.c.id}/timeline`}><ChartGantt />Timeline view</a>
        </div>
      </div>

      <div className="board-ui board-legend glass" onPointerDown={(e) => e.stopPropagation()}>
        <button className="legend-toggle" onClick={() => setLegendOpen(!legendOpen)} aria-expanded={legendOpen}><Layers aria-hidden />Layers</button>
        {legendOpen && <>
        {[["person", "People"], ["event", "Events"], ["source", "Sources"], ["conflict", "Conflicts"], ["note", "Notes"]].map(([k, l]) => (
          <label key={k}><input type="checkbox" checked={layers[k]} onChange={(e) => setLayers({ ...layers, [k]: e.target.checked })} />{l} <span style={{ color: "#8f897e" }}>{counts[k]}</span></label>
        ))}
        <label><input type="checkbox" checked={layers.derived} onChange={(e) => setLayers({ ...layers, derived: e.target.checked })} />
          <svg viewBox="0 0 24 8"><path d="M1 2 Q12 9 23 2" stroke="#cfc2a8" strokeWidth="1.5" fill="none" /></svg>Record threads</label>
        <label style={{ cursor: "default" }}><svg viewBox="0 0 24 8"><path d="M1 2 Q12 9 23 2" stroke="#d2453a" strokeWidth="2" fill="none" /></svg>Conflict and your threads</label>
        </>}
      </div>

      <div className="board-ui board-zoom glass" onPointerDown={(e) => e.stopPropagation()}>
        <div className="glass-group">
          <button className="btn sm" onClick={() => zoomBy(1 / 1.2)} aria-label="Zoom out"><Minus /></button>
          <span className="z">{Math.round(view.k * 100)}%</span>
          <button className="btn sm" onClick={() => zoomBy(1.2)} aria-label="Zoom in"><Plus /></button>
        </div>
      </div>

      {!sel && !empty && <div className="board-hint glass">Drag to pan · scroll to zoom · pull the red knob onto another card to tie a thread · double-click the board for a note</div>}
      {empty && <div className="board-hint glass">Nothing to pin yet. Add evidence and extract events, or double-click to add a note.</div>}
      {error && <div className="board-ui" style={{ top: 64, left: 14 }}><ErrorNote error={`Board not saved: ${error}`} /></div>}

      {(selNode || selLink) && (
        <aside className="inspector" onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
          {selNode && <NodeInspector n={selNode} graph={graph} allNodes={allNodes} links={links} notes={notes} focus={sel.focus}
            setNotes={(f) => { setNotes(f); touch(); }} onDelete={removeSel} onClose={() => setSel(null)} onSelect={(id) => { setSel({ kind: "node", id }); }} />}
          {selLink && <LinkInspector l={selLink} allNodes={allNodes} ctx={ctx}
            onChange={(patch) => { setLinks((ls) => ls.map((x) => (x.id === selLink.id ? { ...x, ...patch } : x))); touch(); }}
            onDelete={removeSel} onClose={() => setSel(null)} />}
        </aside>
      )}
    </div>
  );
}

function Head({ eyebrow, title, onClose, children }) {
  return (
    <div className="inspector-head">
      <div>
        <div className="eyebrow">{eyebrow}</div>
        <h3>{title}</h3>
        {children}
      </div>
      <button className="icon-btn sm" onClick={onClose} aria-label="Close"><X /></button>
    </div>
  );
}

function Connected({ id, graph, allNodes, links, onSelect, ctx }) {
  const items = [
    ...graph.edges.filter((e) => e.from === id || e.to === id).map((e) => ({ other: e.from === id ? e.to : e.from, kind: e.kind })),
    ...links.filter((l) => l.from === id || l.to === id).map((l) => ({ other: l.from === id ? l.to : l.from, kind: "user", label: l.label })),
  ].filter((x) => allNodes.get(x.other));
  if (!items.length) return null;
  const KIND = { involve: "Involved", cites: "Source", said: "Statement", conflict: "Conflict", user: "Your thread" };
  return (
    <div>
      <h4>Threads ({items.length})</h4>
      <ul>
        {items.map((x, i) => (
          <li key={i} className="row" style={{ alignItems: "flex-start" }}>
            <span className="tiny muted" style={{ width: 70, flex: "none", paddingTop: 2 }}>{KIND[x.kind]}</span>
            <button className="link plain" onClick={() => onSelect(x.other)}>{nodeTitle(allNodes.get(x.other), ctx)}{x.label ? ` — ${x.label}` : ""}</button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function NodeInspector({ n, graph, allNodes, links, notes, setNotes, onDelete, onClose, onSelect, focus }) {
  const ctx = useCase();
  const { busy, error, run } = useAction();
  const common = { id: n.id, graph, allNodes, links, onSelect, ctx };
  if (n.type === "event") {
    const e = n.ref;
    const patch = (body) => run(async () => { await api.patch(`/api/events/${e.id}`, body); await ctx.reload(); });
    return (
      <>
        <Head eyebrow={`Event · ${e.date || "undated"} ${e.time || ""}`} title={e.title} onClose={onClose}>
          <div className="row wrap" style={{ marginTop: 8 }}><Pill value={e.state} /><Byline item={e} collection="events" /></div>
        </Head>
        <div className="inspector-body">
          {(e.location || e.actors?.length > 0) && <p className="muted">{[e.location, e.actors?.join(", ")].filter(Boolean).join(" · ")}</p>}
          <div>
            <h4>Time as each source states it</h4>
            <ul>{e.supports.map((s, i) => <li key={i}><Cite id={s.passageId} compact />{s.claimedTime && <div className="claimed" style={{ marginTop: 4 }}>“{s.claimedTime}”</div>}</li>)}</ul>
          </div>
          {e.note && <div><h4>Reviewer note</h4><p>{e.note}</p></div>}
          <div className="btn-row">
            {["confirmed", "disputed", "unreviewed"].filter((s) => s !== e.state).map((s) => <button key={s} className="btn xs" disabled={busy} onClick={() => patch({ state: s })}>Mark {label(s).toLowerCase()}</button>)}
          </div>
          <ErrorNote error={error} />
          <Connected {...common} />
        </div>
      </>
    );
  }
  if (n.type === "source") {
    const s = n.ref;
    return (
      <>
        <Head eyebrow={`Source · ${label(s.kind)}`} title={s.name} onClose={onClose}>
          <div className="row" style={{ marginTop: 8 }}><Pill value={s.status} /><span className="muted small">{s.passageCount} passages</span></div>
        </Head>
        <div className="inspector-body">
          <p className="muted">{s.custodian || "No custodian"} · {s.origin}</p>
          {s.error && <p className="small t-bad">{s.error}</p>}
          <div><button className="btn sm" onClick={() => ctx.openSource(s.id)}><ExternalLink />Open source</button></div>
          <Connected {...common} />
        </div>
      </>
    );
  }
  if (n.type === "person") {
    return (
      <>
        <Head eyebrow="Person" title={n.name} onClose={onClose} />
        <div className="inspector-body">
          <p className="small muted">Name as written in the sources. The same label may refer to different people (for example “Unidentified man”); the board does not resolve identity.</p>
          <Connected {...common} />
        </div>
      </>
    );
  }
  if (n.type === "conflict") {
    const x = n.ref;
    return (
      <>
        <Head eyebrow="Conflict" title={label(x.category)} onClose={onClose}>
          <div className="row" style={{ marginTop: 8 }}><Pill value={x.disposition} /></div>
        </Head>
        <div className="inspector-body">
          <p className="serif" style={{ fontSize: 15 }}>{x.description}</p>
          <div><Cite id={x.a} compact /><Quote id={x.a} /></div>
          <div><Cite id={x.b} compact /><Quote id={x.b} /></div>
          {x.rationale && <div><h4>Disposition</h4><p>{x.rationale} <span className="muted">— {x.reviewer}</span></p></div>}
          <div><a className="btn sm" href={`#/case/${ctx.c.id}/contradictions`}>Review in Contradictions</a></div>
        </div>
      </>
    );
  }
  const note = notes.find((x) => `note:${x.id}` === n.id);
  if (!note) return null;
  const set = (patch) => setNotes((ns) => ns.map((x) => (x.id === note.id ? { ...x, ...patch } : x)));
  return (
    <>
      <Head eyebrow={`Note · ${note.proposedBy ? `suggested by ${note.proposedBy}, approved by ${note.by}` : note.by}`} title="Sticky note" onClose={onClose} />
      <div className="inspector-body">
        <textarea rows={6} autoFocus={focus} value={note.text} placeholder="Write a note…" onChange={(e) => set({ text: e.target.value })} />
        <div className="swatches">
          {[["yellow", "#f4df7c"], ["pink", "#f3b5c1"], ["blue", "#b7d5ec"], ["green", "#c2e0ae"]].map(([c, hex]) => (
            <button key={c} className={note.color === c ? "on" : ""} style={{ background: hex }} aria-label={`${c} note`} onClick={() => set({ color: c })} />
          ))}
        </div>
        <p className="small muted">Notes are working notes, not evidence. They are saved with the case, and adding or removing one is recorded in the audit log.</p>
        <Connected {...common} />
        <div><button className="btn sm danger" onClick={onDelete}><Trash2 />Delete note</button></div>
      </div>
    </>
  );
}

function LinkInspector({ l, allNodes, ctx, onChange, onDelete, onClose }) {
  const a = allNodes.get(l.from);
  const b = allNodes.get(l.to);
  return (
    <>
      <Head eyebrow={`Your thread · ${l.by}`} title="Thread" onClose={onClose} />
      <div className="inspector-body">
        <p><strong>{a ? nodeTitle(a, ctx) : l.from}</strong><span className="muted"> to </span><strong>{b ? nodeTitle(b, ctx) : l.to}</strong></p>
        <label className="field">Label<input autoFocus value={l.label} placeholder="e.g. same jacket?" onChange={(e) => onChange({ label: e.target.value })} /></label>
        <p className="small muted">A thread records a reviewer's line of inquiry. It is not a finding and does not enter the ledger or exports.</p>
        <div><button className="btn sm danger" onClick={onDelete}><Trash2 />Remove thread</button></div>
      </div>
    </>
  );
}
