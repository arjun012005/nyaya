# Nyaya security assessment and compliance gap check

13 December 2026, updated at the end of the day. Internal engineering self-assessment of the `main` branch. This is **not** a certification, an independent penetration test, or a CJIS audit. Use it to prepare for those.

The assessment started the day; §7 to §10 record the work that followed. The tables in §3 to §5 show the status at the end of the day.

## Summary

**Current status:** every technical control on the CJIS and NIST checklists below is built into the app and tested. None are partly done or missing. What is left is deployment and the agency's own obligations.

- **Penetration test:** the internal test finds **no critical, high or medium issues**. The only finding is LOW: no Strict-Transport-Security header, which is expected until HTTPS is on. It now runs automatically on every change (CI).
- **Tests:** 241 automated tests; 240 pass and 1 is skipped (it needs a live AI key). They pass on Windows and on GitHub's Linux runners. `npm audit`: 0 vulnerabilities.
- **Built on 13 December 2026:**
  - security hardening: content policy, no caching, sandboxed downloads, password screening, idle timeout, sign-in banner, lockout;
  - two-step sign-in (§7);
  - CJIS deployment controls with a live Compliance tab (§8);
  - single sign-on and virus scanning (§9);
  - session limit, a protected audit log, CI and an incident response plan template (§10).
- **Built but not set up yet:**
  - **Two-step sign-in.** Real offices require it by default, but only the demo offices exist so far and nobody is enrolled.
  - **Single sign-on, virus scanning, HTTPS, FIPS mode, the key manager, log shipping, alerts and backups.** Each needs its settings in the deployment.
  - With `NYAYA_COMPLIANCE=cjis`, the server refuses to start until the mandatory ones are in place.
- **Before government (CJIS) use:**
  1. deploy over HTTPS on agency servers or a CJIS-ready government cloud;
  2. run on a FIPS 140-validated OpenSSL build, with the key in a key manager;
  3. connect the identity provider and a virus scanner; switch on two-step sign-in and enrol everyone;
  4. ship audit logs to the agency's log system and keep them at least one year;
  5. keep outside AI and transcription off unless covered by the agency's CJIS agreement;
  6. the agency's own requirements: CSA agreement, background checks, training, a completed incident response plan, an independent penetration test and the CSA audit.
## 1. What was tested

Run it with `npm run pentest` (`security/pentest.mjs`). It starts a throwaway server (temporary data folder, random port, offline) with the demo offices. It never touches `data/` or port 8787.

| Attack | Signed in as | Result |
|---|---|---|
| Every API route without a session (≈120 routes) | nobody | All refused (401) |
| Every case-scoped route, using the real IDs of a case's sources, assertions, events, contradictions, disclosures, issues, tables, drafts, revisions, incoming documents, chats, messages and audit entries | a colleague in the same office who is not on the case | All refused (404, the same answer as for a case that does not exist) |
| The same | another office's administrator | All refused |
| Office templates and precedents of another office | another office's administrator | Refused |
| Admin routes | a non-admin | Refused (403) |
| Changing another office's accounts | another office's administrator | Refused; another office's accounts are not listed |
| Writes to a case | a member with view-only access | All refused |
| Sending `officeId`, `id` or `members` when creating or editing a case; making yourself admin through a password change | case owner, colleague | Ignored |
| Prototype pollution (`__proto__`, `constructor.prototype`) | case owner | No effect |
| Malformed JSON, a 3 MB body, deeply nested JSON, a malformed session cookie | case owner | Refused with 4xx; no stack traces. **The malformed cookie returned 500: fixed.** |
| Uploading HTML with a script, SVG with `onload`, a `../../` filename, and a formula as a filename | case owner | Stored under a safe name inside the data folder. Downloads are attachments, with `nosniff` and now a sandbox policy. The HTML report escapes the content. No formula injection in CSV exports. |
| Session cookie flags, reuse after logout, session fixation | any | HttpOnly and SameSite=Strict; dead after logout; a cookie chosen by an attacker is never adopted |
| Cross-site requests (`Origin` or `Sec-Fetch-Site` from another site), CORS | any | Refused; no CORS headers |
| Username enumeration through sign-in errors | nobody | The same message for real and unknown usernames |
| Password guessing | nobody | 5 failures pause the username for 1 minute (whether or not it exists); 5 wrong passwords lock a real account for 15 minutes |
| Weak passwords (`password1234`, `summer2026!!`, containing the username) | any | **Accepted before: fixed**, now refused |
| Audit log integrity on a fresh instance | admin | The chain verifies; tampering tests are in `test/history.test.js` |
| Two-step sign-in: ticket used as a cookie, altered ticket, code guessing, temporary-password access (added later in the day) | nobody, case member | All refused (§7) |
| Single sign-on routes without single sign-on set up (added later in the day) | nobody | 404; never a session |

The automated tests (`npm test`: 212 passing at the start of the day, 240 at the end) also cover forgery protection, case access, the audit chain, upload limits, XSS sinks in the web code, and prompt-injection handling.

**What this test does not cover:**
- the deployment (TLS, proxy, operating system, network);
- denial of service at volume;
- the browser beyond the content policy;
- source-code review by a second person;
- social engineering.

Those belong to the independent test below.

## 2. Changes made in the first assessment

| Change | Where |
|---|---|
| Content-Security-Policy on the app: scripts only from Nyaya itself, no plugins, no framing, no form posts elsewhere. Strict policy plus sandbox on the HTML report; sandbox on every download and export. | `server/index.js` |
| `Cache-Control: no-store` on all API responses | `server/index.js` |
| `Permissions-Policy`, `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy`; HSTS when served over HTTPS | `server/index.js` |
| `NYAYA_TRUST_PROXY` and `NYAYA_SECURE_COOKIES` replace blind trust of `X-Forwarded-Proto` | `server/index.js`, `server/auth.js` |
| Sessions end after 30 minutes without activity (`NYAYA_IDLE_MINUTES` can shorten it) | `server/auth.js` |
| Sign-in warning banner (system use notification); an agency sets its approved wording in `NYAYA_SIGNIN_NOTICE` | `server/index.js`, `web/src/Account.jsx` |
| `/api/status` shows only the banner before sign-in | `server/index.js` |
| Password screening (NIST SP 800-63B style): 12–256 characters; common passwords, common words with digits added, sequences, repeated characters and the person's own name or username are refused; `NYAYA_PASSWORD_BLOCKLIST` loads a breached-password list | `server/auth.js` |
| A malformed session cookie no longer crashes requests | `server/auth.js` |
| `npm run pentest` | `security/pentest.mjs` |

## 3. CJIS Security Policy

Prosecution offices handle Criminal Justice Information (CJI), so the FBI CJIS Security Policy applies. In California, the CJIS Systems Agency is the California DOJ, and CLETS policies also apply. This check is written against the policy's control areas as of v5.9.5/v6.0. Confirm against the version your CSA enforces.

Key: ✅ in the app · 🟡 partly · ❌ gap in the app · 🏢 the agency or host's responsibility. Statuses as at the end of 13 December 2026 (§7 to §10); none remain 🟡 or ❌ in the app.

| Area | Requirement (paraphrased) | Status |
|---|---|---|
| Identification & authentication | Unique accounts for each person | ✅ No shared accounts; demo accounts must be removed before real use (the app supports this) |
| | **Multi-factor authentication** for access to CJI (audited since October 2024) | ✅ Authenticator-app codes (TOTP, RFC 6238), required by default for real offices; recovery codes; administrator reset. Single sign-on (OpenID Connect): multi-factor at the identity provider counts, including phishing-resistant keys (FIDO2, PIV/CAC). 🏢 Switch on and enrol everyone; not set up yet |
| | Password rules: minimum length, screened against common or compromised lists, no forced composition or periodic change | ✅ 12+ characters with screening; add a breached list via `NYAYA_PASSWORD_BLOCKLIST` |
| | Lock after at most 5 failed attempts for at least 10 minutes | ✅ 5 attempts, 15 minutes, plus a username pause |
| Access control | Least privilege; access by need to know | ✅ Office isolation, per-case members (edit or view), admin-only office functions, attorney-only decisions |
| | Session lock after at most 30 minutes idle | ✅ 30 minutes (server-side) |
| | System use notification before access | ✅ Banner; set the agency's approved text |
| | Account management: disable inactive accounts, periodic access review | ✅ Accounts unused for 90 days are disabled automatically; an exportable access review that an administrator confirms; at most N sessions per person (`NYAYA_MAX_SESSIONS`) |
| Audit & accountability | Log sign-ins (successful and failed), password and permission changes, access to and changes of records | ✅ Hash-chained, attributed, before/after values |
| | Protect logs from change | ✅ Hash chain, checked hourly, plus an external checkpoint. The store refuses any change or deletion of an entry. Continuous copy to the agency's SIEM or log server over syslog (TLS) or a file (`NYAYA_SYSLOG`, `NYAYA_AUDIT_EXPORT_FILE`) |
| | Keep logs at least 1 year | ✅ Audit entries are never deleted, including when a case is disposed of (tested). 🏢 The agency keeps the off-system copy at least 1 year |
| System & communications protection | Encryption in transit | ✅ Built-in HTTPS (TLS 1.2+, approved ciphers only, HTTP redirect), or a TLS 1.2+ proxy with `NYAYA_TRUST_PROXY` and `NYAYA_SECURE_COOKIES=1`; HSTS is sent automatically. 🏢 The certificate |
| | Malicious code protection | ✅ Every upload is scanned (ClamAV or Microsoft Defender) before it is stored; fail closed. 🏢 Run the scanner with current signatures |
| | Encryption at rest | ✅ AES-256-GCM for every record and file. FIPS mode (`NYAYA_FIPS=1`, on under the CJIS profile) and PBKDF2-HMAC-SHA-256 password hashing. 🏢 Run on a Node build with a FIPS 140-validated OpenSSL provider |
| | Key management | ✅ Key from a key manager or HSM (`NYAYA_DATA_KEY_COMMAND`) or a file outside the data folder; the CJIS profile refuses a key in the data folder; `npm run rotate-key` re-encrypts everything. 🏢 Operate the key manager |
| Third parties | Anyone processing or storing CJI signs the CJIS Security Addendum; personnel screened | ✅ Claude and hosted transcription are off per office unless an administrator allows outside services, and off by default under the CJIS profile. 🏢 Only allow them through a route covered by the agency's CJIS agreement |
| Media & retention | Secure disposal | ✅ Retention with legal hold and attributed disposal |
| Configuration management | Hardened, documented configuration; change control | ✅ Security headers, no framework banner. CI on every change runs `npm audit`, the tests, the web build and the pentest (`.github/workflows/security-checks.yml`) |
| Incident response, contingency | Plans, backups, restore tests | ✅ Scheduled encrypted backups, each restore-tested; `npm run restore`; security alerts. Plan template: `docs/incident-response-plan.md`. 🏢 Complete, approve and exercise the plan |
| Personnel, training, physical | Fingerprint background checks, security awareness training, secure facilities | 🏢 Agency and vendor staff with access to CJI |
| Formal audits | CSA audit, independent penetration test | 🏢 Commission an independent pentest before go-live and yearly |

## 4. NIST SP 800-53 (moderate), beyond CJIS

Government buyers, and cloud hosting under FedRAMP or StateRAMP, will ask for these.

| Control | Status |
|---|---|
| AC-7 failed sign-in handling, AC-8 use notification, AC-11/12 session lock and end | ✅ |
| AC-2(3) disable inactive accounts | ✅ after 90 days (`NYAYA_INACTIVE_DAYS`) |
| AC-10 concurrent session limit | ✅ `NYAYA_MAX_SESSIONS` (3 under the CJIS profile); admins can also see and end sessions |
| IA-2, IA-8 organisational identity (single sign-on) | ✅ OpenID Connect. 🏢 Register with the identity provider |
| SI-3 malicious code protection | ✅ Every upload scanned; fail closed. 🏢 The scanner |
| CM-3 change control, SA-11 developer testing | ✅ CI runs tests, audit, build and pentest on every pull request and on `main` |
| IR-4, IR-8 incident handling and plan | ✅ Alerts and admin tools; plan template `docs/incident-response-plan.md`. 🏢 Complete and exercise it |
| AU-6 review and alerting (e.g. many failed sign-ins) | ✅ Alerts to a webhook and the audit log; forwarding to a SIEM |
| IA-2(1)(2) MFA | ✅ TOTP, or multi-factor at the identity provider through single sign-on. 🏢 Switch on per office and enrol everyone |
| SC-8 TLS, SC-13 FIPS cryptography, SC-12 key management | ✅ in the app (HTTPS with TLS 1.2+, FIPS mode, external key). 🏢 Certificate, FIPS build, key manager |
| SC-28 encryption at rest | ✅ AES-256-GCM; FIPS module in deployment |
| SI-10 input validation, SI-11 error handling | ✅ checked by tests and the pentest |
| RA-5 vulnerability scanning | ✅ `npm audit` and the pentest in CI on every change |
| CM-7 least functionality | ✅ Claude limited per feature; nothing external loaded by the browser |

## 5. Law firms (Nyaya Professional)

| Duty | Status |
|---|---|
| ABA Model Rule 1.6(c) and California Bus. & Prof. Code §6068(e): reasonable efforts to prevent unauthorized disclosure | ✅ Office isolation, encryption, case-level access, audit |
| ABA Formal Opinion 477R: securing client communications | ✅ App side; 🏢 TLS in deployment |
| ABA Formal Opinion 483: breach monitoring and notification | ✅ Alerts, audit trail and a response plan template (`docs/incident-response-plan.md`). 🏢 The firm completes and approves the plan |
| ABA Formal Opinion 512 (2024): generative AI. Confidentiality, competence, verification, client consent where needed | ✅ Claude off per feature; every claim cites the record and is checked; drafts are attributed and human-approved. 🏢 The firm decides on consent and checks the AI provider's data terms |
| Vendor due diligence (firms usually ask for SOC 2 Type II) | 🏢 Needs an audit of the hosting and operations |

## 6. Recommended order of work

All software items in the first assessment's list are done:

1. ~~Multi-factor authentication~~ (§7) and ~~single sign-on~~ (§9).
2. ~~Inactive-account disable and an access-review export~~ (§8).
3. ~~Audit log off-system, protected from disposal, with alerts~~ (§8, §10).
4. ~~FIPS mode~~ and ~~a key from a KMS or HSM, with rotation~~ (§8).
5. ~~Scheduled encrypted backups with a restore test~~ (§8).
6. ~~CI~~ (§10).
7. ~~Deployment guide~~ (`docs/compliance-implementation-plan.md`).

**Next:**
1. Deploy and set up each control; the go-live checklist is in `docs/compliance-implementation-plan.md` §8.
2. Independent penetration test and the CSA's review before any real CJI goes in.
3. Later features: SCIM provisioning and SAML, per-case encryption keys, CJI labelling, a shared store for several servers.
## 7. Addendum: two-step sign-in (added 2026-12-13)

**How it works**
- Authenticator-app codes (TOTP, RFC 6238): 6 digits, 30-second steps, one step of clock drift allowed either way. Each code works once.
- Sign-in has two steps. A correct password returns only a short-lived ticket (5 minutes, kept in memory, 5 tries). There is no session cookie until the code is right.
- Wrong codes count toward the same lockout as wrong passwords: 5 failures lock the account for 15 minutes.
- 10 single-use recovery codes are shown once. Only their hashes are stored. Using one is recorded in the audit log.
- The secret is stored in the encrypted store. It never appears in any response, and the tests and pentest check this.

**Who must use it**
- Real offices require it by default. Demo offices do not, unless an administrator turns it on.
- An administrator can require it under Office rules. `NYAYA_REQUIRE_MFA=1` forces it everywhere, and then it cannot be switched off in the app.
- **Enforced on the server.** Someone who must set it up, or must replace a temporary password, can reach only that setup. Every other API call returns 403.

**Administration**
- If a phone is lost, the administrator resets two-step sign-in. That signs the person out, and they set it up again at their next sign-in. Administrators cannot reset their own.
- Turning two-step sign-in on, or changing a password, ends the person's other sessions.
- These events go to the audit log: turned on, turned off, recovery codes replaced or used, reset by an administrator, and password accepted while waiting for the code.

**Testing**
- `test/mfa.test.js` covers:
  - the RFC test values;
  - password alone is refused;
  - the ticket is not a session;
  - replay and recovery-code reuse;
  - lockout after 5 wrong codes;
  - the office requirement and gate;
  - administrator reset;
  - the temporary-password gate;
  - no secrets in responses.
- `npm run pentest` attacks the two-step sign-in in four ways: the ticket used as a cookie, an altered ticket, guessing codes, and access with a temporary password. It also scans responses for secrets. **Results:** no findings apart from the expected LOW finding for HSTS over HTTP.

**Still open** (updated at the end of the day)
- ~~Phishing-resistant authentication and SSO~~: done through single sign-on (§9); multi-factor at the provider, including FIDO2 keys and smart cards, counts.
- ~~An alert to a SIEM on lockouts~~: done (§8).
- Pending-sign-in tickets live in memory, which is fine for a single server. Several servers would need a shared store.

## 8. Addendum: deployment controls (added 2026-12-13)

The remaining technical blockers are now supported in the software. Each is switched on in the deployment and shown on the **Compliance** tab. With `NYAYA_COMPLIANCE=cjis`, the server refuses to start until the mandatory ones are in place.

| Former blocker | Now |
|---|---|
| FIPS 140 cryptography | FIPS mode (`NYAYA_FIPS=1`); passwords stored with PBKDF2-SHA256 under FIPS. Needs a Node.js on a FIPS-validated OpenSSL. |
| Key outside the data folder | `NYAYA_DATA_KEY_COMMAND` (key manager or HSM) or `NYAYA_DATA_KEY_FILE`; `npm run rotate-key`. |
| TLS deployment | Built-in HTTPS (TLS 1.2+, AES-GCM only), HTTP redirect, or a TLS proxy. |
| Outside AI without an addendum | Off under the CJIS profile until approved; per-office switch. |
| Audit log off-system, 1 year | Syslog (TLS) to a SIEM and/or a write-once file, with no gaps. |
| Alerting | Webhook and audit alerts for lockouts, failed-sign-in bursts, resets and failures. |
| Inactive accounts, access review | Automatic disable after 90 days; CSV review with yearly confirmation. |
| Backups with a restore test | Scheduled, verified backups; `npm run restore`. |

**Testing**
- `test/compliance-unit.test.js` and `test/compliance-server.test.js`: 13 tests, including real HTTPS, a syslog receiver, an alert webhook, a restore and the CJIS start-up refusal.
- Full suite: 231 pass, 1 skipped.
- Pentest: only the expected LOW finding (no HSTS over plain HTTP).

**What remains** is organisational: agreements, screening, training, the incident response plan, an independent penetration test and the CSA audit. The recommended software additions, SSO and malware scanning, were built afterwards (§9). See `docs/compliance-implementation-plan.md`.

## 9. Addendum: single sign-on and virus scanning (added 2026-12-13)

**Single sign-on (IA-2, IA-8)**
- Uses OpenID Connect: the authorization code flow with PKCE, state and nonce. The ID token is fully verified, and only RS256, PS256 or ES256 signatures are accepted.
- Multi-factor done at the identity provider satisfies Nyaya's two-step requirement.
- Each account is bound to the provider's stable subject id, so a reassigned email address cannot take over an account.
- An office can turn on "single sign-on only". Administrators keep password plus two-step sign-in as the way in if the provider is down.
- The tests (`test/sso-scan.test.js`) use a fake identity provider that signs real tokens. Refused cases:
  - wrong audience, issuer or nonce;
  - expired, future-dated or subject-less tokens;
  - a forged signature, an unknown key, `alg: none` and HS256;
  - a missing or forged state;
  - a replayed callback;
  - a subject linked to someone else.

**Virus scanning (SI-3)**
- Every upload route scans with ClamAV (INSTREAM) or a command-line scanner such as Microsoft Defender before anything is stored.
- A threat refuses the whole upload, is audited and raises an alert.
- If the scanner is unreachable, uploads are refused (fail closed).
- The CJIS profile requires a scanner before the server starts.

**Results**
- 239 tests: 238 pass, 1 skipped (needs an API key).
- Pentest: only the expected LOW finding (no HSTS over HTTP).

## 10. Addendum: remaining gaps closed (added 2026-12-13)

| Gap | Control | Now |
|---|---|---|
| No limit on sessions per person | AC-10 | `NYAYA_MAX_SESSIONS` (3 under the CJIS profile). A new sign-in ends the oldest sessions beyond the limit, and the audit log records it. Shown on the Compliance tab |
| Audit entries could in principle be changed by code | AU-9, AU-11 | The store refuses any change or deletion of an audit entry. A test proves a disposed case keeps its full audit trail |
| No automatic checks on each change | CM-3, RA-5, SA-11 | `.github/workflows/security-checks.yml` runs `npm audit`, the tests, the web build and the pentest on every pull request and on `main`. The first run passed on Linux |
| No written incident response plan | IR-4, IR-6, IR-8; ABA Op. 483 | `docs/incident-response-plan.md`, a template tied to Nyaya's alerts, admin tools, audit log and backups |

**Results**
- 241 tests: 240 pass, 1 skipped (needs an API key), on Windows and in CI.
- Pentest: only the expected LOW finding (no HSTS over HTTP).
- `npm audit`: 0 vulnerabilities.
