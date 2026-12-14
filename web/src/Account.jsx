// Sign-in (password, then the two-step code), password change, two-step
// setup and settings, and the account menu.
import React, { useEffect, useRef, useState } from "react";
import { KeyRound, LogOut, MonitorDown, Settings, ShieldCheck } from "lucide-react";
import { api } from "./api.js";
import { installApp, useInstallable } from "./install.js";
import { Avatar, ErrorNote, Modal, Notice, useAction } from "./ui.jsx";

const SSO_TICKET = "(single sign-on)";
const SSO_ERRORS = {
  "no-account": "Your identity provider signed you in, but there is no active Nyaya account for you. Ask your office administrator.",
  "no-identity": "Your identity provider did not say who you are (no username or email). Ask your administrator to check the single sign-on setup.",
  ambiguous: "More than one Nyaya account matches your identity. Ask your office administrator.",
  "linked-elsewhere": "This Nyaya account is linked to a different identity-provider account. Ask your office administrator.",
  locked: "Your account is locked after too many failed attempts. Try again later or ask an administrator.",
  provider: "Your identity provider did not complete the sign-in.",
  unavailable: "Single sign-on is not available right now. Try again in a few minutes.",
  failed: "Single sign-on failed. Start again; if it keeps failing, tell your administrator.",
};

export function SignIn({ onSignedIn }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [demo, setDemo] = useState(null);
  const [ticket, setTicket] = useState(null); // set once the password is right and a code is needed
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState(false);
  const { busy, error, setError, run } = useAction();
  const [notice, setNotice] = useState("");
  const [sso, setSso] = useState(null);
  useEffect(() => {
    api.get("/api/auth/demo").then(setDemo).catch(() => {});
    api.get("/api/status").then((s) => { setNotice(s.notice ?? ""); setSso(s.sso ?? null); }).catch(() => {});
    // Back from the identity provider: a code to enter, or what went wrong.
    const q = new URLSearchParams(window.location.search);
    if (q.get("sso") === "code") setTicket(SSO_TICKET);
    const err = q.get("sso_error");
    if (err) setError(SSO_ERRORS[err] ?? SSO_ERRORS.failed);
    if (q.has("sso") || q.has("sso_error")) window.history.replaceState(null, "", window.location.pathname + window.location.hash);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const submit = (e) => {
    e.preventDefault();
    run(async () => {
      const r = await api.post("/api/auth/login", { username, password });
      if (r.mfaRequired) {
        setTicket(r.ticket);
        setPassword("");
        setCode("");
        return;
      }
      onSignedIn(r);
    });
  };
  const submitCode = (e) => {
    e.preventDefault();
    run(async () => {
      // After single sign-on the server holds the ticket in a cookie.
      const res = await fetch("/api/auth/mfa", { method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "nyaya" }, body: JSON.stringify(ticket === SSO_TICKET ? { code } : { ticket, code }) });
      const body = await res.json();
      if (res.ok) return onSignedIn(body);
      if (body.restart) { setTicket(null); setCode(""); setRecovery(false); }
      throw new Error(body.error || "Sign-in failed.");
    });
  };
  const back = () => { setTicket(null); setCode(""); setRecovery(false); setError(null); };
  return (
    <div className="signin">
      {ticket ? (
        <form className="signin-card" onSubmit={submitCode}>
          <div className="wordmark"><span className="wordmark-glyph">N</span><span className="wordmark-text">Nyaya</span></div>
          <h1>Two-step sign-in</h1>
          <p className="small">{recovery ? "Enter one of the recovery codes you saved when you set up two-step sign-in. Each code works once." : "Enter the 6-digit code from the authenticator app on your phone."}</p>
          <label className="field">{recovery ? "Recovery code" : "Code"}
            <input
              autoFocus
              autoComplete="one-time-code"
              inputMode={recovery ? "text" : "numeric"}
              maxLength={recovery ? 11 : 6}
              placeholder={recovery ? "xxxxx-xxxxx" : "123456"}
              className="code-input"
              value={code}
              onChange={(e) => setCode(recovery ? e.target.value : e.target.value.replace(/\D/g, ""))}
            />
          </label>
          <ErrorNote error={error} />
          <button className="btn primary" disabled={busy || (recovery ? code.replace(/[^a-z0-9]/gi, "").length !== 10 : code.length !== 6)}>{busy ? "Checking…" : "Sign in"}</button>
          <div className="row small" style={{ justifyContent: "space-between" }}>
            <button type="button" className="link-btn" onClick={() => { setRecovery(!recovery); setCode(""); setError(null); }}>{recovery ? "Use the authenticator app" : "Lost your phone? Use a recovery code"}</button>
            <button type="button" className="link-btn" onClick={back}>Back</button>
          </div>
          <p className="small muted">No phone and no recovery codes? Your office administrator can reset two-step sign-in for you.</p>
        </form>
      ) : (
        <form className="signin-card" onSubmit={submit}>
          <div className="wordmark"><span className="wordmark-glyph">N</span><span className="wordmark-text">Nyaya</span></div>
          <h1>Sign in</h1>
          <label className="field">Username<input autoFocus autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} /></label>
          <label className="field">Password<input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
          {notice && <p className="signin-notice" role="note"><strong>Notice.</strong> {notice}</p>}
          <ErrorNote error={error} />
          <button className="btn primary" disabled={busy || !username || !password}>{busy ? "Signing in…" : "Sign in"}</button>
          {sso && (
            <>
              <div className="or-line small muted"><span>or</span></div>
              <a className="btn sso-btn" href="/api/auth/sso/start">Sign in with {sso.name}</a>
            </>
          )}
          <p className="small muted">Accounts are created by your office administrator. Five wrong passwords or codes lock an account for 15 minutes. You are signed out after 30 minutes without activity.</p>
        </form>
      )}
      {demo && !ticket && (
        <div className="signin-demo">
          <Notice tone="warn">
            <strong>Demo data.</strong> These accounts exist only for the fictional demo cases. Password for all of them: <code>nyaya-demo-2026</code>. An administrator should create real accounts and remove the demo offices before real use.
          </Notice>
          {demo.offices.map((o) => (
            <div key={o.name} className="signin-office">
              <div className="side-label">{o.name}</div>
              {o.users.map((u) => (
                <button type="button" key={u.username} className="team-chip" onClick={() => { setUsername(u.username); setPassword(""); }}>
                  <Avatar name={u.name} />
                  <div><strong>{u.name}{u.admin ? " · admin" : ""}</strong><span>{u.role} · {u.username}</span></div>
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function PasswordFields({ forced, onDone, onCancel }) {
  const [f, setF] = useState({ current: "", next: "", again: "" });
  const { busy, error, setError, run } = useAction();
  const submit = () => {
    if (f.next !== f.again) return setError("The new passwords do not match.");
    return run(async () => { await api.post("/api/auth/password", { current: f.current, next: f.next }); onDone(); });
  };
  return (
    <>
      {forced && <p className="small">Your administrator set a temporary password. Choose your own before continuing.</p>}
      <label className="field">Current password<input type="password" autoComplete="current-password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} /></label>
      <label className="field">New password (at least 12 characters)<input type="password" autoComplete="new-password" value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} /></label>
      <label className="field">New password again<input type="password" autoComplete="new-password" value={f.again} onChange={(e) => setF({ ...f, again: e.target.value })} /></label>
      <p className="small muted">A phrase of several words is easiest to remember. Common passwords, and ones containing your name or username, are refused.</p>
      <ErrorNote error={error} />
      <div className="modal-actions">
        {onCancel && <button className="btn" onClick={onCancel}>Cancel</button>}
        <button className="btn primary" disabled={busy || !f.current || f.next.length < 12} onClick={submit}>Change password</button>
      </div>
    </>
  );
}

export function ChangePassword({ forced, onClose }) {
  const [done, setDone] = useState(false);
  return (
    <Modal title={forced ? "Choose your own password" : "Change password"} onClose={() => (forced && !done ? null : onClose(done))}>
      {done ? (
        <>
          <p>Password changed. Your other sessions were signed out.</p>
          <div className="modal-actions"><button className="btn primary" onClick={() => onClose(true)}>Continue</button></div>
        </>
      ) : (
        <PasswordFields forced={forced} onDone={() => setDone(true)} onCancel={forced ? null : () => onClose(false)} />
      )}
    </Modal>
  );
}

// The recovery codes, shown once.
function RecoveryCodes({ codes, onDone }) {
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const text = `Nyaya recovery codes\nEach code works once. Keep them somewhere safe and private.\n\n${codes.join("\n")}\n`;
  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "nyaya-recovery-codes.txt";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const copy = async () => { try { await navigator.clipboard.writeText(text); setCopied(true); } catch { /* clipboard blocked */ } };
  return (
    <>
      <p className="small">If you lose your phone, each of these codes signs you in once. <strong>They will not be shown again.</strong> Print them or keep them in a password manager, not on the phone itself.</p>
      <ol className="recovery-codes">{codes.map((c) => <li key={c}><code>{c}</code></li>)}</ol>
      <div className="row">
        <button className="btn" onClick={download}>Download</button>
        <button className="btn" onClick={copy}>{copied ? "Copied" : "Copy"}</button>
      </div>
      <label className="row small" style={{ margin: "12px 0" }}><input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />I have saved these codes somewhere safe.</label>
      <div className="modal-actions"><button className="btn primary" disabled={!saved} onClick={onDone}>Done</button></div>
    </>
  );
}

// Setting up two-step sign-in: scan, confirm with a code, save recovery codes.
function MfaSetupSteps({ onDone, onCancel }) {
  const [setup, setSetup] = useState(null);
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState(null);
  const [me, setMe] = useState(null);
  const { busy, error, run } = useAction();
  useEffect(() => { run(async () => setSetup(await api.post("/api/auth/mfa/setup"))); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const confirm = () => run(async () => {
    const r = await api.post("/api/auth/mfa/enable", { code });
    setCodes(r.recoveryCodes);
    setMe(r.me);
  });
  if (codes) return <RecoveryCodes codes={codes} onDone={() => onDone(me)} />;
  return (
    <>
      <ol className="mfa-steps small">
        <li>Install an authenticator app on your phone if you do not have one (for example Microsoft Authenticator, Google Authenticator or the one your office uses).</li>
        <li>In the app, add an account and scan this code.</li>
      </ol>
      {setup ? (
        <div className="mfa-qr">
          <img alt="QR code to add Nyaya to your authenticator app" src={`data:image/svg+xml;utf8,${encodeURIComponent(setup.qr)}`} />
          <div className="small">
            <div className="muted">Cannot scan? Enter this key in the app:</div>
            <code className="mfa-key">{setup.secret}</code>
            <div className="muted tiny">Time-based, 6 digits, every 30 seconds.</div>
          </div>
        </div>
      ) : !error && <p className="muted small">Preparing…</p>}
      <label className="field">3. Enter the 6-digit code the app shows
        <input className="code-input" autoComplete="one-time-code" inputMode="numeric" maxLength={6} placeholder="123456" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
      </label>
      <ErrorNote error={error} />
      <div className="modal-actions">
        {onCancel && <button className="btn" onClick={onCancel}>Cancel</button>}
        <button className="btn primary" disabled={busy || !setup || code.length !== 6} onClick={confirm}>Turn on two-step sign-in</button>
      </div>
    </>
  );
}

// What a signed-in person must do before anything else (the server refuses
// everything else until then): replace a temporary password, then set up
// two-step sign-in if the office requires it.
export function Gate({ me, onDone, onSignOut }) {
  return (
    <div className="signin">
      <div className="signin-card gate-card">
        <div className="wordmark"><span className="wordmark-glyph">N</span><span className="wordmark-text">Nyaya</span></div>
        {me.gate === "password" ? (
          <>
            <h1>Choose your own password</h1>
            <PasswordFields forced onDone={onDone} />
          </>
        ) : (
          <>
            <h1>Set up two-step sign-in</h1>
            <p className="small">{me.office?.name ?? "Your office"} requires a code from your phone as well as your password. This protects case material even if a password is stolen.</p>
            <MfaSetupSteps onDone={onDone} />
          </>
        )}
        <button className="link-btn small" onClick={onSignOut}>Sign out</button>
      </div>
    </div>
  );
}

// Two-step settings from the account menu.
export function TwoStep({ me, onClose, onChanged }) {
  const [mode, setMode] = useState(null); // setup | codes | off
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [codes, setCodes] = useState(null);
  const { busy, error, run } = useAction();
  const replace = () => run(async () => { setCodes((await api.post("/api/auth/mfa/recovery-codes", { code })).recoveryCodes); setCode(""); });
  const turnOff = () => run(async () => { onChanged(await api.post("/api/auth/mfa/disable", { password, code })); onClose(); });
  return (
    <Modal title="Two-step sign-in" onClose={onClose}>
      {mode === "setup" ? (
        <MfaSetupSteps onDone={(m) => { onChanged(m); onClose(); }} onCancel={() => setMode(null)} />
      ) : codes ? (
        <RecoveryCodes codes={codes} onDone={() => { onChanged(); onClose(); }} />
      ) : me.mfaEnabled ? (
        <>
          <p className="small"><strong>On.</strong> Signing in needs a code from your authenticator app. {me.mfaRecoveryLeft} recovery code{me.mfaRecoveryLeft === 1 ? "" : "s"} left.</p>
          {mode === "codes" && (
            <>
              <label className="field">Current code from your app<input className="code-input" inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} /></label>
              <p className="small muted">Your old recovery codes stop working.</p>
            </>
          )}
          {mode === "off" && (
            <>
              <label className="field">Password<input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
              <label className="field">Current code from your app<input className="code-input" inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} /></label>
            </>
          )}
          {me.mfaRequired && <p className="small muted">Your office requires two-step sign-in. To move it to a new phone, ask an administrator to reset it; you set it up again at your next sign-in.</p>}
          <ErrorNote error={error} />
          <div className="modal-actions">
            {mode ? <button className="btn" onClick={() => { setMode(null); setCode(""); setPassword(""); }}>Cancel</button> : <button className="btn" onClick={onClose}>Close</button>}
            {mode === "codes" ? <button className="btn primary" disabled={busy || code.length !== 6} onClick={replace}>Get new recovery codes</button>
              : mode === "off" ? <button className="btn danger" disabled={busy || code.length !== 6 || !password} onClick={turnOff}>Turn off</button>
                : (
                  <>
                    {!me.mfaRequired && <button className="btn" onClick={() => setMode("off")}>Turn off</button>}
                    <button className="btn primary" onClick={() => setMode("codes")}>New recovery codes</button>
                  </>
                )}
          </div>
        </>
      ) : (
        <>
          <p className="small"><strong>Off.</strong> Add a code from your phone to your password so a stolen password is not enough to open case material.</p>
          <div className="modal-actions">
            <button className="btn" onClick={onClose}>Close</button>
            <button className="btn primary" onClick={() => setMode("setup")}>Set up</button>
          </div>
        </>
      )}
    </Modal>
  );
}

export function AccountMenu({ me, onSignOut, onPassword, onTwoStep }) {
  const [open, setOpen] = useState(false);
  const installable = useInstallable();
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const on = (e) => { if (!ref.current?.contains(e.target)) setOpen(false); };
    window.addEventListener("mousedown", on);
    return () => window.removeEventListener("mousedown", on);
  }, [open]);
  return (
    <div className="account" ref={ref}>
      {open && (
        <div className="account-menu" role="menu">
          <div className="account-office small muted">{me.office?.name}</div>
          {me.admin && <a role="menuitem" href="#/admin" onClick={() => setOpen(false)}><Settings aria-hidden />Office administration</a>}
          <button role="menuitem" onClick={() => { setOpen(false); onPassword(); }}><KeyRound aria-hidden />Change password</button>
          <button role="menuitem" onClick={() => { setOpen(false); onTwoStep(); }}><ShieldCheck aria-hidden />Two-step sign-in: {me.mfaEnabled ? "on" : "off"}</button>
          {installable && <button role="menuitem" onClick={() => { setOpen(false); installApp(); }} title="Open Nyaya in its own window, from the Start menu or taskbar"><MonitorDown aria-hidden />Install Nyaya as an app</button>}
          <button role="menuitem" onClick={onSignOut}><LogOut aria-hidden />Sign out</button>
        </div>
      )}
      <button className="me" onClick={() => setOpen(!open)} aria-expanded={open} title="Account">
        <Avatar name={me.name} />
        <span className="me-text"><strong>{me.name}</strong><span>{me.role}</span></span>
      </button>
    </div>
  );
}
