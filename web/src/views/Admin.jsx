// Office administration: accounts, office rules, retention and audit
// checkpoints. Only office administrators reach this page; the server checks
// every action again.
import React, { useCallback, useEffect, useState } from "react";
import { Download, FileCheck2, Plus, ShieldCheck, UserCog } from "lucide-react";
import { api, getIdentity, setCurrentUser } from "../api.js";
import { ErrorNote, Modal, Notice, PageHead, Pill, Seg, fmtDate, useAction } from "../ui.jsx";

function UserForm({ user, onClose, onSaved }) {
  const [f, setF] = useState(user ? { name: user.name, role: user.role, admin: user.admin, password: "", ssoId: user.ssoId ?? "" } : { username: "", name: "", role: "", admin: false, password: "", ssoId: "" });
  const { busy, error, run } = useAction();
  const save = () => run(async () => {
    if (user) await api.patch(`/api/admin/users/${user.id}`, { name: f.name, role: f.role, admin: f.admin, ssoId: f.ssoId.trim() || null, ...(f.password ? { password: f.password } : {}) });
    else await api.post("/api/admin/users", f);
    await onSaved();
    onClose();
  });
  return (
    <Modal title={user ? `Edit ${user.name}` : "Add a person"} onClose={onClose}>
      {!user && <label className="field">Username<input autoFocus value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} placeholder="e.g. jsmith" /></label>}
      <div className="wp-fields two">
        <label className="field">Name<input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. J. Smith" /></label>
        <label className="field">Role<input value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })} placeholder="e.g. Deputy District Attorney" /></label>
      </div>
      <p className="small muted">The role decides who can record attorney decisions (disclosure, final drafts, template approval) and who can review drafts. Roles containing attorney, DDA, prosecutor, counsel, partner, associate or supervising count as attorney roles.</p>
      <label className="row small"><input type="checkbox" checked={f.admin} onChange={(e) => setF({ ...f, admin: e.target.checked })} />Office administrator (manages accounts, settings and retention, and can open every case in the office)</label>
      <label className="field">Single sign-on identity (optional)<input value={f.ssoId} onChange={(e) => setF({ ...f, ssoId: e.target.value })} placeholder="e.g. jsmith@agency.gov" /></label>
      <p className="small muted">Their sign-in name at your identity provider, usually their work email. Leave empty to use the username.{user?.ssoLinked ? " Linked to their identity-provider account; changing this unlinks it." : ""}</p>
      <label className="field">{user ? "New temporary password (leave empty to keep)" : "Temporary password"}<input type="password" autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} placeholder="At least 12 characters" /></label>
      <p className="small muted">They must choose their own password the first time they sign in{user ? "; resetting also signs them out everywhere" : ""}. Give it to them in person or by phone, not in the same message as their username.</p>
      <ErrorNote error={error} />
      <div className="modal-actions">
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy || !f.name.trim() || !f.role.trim() || (!user && (!f.username || f.password.length < 12)) || (f.password && f.password.length < 12)} onClick={save}>{user ? "Save" : "Add"}</button>
      </div>
    </Modal>
  );
}

function Users() {
  const [users, setUsers] = useState(null);
  const [edit, setEdit] = useState(null);
  const { busy, error, run } = useAction();
  const load = useCallback(() => run(async () => setUsers(await api.get("/api/admin/users"))), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);
  const patch = (u, body) => run(async () => { await api.patch(`/api/admin/users/${u.id}`, body); await load(); });
  const me = getIdentity();
  return (
    <>
      <div className="row" style={{ marginBottom: 12 }}>
        <p className="muted small grow">Everyone who can sign in to this office. Disabling an account signs it out at once; its history stays in the audit log.</p>
        <button className="btn primary" onClick={() => setEdit("new")}><Plus />Add a person</button>
      </div>
      <ErrorNote error={error} />
      <div className="table-card"><table className="table">
        <thead><tr><th>Person</th><th>Username</th><th>Access</th><th>Two-step</th><th>Last sign-in</th><th /></tr></thead>
        <tbody>
          {(users ?? []).map((u) => (
            <tr key={u.id} className={u.active ? "" : "muted"}>
              <td><strong>{u.name}</strong><div className="small muted">{u.role}</div></td>
              <td className="mono small">{u.username}</td>
              <td className="row wrap" style={{ gap: 4 }}>
                {u.admin && <Pill tone="info">Administrator</Pill>}
                {!u.active && <Pill tone="muted">Disabled</Pill>}
                {u.locked && <Pill tone="bad">Locked</Pill>}
                {u.mustChangePassword && <Pill tone="warn">Temporary password</Pill>}
              </td>
              <td>{u.ssoLinked && <Pill tone="info" title="Signs in with single sign-on">SSO</Pill>} {u.mfaEnabled ? <Pill tone="ok">On</Pill> : <Pill tone={me.mfaRequired ? "warn" : "muted"}>{me.mfaRequired ? "Not set up" : "Off"}</Pill>}</td>
              <td className="small">{u.lastLoginAt ? fmtDate(u.lastLoginAt) : <span className="muted">Never</span>}</td>
              <td className="row" style={{ gap: 4, justifyContent: "flex-end" }}>
                {u.locked && <button className="btn xs" disabled={busy} onClick={() => patch(u, { unlock: true })}>Unlock</button>}
                {u.mfaEnabled && u.id !== me.id && <button className="btn xs" disabled={busy} title="For a lost or replaced phone" onClick={() => { if (window.confirm(`Reset two-step sign-in for ${u.name}? They are signed out and set it up again with their phone at next sign-in. Only do this after confirming who is asking.`)) patch(u, { resetMfa: true }); }}>Reset two-step</button>}
                <button className="btn xs" onClick={() => setEdit(u)}><UserCog />Edit</button>
                {u.id !== me.id && <button className="btn xs ghost" disabled={busy} onClick={() => { if (u.active ? window.confirm(`Disable ${u.name}? They are signed out at once and cannot sign in.`) : true) patch(u, { active: !u.active }); }}>{u.active ? "Disable" : "Enable"}</button>}
              </td>
            </tr>
          ))}
        </tbody>
      </table></div>
      {edit && <UserForm user={edit === "new" ? null : edit} onClose={() => setEdit(null)} onSaved={load} />}
    </>
  );
}

function Settings({ onChanged }) {
  const office = getIdentity().office;
  const [f, setF] = useState({ name: office?.name ?? "", requireDraftApproval: !!office?.settings?.requireDraftApproval, requireMfa: !!getIdentity().mfaRequired, ssoOnly: !!office?.settings?.ssoOnly, outsideServices: office?.settings?.outsideServices !== false, closedCaseYears: office?.settings?.retention?.closedCaseYears ?? 7 });
  const [ok, setOk] = useState(false);
  const [ssoName, setSsoName] = useState(null);
  useEffect(() => { api.get("/api/status").then((s) => setSsoName(s.sso?.name ?? null)).catch(() => {}); }, []);
  const { busy, error, run } = useAction();
  const save = () => run(async () => { await api.patch("/api/admin/office", f); setCurrentUser(await api.get("/api/auth/me")); setOk(true); onChanged?.(); });
  return (
    <div className="panel" style={{ maxWidth: 640 }}>
      <label className="field">Office name<input value={f.name} onChange={(e) => { setF({ ...f, name: e.target.value }); setOk(false); }} /></label>
      <label className="row small" style={{ margin: "12px 0" }}><input type="checkbox" checked={f.requireDraftApproval} onChange={(e) => { setF({ ...f, requireDraftApproval: e.target.checked }); setOk(false); }} />
        Drafts need approval before they are final: a supervisor or another attorney approves the exact revision, and any later edit needs approving again.</label>
      <label className="row small" style={{ margin: "12px 0" }}><input type="checkbox" checked={f.requireMfa} onChange={(e) => { setF({ ...f, requireMfa: e.target.checked }); setOk(false); }} />
        Everyone must use two-step sign-in (a code from an authenticator app as well as the password). People who have not set it up are asked to at their next request. Required for criminal justice information under the CJIS Security Policy.</label>
      {(ssoName || f.ssoOnly) && (
        <label className="row small" style={{ margin: "12px 0" }}><input type="checkbox" checked={f.ssoOnly} onChange={(e) => { setF({ ...f, ssoOnly: e.target.checked }); setOk(false); }} />
          Sign in with {ssoName ?? "single sign-on"} only. Passwords stop working for everyone except administrators, who keep password and two-step sign-in as the way in if the identity provider is down.</label>
      )}
      <label className="row small" style={{ margin: "12px 0" }}><input type="checkbox" checked={f.outsideServices} onChange={(e) => { setF({ ...f, outsideServices: e.target.checked }); setOk(false); }} />
        Allow outside AI and transcription services (Claude, hosted transcription). Case text is sent to the provider. For criminal justice information, only with a CJIS Security Addendum in place. Self-hosted transcription on your own network is not affected.</label>
      <label className="field">Keep closed cases for (years)<input type="number" min={1} max={100} value={f.closedCaseYears} onChange={(e) => { setF({ ...f, closedCaseYears: e.target.value }); setOk(false); }} /></label>
      <p className="small muted">Counted from the date a case's status is set to Closed (or Dismissed, Resolved, Settled). Agree this with your records officer and the rules that apply to you. Cases on legal hold are never due.</p>
      <ErrorNote error={error} />
      {ok && <div className="ok-note">Saved. Changes are recorded in the office audit log.</div>}
      <button className="btn primary" disabled={busy} onClick={save}>Save settings</button>
    </div>
  );
}

// Demo offices share a published password, so a real installation removes them.
function DemoOffices() {
  const [info, setInfo] = useState(null);
  const [confirm, setConfirm] = useState("");
  const [done, setDone] = useState(null);
  const { busy, error, run } = useAction();
  useEffect(() => { run(async () => setInfo(await api.get("/api/admin/demo"))); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!info || (!info.offices.length && !done)) return null;
  const remove = () => run(async () => { setDone(await api.post("/api/admin/demo/remove", { confirm })); setInfo({ ...info, offices: [] }); });
  return (
    <div className="panel" style={{ maxWidth: 640, marginTop: 20 }}>
      <h2 style={{ marginBottom: 8 }}>Demo offices</h2>
      {done ? <div className="ok-note">Removed {done.offices} demo offices, {done.users} accounts, {done.cases} cases and {done.files} files. Recorded in your office audit log.</div> : (
        <>
          <ul className="kv">{info.offices.map((o) => <li key={o.name}><span>{o.name}</span><span className="muted small">{o.users} accounts · {o.cases} cases</span></li>)}</ul>
          {info.canRemove ? (
            <>
              <Notice tone="warn">Their accounts share a password published in the README, so remove them before real casework. This deletes their cases, evidence, drafts, templates and accounts. It cannot be undone; audit entries are kept.</Notice>
              <label className="field">Type <strong>remove demo</strong> to confirm<input value={confirm} onChange={(e) => setConfirm(e.target.value)} /></label>
              <button className="btn danger" disabled={busy || confirm.trim().toLowerCase() !== "remove demo"} onClick={remove}>Remove demo offices</button>
            </>
          ) : (
            <p className="small muted">You are in a demo office. To start real use, stop the server and create your office with <code>npm run setup -- --office "Name" --admin username --name "Full name"</code>; its administrator can then remove the demo offices here (or add <code>--remove-demo</code>).</p>
          )}
        </>
      )}
      <ErrorNote error={error} />
    </div>
  );
}

function Sessions() {
  const [list, setList] = useState(null);
  const { busy, error, run } = useAction();
  const load = useCallback(() => run(async () => setList(await api.get("/api/admin/sessions"))), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);
  const end = (s) => run(async () => { if (!window.confirm(`Sign ${s.name} out of ${s.device}?`)) return; await api.del(`/api/admin/sessions/${s.id}`); await load(); });
  const everywhere = (s) => run(async () => { if (!window.confirm(`Sign ${s.name} out on every device?`)) return; await api.post(`/api/admin/users/${s.userId}/signout`); await load(); });
  return (
    <>
      <div className="row" style={{ marginBottom: 12 }}>
        <p className="muted small grow">Everyone signed in now. Sessions end after 12 hours, or 2 hours without activity. Use this if a device is lost or someone leaves; to stop them signing in again, disable the account under People.</p>
        <button className="btn sm" disabled={busy} onClick={load}>Refresh</button>
      </div>
      <ErrorNote error={error} />
      <div className="table-card"><table className="table">
        <thead><tr><th>Person</th><th>Device</th><th>Signed in</th><th>Last active</th><th /></tr></thead>
        <tbody>
          {(list ?? []).map((s) => (
            <tr key={s.id}>
              <td><strong>{s.name}</strong><div className="small muted">{s.role}</div></td>
              <td className="small">{s.device}{s.ip && <div className="muted mono tiny">{s.ip}</div>}</td>
              <td className="small">{fmtDate(s.startedAt)}</td>
              <td className="small">{fmtDate(s.lastSeen)}</td>
              <td className="row" style={{ gap: 4, justifyContent: "flex-end" }}>
                {s.current ? <Pill tone="info">This session</Pill> : <button className="btn xs" disabled={busy} onClick={() => end(s)}>Sign out</button>}
                {!s.current && <button className="btn xs ghost" disabled={busy} onClick={() => everywhere(s)}>Everywhere</button>}
              </td>
            </tr>
          ))}
        </tbody>
      </table></div>
      {list && !list.length && <p className="muted">Nobody is signed in.</p>}
    </>
  );
}

const STATE = { due: ["Due for disposal", "warn"], retained: ["Retained", "ok"], open: ["Open", "info"], hold: ["Legal hold", "bad"], disposed: ["Disposed", "muted"] };

function Retention() {
  const [data, setData] = useState(null);
  const [dispose, setDispose] = useState(null);
  const [confirm, setConfirm] = useState("");
  const [reason, setReason] = useState("");
  const { busy, error, run } = useAction();
  const load = useCallback(() => run(async () => setData(await api.get("/api/admin/retention"))), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);
  const go = () => run(async () => { await api.post(`/api/admin/retention/${dispose.id}/dispose`, { confirm, reason }); setDispose(null); setConfirm(""); setReason(""); await load(); });
  return (
    <>
      <p className="muted small">Closed cases are kept for {data?.years ?? "…"} years after closing. When that has passed and no legal hold applies, an administrator can dispose of the case: its evidence files, extracted text, notes, tables and drafts are deleted. The case record, its audit log and a list of the deleted files with their fingerprints are kept as the record of disposal. Nothing is deleted automatically.</p>
      <ErrorNote error={error} />
      <div className="table-card"><table className="table">
        <thead><tr><th>Case</th><th>Status</th><th>Closed</th><th>Retain until</th><th>Retention</th><th /></tr></thead>
        <tbody>
          {(data?.cases ?? []).map((c) => (
            <tr key={c.id}>
              <td><strong>{c.title}</strong><div className="mono small muted">{c.caseNumber}</div></td>
              <td className="small">{c.status}</td>
              <td className="small">{c.closedAt ? fmtDate(c.closedAt) : "—"}</td>
              <td className="small">{c.dueAt ? fmtDate(c.dueAt) : "—"}</td>
              <td><Pill tone={STATE[c.state][1]}>{STATE[c.state][0]}</Pill>{c.legalHold && <div className="small muted">{c.legalHold.reason} ({c.legalHold.by})</div>}{c.disposedAt && <div className="small muted">{fmtDate(c.disposedAt)} by {c.disposedBy}</div>}</td>
              <td>{c.state === "due" && <button className="btn xs danger" onClick={() => setDispose(c)}>Dispose…</button>}</td>
            </tr>
          ))}
        </tbody>
      </table></div>
      {dispose && (
        <Modal title={`Dispose of ${dispose.title}`} onClose={() => setDispose(null)}>
          <Notice tone="bad">This permanently deletes the case's evidence files and all work in it. It cannot be undone. The audit log and a list of deleted files remain.</Notice>
          <label className="field">Reason or authority (e.g. retention schedule item)<input value={reason} onChange={(e) => setReason(e.target.value)} /></label>
          <label className="field">Type the case number <code>{dispose.caseNumber || dispose.id}</code> to confirm<input value={confirm} onChange={(e) => setConfirm(e.target.value)} /></label>
          <ErrorNote error={error} />
          <div className="modal-actions">
            <button className="btn" onClick={() => setDispose(null)}>Cancel</button>
            <button className="btn danger" disabled={busy || confirm.trim() !== (dispose.caseNumber || dispose.id)} onClick={go}>Dispose permanently</button>
          </div>
        </Modal>
      )}
    </>
  );
}

function Integrity() {
  const [v, setV] = useState(null);
  const [cmp, setCmp] = useState(null);
  const { busy, error, run } = useAction();
  const verify = () => run(async () => setV(await api.get("/api/audit/verify")));
  const compare = (file) => run(async () => {
    const cp = JSON.parse(await file.text());
    setCmp({ cp, r: await api.post("/api/audit/compare", cp) });
  });
  return (
    <div className="stack" style={{ maxWidth: 760 }}>
      <p className="muted small">Every audit entry is fingerprinted and chained to the one before. A checkpoint records the number of entries and the latest fingerprint at one moment. Keep checkpoints outside Nyaya (print them, file them with the case, or store them where the Nyaya server cannot write): later, comparing proves that the log up to that point was not rewritten, even by someone with full access to the server.</p>
      <div className="btn-row">
        <button className="btn" disabled={busy} onClick={verify}><ShieldCheck />Check integrity</button>
        <button className="btn" onClick={() => api.download("/api/audit/checkpoint", `nyaya-audit-checkpoint-${new Date().toISOString().slice(0, 10)}.json`)}><Download />Download checkpoint</button>
        <label className="btn"><FileCheck2 />Compare with a checkpoint…<input type="file" accept=".json,application/json" hidden onChange={(e) => e.target.files[0] && compare(e.target.files[0])} /></label>
      </div>
      <ErrorNote error={error} />
      {v && (v.ok
        ? <Notice tone="ok" icon={ShieldCheck}><strong>Log intact.</strong> {v.entries} entries. Latest fingerprint <code>{v.head?.slice(0, 16)}…</code>{v.anchors?.configured ? ` · ${v.anchors.checked} automatic checkpoint(s) match` : " · automatic checkpoints are not configured (NYAYA_ANCHOR_DIR)"}</Notice>
        : <Notice tone="bad"><strong>The audit log has been altered outside Nyaya.</strong> {v.problem}{v.at && <div className="small">At entry {v.at.index} ({v.at.action}, {fmtDate(v.at.at)}).</div>}</Notice>)}
      {cmp && (cmp.r.ok
        ? <Notice tone="ok" icon={ShieldCheck}><strong>Matches.</strong> The first {cmp.cp.entries} entries are exactly as they were at {fmtDate(cmp.cp.at)}.</Notice>
        : <Notice tone="bad"><strong>Does not match.</strong> {cmp.r.problem}</Notice>)}
    </div>
  );
}

const STATUS = { ok: ["ok", "Met"], warn: ["warn", "Attention"], fail: ["bad", "Not met"], agency: ["muted", "Agency"] };

function Compliance() {
  const [data, setData] = useState(null);
  const [note, setNote] = useState("");
  const [msg, setMsg] = useState("");
  const { busy, error, run } = useAction();
  const load = useCallback(() => run(async () => setData(await api.get("/api/admin/compliance"))), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);
  const backup = () => run(async () => { const r = await api.post("/api/admin/backup"); setMsg(`Backup ${r.folder} made and restore-tested: ${r.records} records, ${r.files} files.`); await load(); });
  const download = () => run(async () => {
    const blob = await api.blob("/api/admin/access-review.csv");
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `access-review-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  const attest = () => run(async () => { await api.post("/api/admin/access-review", { note }); setNote(""); setMsg("Access review recorded."); await load(); });
  if (!data) return <><ErrorNote error={error} />{!error && <p className="muted small">Checking…</p>}</>;
  const counts = data.controls.reduce((m, c) => ({ ...m, [c.status]: (m[c.status] ?? 0) + 1 }), {});
  return (
    <>
      <Notice tone={counts.fail ? "warn" : "info"}>
        {data.profile === "cjis" ? <><strong>CJIS profile is on.</strong> The server refuses to start without HTTPS, FIPS mode, an outside key, audit forwarding and backups. </> : <><strong>CJIS profile is off.</strong> Set NYAYA_COMPLIANCE=cjis on the server to enforce the mandatory controls. </>}
        {counts.ok ?? 0} met, {counts.warn ?? 0} need attention, {counts.fail ?? 0} not met; {counts.agency ?? 0} are the agency's own responsibilities. Control numbers are NIST SP 800-53, which the CJIS Security Policy follows.
      </Notice>
      <ErrorNote error={error} />
      {msg && <div className="ok-note">{msg}</div>}
      <div className="table-card"><table className="table">
        <thead><tr><th>Control</th><th>Status</th><th>Details</th></tr></thead>
        <tbody>
          {data.controls.map((c) => (
            <tr key={c.ref + c.control}>
              <td><strong>{c.control}</strong><div className="small muted">{c.area} · {c.ref}</div></td>
              <td><Pill tone={STATUS[c.status][0]}>{STATUS[c.status][1]}</Pill></td>
              <td className="small">{c.detail}</td>
            </tr>
          ))}
        </tbody>
      </table></div>
      <div className="row wrap" style={{ gap: 16, marginTop: 16, alignItems: "flex-start" }}>
        <div className="panel grow" style={{ minWidth: 280 }}>
          <h3>Access review</h3>
          <p className="small muted">At least once a year, check that everyone on the list still needs their access and level, then record that you did.</p>
          <button className="btn" disabled={busy} onClick={download}><Download />Download the list (CSV)</button>
          <label className="field">Note (optional)<input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. removed two leavers" /></label>
          <button className="btn primary" disabled={busy} onClick={attest}><FileCheck2 />I have reviewed everyone's access</button>
        </div>
        <div className="panel grow" style={{ minWidth: 280 }}>
          <h3>Backups</h3>
          <p className="small muted">{data.lastBackup ? `Last: ${fmtDate(data.lastBackup.at)}, restore-tested.` : "No backup yet."}</p>
          <button className="btn" disabled={busy} onClick={backup}><ShieldCheck />Back up now</button>
        </div>
      </div>
      <h3 style={{ marginTop: 20 }}>Security alerts</h3>
      {data.alerts.length ? (
        <div className="table-card"><table className="table"><tbody>
          {data.alerts.map((a, i) => <tr key={i}><td className="small nowrap">{fmtDate(a.at)}</td><td><strong>{a.title}</strong><div className="small">{a.message}</div></td></tr>)}
        </tbody></table></div>
      ) : <p className="muted small">None.</p>}
    </>
  );
}

export default function Admin() {
  const [tab, setTab] = useState("users");
  const me = getIdentity();
  if (!me.admin) return <Notice tone="warn">Only an office administrator can open this page.</Notice>;
  return (
    <>
      <PageHead eyebrow="Office administration" title={me.office?.name} sub="Accounts, office rules, retention of closed cases and audit log checkpoints. Every change here is recorded in the office audit log." />
      <div className="toolbar"><Seg value={tab} onChange={setTab} options={[["users", "People"], ["sessions", "Sessions"], ["settings", "Office rules"], ["retention", "Retention"], ["compliance", "Compliance"], ["integrity", "Audit integrity"]]} /></div>
      {tab === "users" && <Users />}
      {tab === "sessions" && <Sessions />}
      {tab === "settings" && <><Settings /><DemoOffices /></>}
      {tab === "retention" && <Retention />}
      {tab === "integrity" && <Integrity />}
      {tab === "compliance" && <Compliance />}
    </>
  );
}
