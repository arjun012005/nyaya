import React, { useEffect, useState } from "react";
import { Lock, UserPlus, X, CalendarClock, CircleAlert, Download, FileQuestion, FileText, Flag, GitCompareArrows, History, Landmark, Scale, ShieldAlert } from "lucide-react";
import { api, getIdentity } from "../api.js";
import { HistoryButton } from "../History.jsx";
import { Avatar, Cite, ErrorNote, Modal, Notice, PageHead, Pill, fmtDate, fmtUsd, label, useAction, useCase } from "../ui.jsx";

// Which law applies to the case, how current Nyaya's copy is, and warnings.
function LawCard() {
  const ctx = useCase();
  const L = ctx.law;
  const me = getIdentity();
  const [list, setList] = useState(null);
  const [editing, setEditing] = useState(false);
  const { busy, error, run } = useAction();
  useEffect(() => { if (editing && !list) api.get("/api/office").then((o) => setList(o.jurisdictions)).catch(() => setList([])); }, [editing, list]);
  if (!L) return null;
  const src = (s) => (s.mode === "live" ? `Looked up live from ${s.site ?? "the official site"}` : `${s.mode === "core" ? "Core sections" : `${s.sections?.toLocaleString?.() ?? ""} sections`}${s.source?.currentThrough ? ` · ${s.source.currentThrough}` : ""}`);
  const set = (lawState) => run(async () => { await api.patch(`/api/cases/${ctx.c.id}`, { lawState }); await ctx.reload(); setEditing(false); });
  return (
    <section className="panel">
      <div className="panel-head"><h2>Law</h2>{(me.lawyer || me.admin) && !editing && <button className="btn xs ml-auto" onClick={() => setEditing(true)}>Change</button>}</div>
      <ul className="kv">
        <li><span>State law</span><span>{L.stateName}{L.fromOffice ? <span className="faint"> (office default)</span> : ""}</span></li>
        {L.state !== "US" && <li><span className="muted">{L.stateName}</span><span className="muted small">{src(L.law)}</span></li>}
        <li><span className="muted">Federal</span><span className="muted small">{src(L.federal)}</span></li>
        {ctx.c.mode === "prosecution" && <li><span className="muted">Must-prove checklists</span><span className="muted small">{L.checklists ? "Available" : "Not yet for this state"}</span></li>}
      </ul>
      {editing && (
        <div className="law-edit">
          <select defaultValue={L.state} disabled={busy || !list} onChange={(e) => set(e.target.value)} aria-label="State whose law applies">
            {(list ?? [{ code: L.state, name: L.stateName }]).map((j) => <option key={j.code} value={j.code}>{j.name}{j.law === "live" ? " (live lookup)" : ""}</option>)}
          </select>
          <button className="btn xs" onClick={() => setEditing(false)}>Cancel</button>
        </div>
      )}
      <ErrorNote error={error} />
      {L.warnings.map((w, i) => (
        <div key={i} className="law-warn small"><CircleAlert aria-hidden /><span>{w.text}{w.passageId && <> <Cite id={w.passageId} compact /></>}</span></div>
      ))}
    </section>
  );
}

const HOLDERS = /attorney|dda|prosecutor|supervis|counsel|partner|associate/i;

// Who can open this case, and the legal hold.
function Access() {
  const ctx = useCase();
  const me = getIdentity();
  const [members, setMembers] = useState(null);
  const [people, setPeople] = useState([]);
  const [add, setAdd] = useState({ userId: "", access: "edit" });
  const [hold, setHold] = useState(null);
  const [reason, setReason] = useState("");
  const { busy, error, run } = useAction();
  const load = () => run(async () => { setMembers(await api.get(`/api/cases/${ctx.c.id}/members`)); setPeople(await api.get("/api/office/users")); });
  useEffect(() => { load(); }, [ctx.c.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const mine = members?.find((m) => m.userId === me.id);
  const canManage = me.admin || mine?.access === "edit";
  const save = (list) => run(async () => { await api.put(`/api/cases/${ctx.c.id}/members`, { members: list.map(({ userId, access }) => ({ userId, access })) }); await load(); });
  const setHoldOn = () => run(async () => { await api.put(`/api/cases/${ctx.c.id}/hold`, { on: hold === "on", reason }); setHold(null); setReason(""); await ctx.reload(); });
  const others = people.filter((p) => !members?.some((m) => m.userId === p.id));
  return (
    <section className="panel">
      <div className="panel-head"><h2>Access</h2></div>
      {ctx.c.legalHold?.on && <Notice tone="bad" icon={Lock}><strong>Legal hold.</strong> {ctx.c.legalHold.reason} <span className="small muted">({ctx.c.legalHold.by}, {fmtDate(ctx.c.legalHold.at)})</span></Notice>}
      <p className="small muted">Only the people listed (and office administrators) can open this case. View-only people cannot change anything.</p>
      {(members ?? []).map((m) => (
        <div key={m.userId} className="person">
          <Avatar name={m.name} />
          <div className="grow"><strong>{m.name}</strong><span>{m.role}{m.active === false ? " · disabled" : ""}</span></div>
          {canManage ? (
            <>
              <select value={m.access} disabled={busy} onChange={(e) => save(members.map((x) => (x.userId === m.userId ? { ...x, access: e.target.value } : x)))} aria-label={`Access for ${m.name}`} style={{ width: "auto" }}>
                <option value="edit">Can edit</option><option value="view">View only</option>
              </select>
              <button className="icon-btn sm" disabled={busy} aria-label={`Remove ${m.name}`} onClick={() => { if (window.confirm(`Remove ${m.name} from this case? They will no longer be able to open it.`)) save(members.filter((x) => x.userId !== m.userId)); }}><X /></button>
            </>
          ) : <Pill tone="muted">{m.access === "edit" ? "Can edit" : "View only"}</Pill>}
        </div>
      ))}
      {canManage && others.length > 0 && (
        <div className="row" style={{ gap: 6, marginTop: 8 }}>
          <select value={add.userId} onChange={(e) => setAdd({ ...add, userId: e.target.value })} aria-label="Person to add"><option value="">Add someone from the office…</option>{others.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.role}</option>)}</select>
          <select value={add.access} onChange={(e) => setAdd({ ...add, access: e.target.value })} style={{ width: "auto" }} aria-label="Access"><option value="edit">Can edit</option><option value="view">View only</option></select>
          <button className="btn sm" disabled={busy || !add.userId} onClick={() => { save([...members, add]); setAdd({ userId: "", access: "edit" }); }}><UserPlus />Add</button>
        </div>
      )}
      {(me.admin || HOLDERS.test(me.role)) && (
        <div className="btn-row" style={{ marginTop: 10 }}>
          <button className="btn xs ghost" onClick={() => setHold(ctx.c.legalHold?.on ? "off" : "on")}><Lock />{ctx.c.legalHold?.on ? "Lift legal hold" : "Place legal hold"}</button>
        </div>
      )}
      <ErrorNote error={error} />
      {hold && (
        <Modal title={hold === "on" ? "Place legal hold" : "Lift legal hold"} onClose={() => setHold(null)}>
          <p className="small">{hold === "on" ? "A case on legal hold is never due for disposal under the retention policy, whatever its status." : "Once lifted, the normal retention period applies again."}</p>
          <label className="field">Reason (recorded in the audit log)<input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder={hold === "on" ? "e.g. Appeal pending; civil claim notified" : "e.g. Appeal concluded"} /></label>
          <ErrorNote error={error} />
          <div className="modal-actions"><button className="btn" onClick={() => setHold(null)}>Cancel</button><button className="btn primary" disabled={busy || !reason.trim()} onClick={setHoldOn}>{hold === "on" ? "Place hold" : "Lift hold"}</button></div>
        </Modal>
      )}
    </section>
  );
}

function Stat({ n, label: l, tone, href }) {
  return (
    <a className={`stat ${tone && n ? `stat-${tone}` : ""}`} href={href}>
      <span className="stat-n">{n}</span>
      <span className="stat-l">{l}</span>
    </a>
  );
}

function Attn({ icon: I, tone, title, sub, children }) {
  return (
    <li>
      <span className={`attn-ic ${tone}`}><I aria-hidden /></span>
      <div>
        <div className="attn-title">{title}</div>
        {sub && <div className="attn-sub">{sub}</div>}
        {children}
      </div>
    </li>
  );
}

export default function Overview() {
  const ctx = useCase();
  const { c } = ctx;
  const base = `#/case/${c.id}`;
  const notProcessed = ctx.sources.filter((s) => !["processed", "duplicate", "retracted"].includes(s.status));
  const staleItems = [
    ...ctx.assertions.filter((a) => a.staleReasons).map((a) => ({ id: a.id, title: a.text, tab: "assertions", why: a.staleReasons })),
    ...ctx.events.filter((e) => e.staleReasons).map((e) => ({ id: e.id, title: e.title, tab: "timeline", why: e.staleReasons })),
    ...ctx.contradictions.filter((x) => x.staleReasons).map((x) => ({ id: x.id, title: x.description, tab: "contradictions", why: x.staleReasons })),
    ...ctx.disclosures.filter((d) => d.staleReasons).map((d) => ({ id: d.id, title: `Disclosure item: ${label(d.concern)}`, tab: "disclosures", why: d.staleReasons })),
  ];
  const [usage, setUsage] = useState(null);
  useEffect(() => { api.get(`/api/cases/${c.id}/ledger`).then(setUsage).catch(() => setUsage(null)); }, [c.id]);
  const pendingA = ctx.assertions.filter((a) => a.status === "unreviewed");
  const flagged = ctx.assertions.filter((a) => a.status === "flagged");
  const openCx = ctx.contradictions.filter((x) => x.disposition === "open" && !x.minor);
  const disputed = ctx.events.filter((e) => e.state === "disputed");
  const pendingDq = ctx.disclosures.filter((d) => d.status === "pending_review" || d.status === "needs_supervisor");
  const missing = (c.expected || []).filter((x) => x.status === "missing");
  const days = (d) => Math.ceil((new Date(d) - new Date()) / 86400000);
  const nothing = !staleItems.length && !notProcessed.length && !missing.length && !disputed.length && !flagged.length && !pendingDq.length && !openCx.length;

  return (
    <>
      <PageHead eyebrow={c.mode === "prosecution" ? "Nyaya Prosecution" : "Nyaya Professional"} title={c.title}>
        <button className="btn" onClick={() => api.openHtml(`/api/cases/${c.id}/export/report`)}><FileText />Case report</button>
        <button className="btn" onClick={() => api.download(`/api/cases/${c.id}/export/ledger.csv`, `${c.caseNumber || c.id}-ledger.csv`)}><Download />Ledger</button>
        <button className="btn" onClick={() => api.download(`/api/cases/${c.id}/export/manifest.csv`, `${c.caseNumber || c.id}-manifest.csv`)}><Download />Manifest</button>
        <HistoryButton id={c.id} className="btn" title="Case details and board history" />
      </PageHead>
      {c.disposed && <Notice tone="warn" icon={Lock}>Disposed of under the retention policy on {fmtDate(c.disposedAt)} by {c.disposedBy}. The evidence and work in this case were deleted; the audit log remains.</Notice>}
      <div className="ov-meta" style={{ marginTop: -16, marginBottom: 28 }}>
        <span className="mono">{c.caseNumber}</span>
        {c.jurisdiction && <span><Landmark aria-hidden />{c.jurisdiction}</span>}
        {c.matterType && <span><Scale aria-hidden />{c.matterType}</span>}
        <span>{c.status}</span>
      </div>

      <div className="stats">
        <Stat n={ctx.sources.length} label="Sources received" href={`${base}/evidence`} />
        <Stat n={notProcessed.length} label="Not processed" tone="bad" href={`${base}/evidence`} />
        <Stat n={missing.length} label="Expected, not received" tone="warn" href={`${base}/evidence`} />
        <Stat n={pendingA.length + flagged.length} label="Assertions to review" tone="warn" href={`${base}/assertions`} />
        <Stat n={openCx.length} label="Open contradictions" tone="warn" href={`${base}/contradictions`} />
        {c.mode === "prosecution" && <Stat n={pendingDq.length} label="Disclosure items" tone="warn" href={`${base}/disclosures`} />}
      </div>

      <div className="grid-2">
        <section className="panel">
          <div className="panel-head"><h2>Needs attention</h2></div>
          <ul className="attn">
            {notProcessed.map((s) => (
              <Attn key={s.id} icon={CircleAlert} tone="bad" title={<button className="link plain" onClick={() => ctx.openSource(s.id)}>{s.name}</button>} sub={`${label(s.status)} · ${s.error ?? ""}`} />
            ))}
            {staleItems.slice(0, 6).map((x) => <Attn key={x.id} icon={History} tone="warn" title={<a href={`${base}/${x.tab}`}>Out of date: {x.title.length > 90 ? x.title.slice(0, 88) + "…" : x.title}</a>} sub={x.why.map((r) => r.text).join(" ")} />)}
            {staleItems.length > 6 && <li className="muted small">{staleItems.length - 6} more out-of-date items.</li>}
            {missing.map((x) => <Attn key={x.label} icon={FileQuestion} tone="warn" title={`Not yet received: ${x.label}`} sub={x.note} />)}
            {disputed.map((e) => <Attn key={e.id} icon={CalendarClock} tone="bad" title={<a href={`${base}/timeline`}>Disputed: {e.title}</a>} sub={e.note} />)}
            {openCx.slice(0, 4).map((x) => <Attn key={x.id} icon={GitCompareArrows} tone="warn" title={<a href={`${base}/contradictions`}>{label(x.category)}</a>} sub={x.description} />)}
            {flagged.map((a) => <Attn key={a.id} icon={Flag} tone="warn" title={a.text} sub={a.history.at(-1)?.note} />)}
            {pendingDq.map((d) => (
              <Attn key={d.id} icon={ShieldAlert} tone="info" title={`${label(d.concern)} — ${label(d.status).toLowerCase()}`} sub={d.note}>
                <div style={{ marginTop: 6 }}><Cite id={d.passageId} compact /></div>
              </Attn>
            ))}
            {nothing && <li className="muted">Nothing outstanding.</li>}
          </ul>
        </section>
        <div className="stack">
          <section className="panel">
            <div className="panel-head"><h2>Deadlines</h2></div>
            <ul className="kv">
              {(c.deadlines || []).slice().sort((a, b) => a.date.localeCompare(b.date)).map((d) => (
                <li key={d.label}><span>{d.label}</span><span className={days(d.date) < 14 && days(d.date) >= 0 ? "t-warn nowrap" : "muted nowrap"}>{new Date(d.date + "T12:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" })}{days(d.date) >= 0 ? ` · ${days(d.date)}d` : " · passed"}</span></li>
              ))}
              {!c.deadlines?.length && <li className="muted">No deadlines recorded.</li>}
            </ul>
          </section>
          <section className="panel">
            <div className="panel-head"><h2>Team</h2></div>
            {(c.team || []).map((t) => {
              const lic = ctx.law?.team?.find((x) => x.name === t.name);
              return <div key={t.name} className="person"><Avatar name={t.name} /><div><strong>{t.name}</strong><span>{t.role}{lic?.lawyer ? ` · ${lic.licenses.length ? `Bar: ${lic.licenses.join(", ")}` : "no bar licence recorded"}` : ""}</span></div></div>;
            })}
            {!c.team?.length && <p className="muted">No team recorded.</p>}
          </section>
          <LawCard />
          <Access />
          <section className="panel">
            <div className="panel-head"><h2>Case model</h2></div>
            <ul className="kv">
              <li><span>Addressable passages</span><span>{ctx.passages.length}</span></li>
              <li><span>Reviewed assertions</span><span>{ctx.assertions.filter((a) => ["accepted", "edited"].includes(a.status)).length}</span></li>
              <li><span>Timeline events</span><span>{ctx.events.length}{disputed.length ? ` · ${disputed.length} disputed` : ""}</span></li>
              <li><span>{c.mode === "prosecution" ? "Elements / issues" : "Issues"}</span><span>{ctx.issues.length}</span></li>
              <li><span className="muted">Opened</span><span className="muted">{fmtDate(c.createdAt)}</span></li>
            </ul>
          </section>
          <section className="panel usage-card">
            <div className="panel-head"><h2>AI usage</h2></div>
            {!usage ? <p className="muted small">Loading…</p> : usage.total.calls === 0 ? (
              <p className="muted small">No AI calls recorded for this case yet{ctx.status?.ai?.mode === "offline" ? " (offline mode uses no AI)" : ""}.</p>
            ) : (
              <>
                <div className="usage-grid">
                  <div><strong>{usage.total.calls}</strong><span>AI calls</span></div>
                  <div><strong>{((usage.total.input + usage.total.cacheRead + usage.total.cacheWrite) / 1000).toFixed(1)}k</strong><span>Input tokens</span></div>
                  <div><strong>{(usage.total.output / 1000).toFixed(1)}k</strong><span>Output tokens</span></div>
                  {usage.priced && <div><strong>{fmtUsd(usage.total.cost)}</strong><span>Estimated cost</span></div>}
                  {usage.priced && <div><strong>{fmtUsd(usage.total.cost / Math.max(1, usage.total.calls - usage.total.unpriced))}</strong><span>Per call, average</span></div>}
                </div>
                <ul className="kv" style={{ marginTop: 12 }}>
                  {Object.entries(usage.byFeature).sort((a, b) => b[1].cost - a[1].cost).map(([f, v]) => <li key={f}><span>{label(f)}</span><span>{v.calls} call{v.calls === 1 ? "" : "s"}{usage.priced ? ` · ${fmtUsd(v.cost)}` : ""}</span></li>)}
                </ul>
                <p className="faint tiny" style={{ marginTop: 8 }}>
                  Token counts are exact. {usage.priced
                    ? `Dollars are estimates at ${usage.priceSource === "configured" ? "the configured" : "Anthropic list"} prices (${Object.entries(usage.prices).filter(([, p]) => p).map(([m, p]) => `${m}: $${p.input} in / $${p.output} out per million tokens`).join("; ")}); the actual bill can differ.`
                    : "No price is known for the model used, so no dollar estimate is shown."}
                  {usage.total.unpriced > 0 && usage.priced ? ` ${usage.total.unpriced} call(s) used a model with no known price and are not included.` : ""}
                </p>
              </>
            )}
          </section>
        </div>
      </div>
    </>
  );
}
