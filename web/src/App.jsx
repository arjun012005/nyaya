import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ChartGantt, ChevronLeft, ChevronRight, Crosshair, FilePen, Files, Inbox, Library, GitCompareArrows, Grid3x3, History, House,
  LayoutDashboard, ListChecks, MessageSquareText, Moon, Plus, ShieldCheck, Sun, Table2, Waypoints,
} from "lucide-react";
import { api, setCurrentUser } from "./api.js";
import { AccountMenu, ChangePassword, Gate, SignIn, TwoStep } from "./Account.jsx";
import Admin from "./views/Admin.jsx";
import { AiBadge, Avatar, CaseCtx, ErrorNote, Modal, useAction, useTheme } from "./ui.jsx";
import SourceDrawer from "./SourceDrawer.jsx";
import Home, { NewCase } from "./views/Home.jsx";
import Overview from "./views/Overview.jsx";
import Evidence from "./views/Evidence.jsx";
import Ask from "./views/Ask.jsx";
import Ledger from "./views/Ledger.jsx";
import Timeline from "./views/Timeline.jsx";
import Board from "./views/Board.jsx";
import Tables from "./views/Tables.jsx";
import Issues from "./views/Issues.jsx";
import Contradictions from "./views/Contradictions.jsx";
import Disclosures from "./views/Disclosures.jsx";
import Challenge from "./views/Challenge.jsx";
import Audit from "./views/Audit.jsx";
import Drafts from "./views/Drafts.jsx";
import Incoming from "./views/Incoming.jsx";
import OfficeLibrary from "./views/OfficeLibrary.jsx";

function useHashRoute() {
  const parse = () => {
    const parts = window.location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
    return parts[0] === "case" ? { caseId: parts[1], tab: parts[2] || "overview" } : { caseId: null, tab: null, admin: parts[0] === "admin" };
  };
  const [route, setRoute] = useState(parse);
  useEffect(() => {
    const on = () => setRoute(parse());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}

const NAV = [
  { group: "Case", items: [
    { id: "overview", label: "Overview", icon: LayoutDashboard },
    { id: "evidence", label: "Evidence", icon: Files },
    { id: "ask", label: "Ask Nyaya", icon: MessageSquareText },
  ] },
  { group: "Analysis", items: [
    { id: "board", label: "Investigation board", icon: Waypoints },
    { id: "timeline", label: "Timeline", icon: ChartGantt },
    { id: "tables", label: "Review tables", icon: Table2 },
    { id: "assertions", label: "Assertion ledger", icon: ListChecks },
    { id: "issues", label: (m) => (m === "prosecution" ? "Elements matrix" : "Issues matrix"), icon: Grid3x3 },
    { id: "contradictions", label: "Contradictions", icon: GitCompareArrows },
    { id: "challenge", label: "Challenge review", icon: Crosshair },
  ] },
  { group: "Work product", items: [
    { id: "drafts", label: "Drafts", icon: FilePen },
    { id: "incoming", label: "Incoming documents", icon: Inbox },
    { id: "library", label: "Office library", icon: Library },
  ] },
  { group: "Governance", items: [
    { id: "disclosures", label: "Disclosure review", icon: ShieldCheck, only: "prosecution" },
    { id: "audit", label: "Audit log", icon: History },
  ] },
];
const ALL_TABS = NAV.flatMap((g) => g.items);
const VIEWS = { overview: Overview, evidence: Evidence, ask: Ask, assertions: Ledger, timeline: Timeline, board: Board, tables: Tables, issues: Issues, contradictions: Contradictions, disclosures: Disclosures, challenge: Challenge, audit: Audit, drafts: Drafts, incoming: Incoming, library: OfficeLibrary };
const FULL_BLEED = new Set(["board", "timeline", "tables", "ask"]);
const tabLabel = (t, mode) => (typeof t.label === "function" ? t.label(mode) : t.label);

function SideFoot({ me, onSignOut, onPassword, onTwoStep, status, theme, toggleTheme }) {
  return (
    <div className="side-foot">
      <div className="side-row">
        {status && <AiBadge mode={status.ai.mode} model={status.ai.model} only={status.ai.only} />}
        <div className="spacer" style={{ flex: 1 }} />
        <button className="icon-btn sm" onClick={toggleTheme} aria-label={theme === "dark" ? "Use light theme" : "Use dark theme"} title={theme === "dark" ? "Light theme" : "Dark theme"}>
          {theme === "dark" ? <Sun /> : <Moon />}
        </button>
      </div>
      <AccountMenu me={me} onSignOut={onSignOut} onPassword={onPassword} onTwoStep={onTwoStep} />
    </div>
  );
}

function Wordmark() {
  return (
    <a className="wordmark" href="#/" aria-label="Nyaya home">
      <span className="wordmark-glyph">N</span>
      <span className="wordmark-text">Nyaya</span>
    </a>
  );
}

function CaseShell({ caseId, tab, status, foot }) {
  const [data, setData] = useState(null);
  const [loadErr, setLoadErr] = useState(null);
  const [drawer, setDrawer] = useState(null);

  const reload = useCallback(async () => {
    try {
      setData(await api.get(`/api/cases/${caseId}`));
    } catch (e) {
      setLoadErr(e.message);
    }
  }, [caseId]);

  useEffect(() => {
    setData(null);
    setDrawer(null);
    reload();
  }, [reload]);

  useEffect(() => setDrawer(null), [tab]);
  useEffect(() => {
    if (!drawer) return undefined;
    const on = (e) => e.key === "Escape" && setDrawer(null);
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [drawer]);

  const ctx = useMemo(() => {
    if (!data) return null;
    const byPassage = Object.fromEntries(data.passages.map((p) => [p.id, p]));
    const bySource = Object.fromEntries(data.sources.map((s) => [s.id, s]));
    return {
      ...data,
      c: data.case,
      byPassage,
      bySource,
      reload,
      status,
      openPassage: (id) => setDrawer({ passageId: id, sourceId: byPassage[id]?.sourceId }),
      openSource: (sourceId) => setDrawer({ sourceId }),
    };
  }, [data, reload, status]);

  const c = ctx?.c;
  const counts = ctx ? {
    evidence: ctx.sources.filter((s) => !["processed", "duplicate", "retracted"].includes(s.status)).length,
    assertions: ctx.assertions.filter((a) => a.status === "unreviewed" || a.status === "flagged").length,
    contradictions: ctx.contradictions.filter((x) => x.disposition === "open" && !x.minor).length,
    disclosures: ctx.disclosures.filter((d) => d.status === "pending_review" || d.status === "needs_supervisor").length,
    timeline: ctx.events.filter((e) => e.state === "disputed").length,
  } : {};
  const hot = new Set(["evidence", "contradictions", "disclosures", "timeline"]);
  const current = ALL_TABS.find((t) => t.id === tab) ?? ALL_TABS[0];
  const View = VIEWS[current.id];
  const full = FULL_BLEED.has(current.id);

  return (
    <div className="shell">
      <aside className="sidebar">
        <Wordmark />
        <div className="side-scroll">
          <div className="side-case">
            <a className="side-back" href="#/"><ChevronLeft aria-hidden />All cases</a>
            {c ? (
              <>
                <div className="mode-tag">{c.mode === "prosecution" ? "Nyaya Prosecution" : "Nyaya Professional"}</div>
                <div className="side-case-title" style={{ marginTop: 5 }}>{c.title}</div>
                <div className="side-case-meta"><span className="mono">{c.caseNumber}</span></div>
              </>
            ) : <div className="muted small">Loading…</div>}
          </div>
          {c && NAV.map((g) => (
            <div className="side-group" key={g.group}>
              <div className="side-label">{g.group}</div>
              {g.items.filter((t) => !t.only || t.only === c.mode).map((t) => (
                <a key={t.id} href={`#/case/${c.id}/${t.id}`} className={`side-item ${current.id === t.id ? "active" : ""}`} title={tabLabel(t, c.mode)}>
                  <t.icon aria-hidden />
                  <span>{tabLabel(t, c.mode)}</span>
                  {counts[t.id] > 0 && <span className={`count ${hot.has(t.id) ? "hot" : ""}`} title="Items needing attention">{counts[t.id]}</span>}
                </a>
              ))}
            </div>
          ))}
        </div>
        {foot}
      </aside>
      <div className="main">
        <header className="topbar">
          <nav className="crumbs" aria-label="Breadcrumb">
            <a href="#/">Cases</a>
            <ChevronRight aria-hidden />
            {c ? <a className="trunc" href={`#/case/${c.id}/overview`}>{c.title}</a> : <span>…</span>}
            <ChevronRight aria-hidden />
            <span className="here">{c ? tabLabel(current, c.mode) : ""}</span>
          </nav>
        </header>
        <div className={`scroll ${full ? "fill" : ""}`}>
          {loadErr ? <div className="content"><ErrorNote error={loadErr} /></div>
            : !ctx ? <div className="loading">Loading case…</div>
              : (
                <CaseCtx.Provider value={ctx}>
                  {full ? <View /> : <div className="content"><View /></div>}
                  {drawer && <SourceDrawer {...drawer} onClose={() => setDrawer(null)} />}
                </CaseCtx.Provider>
              )}
        </div>
      </div>
    </div>
  );
}

function HomeShell({ cases, reload, status, foot, admin }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="shell">
      <aside className="sidebar">
        <Wordmark />
        <div className="side-scroll">
          <div className="side-group">
            <a className={`side-item ${admin ? "" : "active"}`} href="#/"><House aria-hidden /><span>All cases</span></a>
            <button className="side-item" onClick={() => setOpen(true)}><Plus aria-hidden /><span>New case</span></button>
          </div>
          {[["prosecution", "Prosecution"], ["professional", "Professional"]].map(([m, l]) => {
            const list = cases.filter((c) => c.mode === m);
            if (!list.length) return null;
            return (
              <div className="side-group" key={m}>
                <div className="side-label">{l}</div>
                {list.map((c) => (
                  <a key={c.id} className="side-recent" href={`#/case/${c.id}/overview`}>
                    <strong>{c.title}</strong>
                    <span className="mono">{c.caseNumber}</span>
                  </a>
                ))}
              </div>
            );
          })}
        </div>
        {foot}
      </aside>
      <div className="main">
        <div className="scroll">
          {admin ? <div className="content"><Admin /></div> : <Home cases={cases} reload={reload} status={status} onNew={() => setOpen(true)} />}
        </div>
      </div>
      {open && <NewCase onClose={() => setOpen(false)} reload={reload} />}
    </div>
  );
}

export default function App() {
  const route = useHashRoute();
  const [status, setStatus] = useState(null);
  const [cases, setCases] = useState([]);
  const [me, setMe] = useState(undefined); // undefined: checking; null: signed out
  const [pw, setPw] = useState(false);
  const [twoStep, setTwoStep] = useState(false);
  const [theme, toggleTheme] = useTheme();
  const { error, setError, run } = useAction();

  const signedIn = (u) => { setCurrentUser(u); setMe(u); };
  useEffect(() => {
    api.get("/api/status").then(setStatus).catch(() => setStatus({ ai: { mode: "offline" } }));
    api.get("/api/auth/me").then(signedIn).catch(() => setMe(null));
    const out = () => { setCurrentUser(null); setMe(null); };
    // The server asks for something first (new password, two-step setup).
    const gate = () => api.get("/api/auth/me").then(signedIn).catch(() => {});
    window.addEventListener("nyaya:signed-out", out);
    window.addEventListener("nyaya:gate", gate);
    return () => { window.removeEventListener("nyaya:signed-out", out); window.removeEventListener("nyaya:gate", gate); };
  }, []);
  const refreshMe = () => api.get("/api/auth/me").then(signedIn).catch(() => setMe(null));

  const loadCases = useCallback(() => run(async () => setCases(await api.get("/api/cases"))), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (me && !me.gate) loadCases(); }, [me, loadCases, route.caseId]);
  // Full status (Claude, transcription) is only given to a signed-in user.
  useEffect(() => { if (me) api.get("/api/status").then(setStatus).catch(() => {}); }, [me?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const signOut = async () => {
    const r = await api.post("/api/auth/logout").catch(() => null);
    // Signed in with SSO: also sign out at the identity provider.
    if (r?.ssoLogout) { window.location.assign(r.ssoLogout); return; }
    setCurrentUser(null);
    setMe(null);
    setCases([]);
    window.location.hash = "#/";
  };

  if (me === undefined) return <div className="loading">Loading…</div>;
  if (!me) return <SignIn onSignedIn={signedIn} />;
  if (me.gate) return <Gate key={me.gate} me={me} onDone={refreshMe} onSignOut={signOut} />;

  const foot = <SideFoot me={me} onSignOut={signOut} onPassword={() => setPw(true)} onTwoStep={() => setTwoStep(true)} status={status} theme={theme} toggleTheme={toggleTheme} />;
  return (
    <>
      {error && <div style={{ position: "fixed", top: 10, left: "50%", transform: "translateX(-50%)", zIndex: 80 }}><ErrorNote error={error} /></div>}
      {route.caseId
        ? <CaseShell key={`${route.caseId}-${me.id}`} caseId={route.caseId} tab={route.tab} status={status} foot={foot} />
        : <HomeShell cases={cases} reload={loadCases} status={status} foot={foot} admin={route.admin && me.admin} />}
      {pw && <ChangePassword onClose={(changed) => { setPw(false); if (changed) refreshMe(); }} />}
      {twoStep && <TwoStep me={me} onClose={() => setTwoStep(false)} onChanged={(m) => (m ? signedIn(m) : refreshMe())} />}
    </>
  );
}