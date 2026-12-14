# Nyaya: government compliance implementation plan

Prepared 2026-12-13.

**Target:** CJIS Security Policy v6.0 for criminal justice information (CJI). The CJIS Systems Agency for California is the California DOJ. The plan also covers NIST SP 800-53 Rev. 5 (moderate baseline), NIST SP 800-63B for authentication, and ABA Model Rule 1.6(c) for private firms.

**What software can and cannot do.** No software is "CJIS compliant" by itself. Compliance belongs to a deployment: the software, plus where it runs, plus who runs it, plus the agency's agreements and procedures. The CJIS Systems Agency checks all of that in its audit.

This plan lists:

- what Nyaya now enforces;
- what the hosting team must set up;
- what the agency must do;
- the order to do it in.

---

## 1. Where things stand

| Part | Status |
|---|---|
| Application security controls | **Built and tested.** 241 automated tests and an internal penetration test, with no critical, high or medium findings. |
| CJIS deployment controls (HTTPS, FIPS, key manager, SIEM, backups) | **Supported in the software.** Each must be switched on in the deployment. The CJIS profile refuses to start the server until it is. |
| Agency and organisational controls | **Not software.** Agreements, background checks, training, incident response, physical security, independent assessment. See Phases 0 and 4. |

The **Compliance** tab under Office administration shows the live status of every control below: Met, Attention or Not met, plus the agency's own items.

---

## 2. What Nyaya enforces

NIST SP 800-53 numbering is used, which CJIS v6.0 follows.

| Control | What Nyaya does | Setting |
|---|---|---|
| **IA-2(1)(2)** Multi-factor authentication | Authenticator-app codes (TOTP) on every sign-in. Single-use recovery codes. Administrator reset. Server-side gate until it is set up. | `NYAYA_REQUIRE_MFA=1` (automatic under the CJIS profile) |
| **AC-7** Failed sign-ins | 5 wrong passwords or codes lock the account for 15 minutes. There is also a per-username throttle. | built in |
| **AC-11, AC-12** Session lock and end | Sessions end after 30 minutes idle and 12 hours at most. | `NYAYA_IDLE_MINUTES` (5–30) |
| **AC-8** System use notification | Notice shown before sign-in. | `NYAYA_SIGNIN_NOTICE` (the agency's approved wording) |
| **IA-5** Passwords | 12+ characters, screened against common, weak and personal words and an optional breached-password list. No forced complexity or expiry (NIST 800-63B). Stored as PBKDF2-SHA256 with 600,000 iterations under FIPS or the CJIS profile. Older hashes are upgraded at the next sign-in. | `NYAYA_PASSWORD_BLOCKLIST` |
| **AC-2** Account management | Unique accounts, no shared logins. Admin-only account creation. Temporary passwords must be changed before any other use (enforced on the server). | built in |
| **AC-2(3)** Inactive accounts | Accounts unused for 90 days are disabled automatically. The last administrator is kept and flagged instead. | `NYAYA_INACTIVE_DAYS` |
| **AC-2(j)** Access review | CSV of every account with its access to each case. Administrators confirm the review in the app; it is audited, and flagged after 12 months. | Compliance tab |
| **AC-3, AC-6** Access enforcement and least privilege | Offices are fully separate. Case membership grants edit or view access. Admin-only functions. Pentest found no cross-office or cross-case access. | built in |
| **SC-8** Encryption in transit | HTTPS served directly with TLS 1.2+ and AES-GCM suites only (NIST SP 800-52 Rev. 2), or behind a TLS proxy. HSTS. Secure, HttpOnly, SameSite=Strict cookies. Optional HTTP-to-HTTPS redirect. | `NYAYA_TLS_CERT`, `NYAYA_TLS_KEY`, `NYAYA_HTTP_REDIRECT_PORT`, or `NYAYA_TRUST_PROXY` + `NYAYA_SECURE_COOKIES=1` |
| **SC-13** FIPS 140 cryptography | FIPS mode makes every cryptographic operation use the FIPS-validated OpenSSL module. All algorithms in use are FIPS-approved: AES-256-GCM, SHA-256, HMAC, PBKDF2. | `NYAYA_FIPS=1` (automatic under the CJIS profile) |
| **SC-12** Key management | The data key comes from a key manager or HSM through a command, or from a mounted secret file outside the data folder. `npm run rotate-key` re-encrypts everything with a new key. | `NYAYA_DATA_KEY_COMMAND` or `NYAYA_DATA_KEY_FILE` |
| **SC-28** Encryption at rest | AES-256-GCM on every record and every evidence file. | built in |
| **AU-2, AU-3, AU-12** Audit events | Sign-ins (successful and failed), two-step events, every change to case data, administration, exports, downloads, backups and alerts. Each entry records who, what, when and the target. | built in |
| **AU-9** Protection of audit information | Hash-chained log. The newest hash is kept outside the database. Hourly checkpoints, and an hourly integrity check that raises an alert if it fails. | built in |
| **AU-4, AU-9(2), AU-11** Off-system copy and retention | Every entry is forwarded to the SIEM over syslog (RFC 5424; TLS, TCP or UDP), and/or to a write-once file. A cursor means nothing is lost while the destination is down. Keep the copy at least 1 year. | `NYAYA_SYSLOG`, `NYAYA_SYSLOG_CA`, `NYAYA_AUDIT_EXPORT_FILE` |
| **AU-6, SI-4** Review and alerts | Alerts for: lockouts, bursts of failed sign-ins, two-step resets and removals, new administrators, audit-check failures, forwarding failures and backup failures. Sent to a webhook and to the audit log. | `NYAYA_ALERT_WEBHOOK`, `NYAYA_ALERT_FAILED_SIGNINS` |
| **CP-9, CP-10** Backup and recovery | Scheduled full backups, still encrypted, each with a manifest of hashes. Every backup is restore-tested by decrypting every record and file. Old backups are pruned. `npm run restore` checks a backup and restores it. | `NYAYA_BACKUP_DIR`, `NYAYA_BACKUP_HOURS`, `NYAYA_BACKUP_KEEP` |
| **SA-9, PS-7** Outside services | Under the CJIS profile, Claude and hosted transcription are **off** until the agency confirms a CJIS Security Addendum with the provider. Each office can also switch them off. Self-hosted transcription on the agency network is always allowed. | `NYAYA_OUTSIDE_SERVICES_APPROVED`, Office rules |
| **SC-5** Denial of service | Rate limit per client address on the API. | `NYAYA_RATE_LIMIT` |
| **IA-2, IA-8** Single sign-on | OpenID Connect with the agency's identity provider (Entra ID, Okta, Ping, Login.gov and others): authorization code flow with PKCE, state and nonce. The ID token is fully checked (signature against the provider's keys, RS256/PS256/ES256 only, issuer, audience, expiry, nonce). Multi-factor at the provider counts for Nyaya's two-step requirement; otherwise Nyaya asks for its own code. Accounts are still created by an administrator and are matched once, then bound to the provider's stable subject id. An office can turn passwords off for everyone except administrators. | `NYAYA_OIDC_ISSUER`, `NYAYA_OIDC_CLIENT_ID`, `NYAYA_OIDC_CLIENT_SECRET`, `NYAYA_OIDC_REDIRECT_URI`; Office rules |
| **SI-3** Malicious code protection | Every uploaded file is scanned before it is stored: a ClamAV daemon, or any command-line scanner such as Microsoft Defender. A threat refuses the whole upload, is audited and raises an alert. If the scanner is unreachable, uploads are refused, not stored unscanned. | `NYAYA_CLAMAV` or `NYAYA_SCAN_COMMAND` |
| **SI-10, SC-18** Input and browser hardening | Strict Content Security Policy. Downloads served under a sandbox policy. CSRF protection. Size limits. Safe errors with no stack traces. | built in |
| **MP-6** Disposal | Retention schedule and legal hold. Disposal removes evidence and work product and keeps a signed manifest in the audit log. | Retention tab |

### The CJIS profile

Setting `NYAYA_COMPLIANCE=cjis` makes the server refuse to start, with a list of what is missing, until all of these are in place:

- FIPS mode;
- HTTPS (direct or at a proxy);
- a key held outside the data folder;
- audit forwarding;
- a backup folder outside the data folder;
- virus scanning of uploads;
- two-step sign-in required;
- an idle timeout of 30 minutes or less.

The profile also:

- turns on two-step sign-in for everyone;
- switches password storage to PBKDF2;
- switches off outside AI services until they are approved.

---

## 3. Who does what

| Area | Nyaya (software) | Hosting / IT | Agency |
|---|---|---|---|
| Authentication, sessions, access control | ✅ | Network access (VPN or private network) | Approves who gets accounts |
| Encryption in transit | ✅ supports TLS | Certificate from the agency CA, renewal | — |
| FIPS cryptography | ✅ FIPS-only algorithms, FIPS mode | Node.js on a FIPS-validated OpenSSL (see Phase 1) | — |
| Key management | ✅ key manager integration, rotation | Key manager or HSM, access policy | Approves key custodians |
| Audit | ✅ events, chain, forwarding, alerts | SIEM, 1-year retention, monitoring | Reviews alerts and logs |
| Backups | ✅ scheduled, verified, restore tool | Off-site, immutable storage | Restore drill sign-off |
| Server hardening, patching, anti-malware | — | ✅ | — |
| Physical security | — | ✅ (data centre or gov cloud) | Inspects |
| Agreements, screening, training, incident response | — | Staff sign the Security Addendum | ✅ |
| Independent assessment and audit | — | Supports | ✅ commissions; the CSA audits |

---

## 4. Implementation phases

### Phase 0: Decisions and agreements (weeks 0–2). Owner: agency, with legal.

1. **Choose the hosting:**
   - the agency's own data centre; or
   - a government cloud region whose provider has signed the CJIS Security Addendum with California. AWS GovCloud and Azure Government are examples; check the current California status with the provider and with the DOJ.
2. **Sign the agreements:**
   - a Management Control Agreement, if a non-agency team runs the system;
   - the CJIS Security Addendum, signed by every person and vendor with unescorted logical or physical access.
3. **Decide on AI.** Either keep Claude and hosted transcription switched off for CJI (the default under the profile), or get a CJIS Security Addendum with the provider before setting `NYAYA_OUTSIDE_SERVICES_APPROVED=1`. Self-hosted transcription on the agency network needs no addendum.
4. **Name the people:** a Local Agency Security Officer, Nyaya administrators, key custodians, and who receives alerts.

### Phase 1: Infrastructure (weeks 2–4). Owner: hosting / IT.

1. **Server.** A hardened Linux server, following the CIS Benchmark or a DISA STIG:
   - the operating system in FIPS mode;
   - automatic security patches;
   - endpoint protection;
   - no public internet exposure: reachable only through the agency network or VPN, with multi-factor authentication at the VPN.
2. **FIPS Node.js.** Node.js 22.13+ must use an OpenSSL 3 build with a FIPS 140-validated provider. Two ways:
   - **Option A:** the operating system's own Node.js package on a distribution whose OpenSSL is FIPS-validated, with the system in FIPS mode. Red Hat Enterprise Linux 9 is an example.
   - **Option B:** Node.js built against a shared, FIPS-validated OpenSSL, with `--openssl-shared-config` and an `openssl.cnf` that activates the FIPS provider.

   Then:
   - set `NYAYA_FIPS=1`;
   - check that `node -p "crypto.getFips()"` prints `1`;
   - record the provider's CMVP certificate number for the audit.
3. **TLS.** Get a certificate from the agency CA, then either:
   - set `NYAYA_TLS_CERT` and `NYAYA_TLS_KEY`, and `NYAYA_HTTP_REDIRECT_PORT=80` if wanted; or
   - terminate TLS at a FIPS-mode load balancer and set `NYAYA_TRUST_PROXY=1` and `NYAYA_SECURE_COOKIES=1`.

   Renew certificates before they expire.
4. **Key manager.** Create a 256-bit data key in the key manager or HSM. Point `NYAYA_DATA_KEY_COMMAND` at the command that prints it. The server's identity should be the only one allowed to read it. Examples:
   - `aws secretsmanager get-secret-value --secret-id nyaya/data-key --query SecretString --output text`
   - `az keyvault secret show --vault-name <vault> --name nyaya-data-key --query value -o tsv`
   - `vault kv get -field=key secret/nyaya`
5. **SIEM.** Open a syslog-over-TLS input (RFC 5425, port 6514) and set `NYAYA_SYSLOG=tls://siem.agency.gov:6514`, plus `NYAYA_SYSLOG_CA` if a private CA is used. Keep entries at least **1 year** (CJIS AU-11). Optionally also write `NYAYA_AUDIT_EXPORT_FILE` to write-once (WORM) storage.
6. **Virus scanning.** Run a ClamAV daemon on the agency network with `StreamMaxLength 60M` and current signatures (freshclam). Then set `NYAYA_CLAMAV=tcp://<host>:3310`. On Windows servers, `NYAYA_SCAN_COMMAND` can call Microsoft Defender instead (example in `.env.example`).
7. **Single sign-on.** Register Nyaya as an application ("web", confidential client) at the identity provider:
   - Redirect URI: `https://<nyaya host>/api/auth/sso/callback`.
   - Scopes: `openid profile email`.
   - Require multi-factor in the provider's sign-in policy (a conditional access policy in Entra ID), ideally phishing-resistant (FIDO2 keys, PIV/CAC smart cards), so the token says so (`amr` includes `mfa`, `hwk` or `sc`).
   - Set `NYAYA_OIDC_ISSUER`, `NYAYA_OIDC_CLIENT_ID` and `NYAYA_OIDC_CLIENT_SECRET` (held in the key manager), and `NYAYA_OIDC_REDIRECT_URI`.
   - If the provider marks multi-factor with an `acr` value instead, list it in `NYAYA_OIDC_MFA_ACR`.
8. **Alerts.** Point `NYAYA_ALERT_WEBHOOK` at the security team's incident or chat tool, with `NYAYA_ALERT_WEBHOOK_TOKEN` if needed.
9. **Backups.** Set `NYAYA_BACKUP_DIR` to separate storage, ideally immutable and off-site. Set `NYAYA_BACKUP_KEEP` to match the agency retention schedule.
10. **Process manager.** Run Nyaya as an unprivileged service account under systemd or similar, with the data folder readable only by that account.

### Phase 2: Configure Nyaya (week 4). Owner: Nyaya administrator with IT.

1. Copy `.env.example` to the server's environment and fill in the CJIS settings (example in §5).
2. Stop the server.
3. Run `npm run setup -- --office "<Agency name>" --admin <username> --name "<Full name>" --remove-demo`.
4. Start the server. If the CJIS profile reports anything missing, it lists exactly what.
5. The first administrator signs in, changes the temporary password and sets up two-step sign-in.
6. With single sign-on: give each person their **Single sign-on identity** (usually their work email) when creating their account, and once it works, tick **Sign in with single sign-on only** under Office rules.
7. Under **Office administration**:
   - create accounts with the least access needed;
   - set retention;
   - check the Compliance tab: every software and deployment row should read **Met**.
8. Set `NYAYA_SIGNIN_NOTICE` to the agency's approved text. Add a breached-password list (`NYAYA_PASSWORD_BLOCKLIST`).

### Phase 3: Verify (weeks 5–6). Owners: IT, then an independent assessor.

1. `npm test` (241 tests) and `npm run pentest` against a staging copy, never against live data.
2. **Restore drill:**
   - take a backup (Compliance tab, then **Back up now**);
   - run `npm run restore -- <folder>` on a separate machine with the same key;
   - confirm that cases, evidence and the audit chain are intact.
3. **Key rotation drill** on staging: `npm run rotate-key` with `NYAYA_NEW_DATA_KEY_COMMAND`.
4. **Alert test:** lock a test account and confirm that the security team receives the alert and that the SIEM shows the entries.
5. **Independent penetration test** of the deployed system by a qualified third party. Fix the findings and retest.
6. Collect the evidence for the audit:
   - a Compliance tab export;
   - the FIPS certificate number;
   - the TLS scan result;
   - SIEM retention settings;
   - the restore drill record;
   - the pentest report.

### Phase 4: People and process (in parallel, weeks 0–6). Owner: agency.

1. **Screening (PS-3):** fingerprint-based background checks for everyone with access to CJI, including IT and vendor staff, before access is granted.
2. **Training (AT-2, AT-3):** CJIS security awareness training before access (within 6 months at most) and every year after, at each person's role level.
3. **Written procedures:**
   - account requests and removals (remove leavers the same day);
   - the yearly access review in the Compliance tab;
   - two-step resets only after verifying identity;
   - responding to alerts;
   - incident response and reporting to the CJIS Systems Officer;
   - backup and restore;
   - key custody and rotation;
   - media disposal.
4. **Configuration management:** record the approved settings. Changes go through the agency's change control.

### Phase 5: Go-live and audit (week 7 onwards). Owner: agency.

1. Get the Local Agency Security Officer's approval. Notify or obtain approval from the CJIS Systems Agency as the state requires.
2. Run a pilot with a small group, then roll out.
3. Expect CSA audits about every 3 years, plus the agency's own reviews.

---

## 5. Example CJIS configuration

These settings go in the server's environment or service unit. Never commit the values to git.

```ini
NYAYA_COMPLIANCE=cjis
NYAYA_DATA_DIR=/var/lib/nyaya
NYAYA_DATA_KEY_COMMAND=aws secretsmanager get-secret-value --secret-id nyaya/data-key --query SecretString --output text
NYAYA_TLS_CERT=/etc/nyaya/tls/cert.pem
NYAYA_TLS_KEY=/etc/nyaya/tls/key.pem
PORT=443
NYAYA_HTTP_REDIRECT_PORT=80
NYAYA_SYSLOG=tls://siem.agency.gov:6514
NYAYA_SYSLOG_CA=/etc/nyaya/tls/agency-ca.pem
NYAYA_AUDIT_EXPORT_FILE=/mnt/worm/nyaya/audit.jsonl
NYAYA_ALERT_WEBHOOK=https://alerts.agency.gov/hooks/nyaya
NYAYA_BACKUP_DIR=/mnt/backup/nyaya
NYAYA_BACKUP_HOURS=24
NYAYA_BACKUP_KEEP=30
NYAYA_SIGNIN_NOTICE=<agency approved notice>
NYAYA_PASSWORD_BLOCKLIST=/etc/nyaya/breached-passwords.txt
NYAYA_INACTIVE_DAYS=90
NYAYA_IDLE_MINUTES=30
NYAYA_CLAMAV=tcp://clamav.agency.local:3310
NYAYA_OIDC_ISSUER=https://login.microsoftonline.com/<tenant-id>/v2.0
NYAYA_OIDC_CLIENT_ID=<application id>
NYAYA_OIDC_CLIENT_SECRET=<from the key manager>
NYAYA_OIDC_REDIRECT_URI=https://nyaya.agency.gov/api/auth/sso/callback
NYAYA_OIDC_NAME=Agency account
# Leave unset unless a CJIS Security Addendum covers the AI or transcription provider:
# NYAYA_OUTSIDE_SERVICES_APPROVED=1
```

`NYAYA_COMPLIANCE=cjis` already turns on `NYAYA_REQUIRE_MFA=1` and `NYAYA_FIPS=1`.

---

## 6. Operations calendar

| How often | Task | Where |
|---|---|---|
| Continuously | Alerts reach the security team; the SIEM keeps the log | webhook, SIEM |
| Daily | Automatic verified backup; check the Compliance tab or the alert channel for failures | automatic |
| Weekly | Review sign-in failures and alerts | SIEM, Compliance tab |
| Monthly | Operating system and Node.js security patches; `npm audit`; renew certificates when due | IT |
| Quarterly | Restore drill on a separate machine | `npm run restore` |
| Yearly | Access review and confirmation; security awareness training; key rotation; independent penetration test; policy review | Compliance tab, `npm run rotate-key` |
| On every leaver | Disable the account the same day | People tab |
| On a lost phone | Verify identity, then **Reset two-step** | People tab |

### Runbooks

- **Locked account.** Confirm the person's identity, then **Unlock** on the People tab. A burst of failures from many accounts can mean an attack: involve security.
- **Lost phone.**
  1. Verify identity in person or by a known phone number.
  2. Use **Reset two-step**.
  3. The person sets it up again at their next sign-in.
- **Suspected breach.**
  1. Disable the affected accounts.
  2. Sign out all sessions (Sessions tab).
  3. Preserve the SIEM copy.
  4. Check **Audit integrity**.
  5. Follow the incident response plan and report to the CJIS Systems Officer.
- **Key compromise.**
  1. Rotate the key immediately (`npm run rotate-key`).
  2. Revoke the old key in the key manager once backups made with it are no longer needed.
  3. Review the key manager's access logs.
- **Restore.**
  1. Stop the service.
  2. Run `npm run restore -- <backup folder>`; it checks the backup and changes nothing.
  3. If the check passes, run `npm run restore -- <backup folder> --apply`.
  4. Start the service and check Audit integrity.

---

## 7. Remaining gaps: plan

The 13 December assessment marked some items partly done (🟡) or missing from the app (❌). Most were closed later that day. This is what is left, and its order.

**Phase A: close the remaining app gaps (in progress)**

| # | Gap | Control | Work | Status |
|---|---|---|---|---|
| A1 | No limit on sessions per person | AC-10 | `NYAYA_MAX_SESSIONS` (default 3 under the CJIS profile): a new sign-in ends the person's oldest sessions beyond the limit, audited | Built |
| A2 | Audit entries must survive case disposal for at least a year | AU-11 | Disposal removes case content only; audit entries are kept. A regression test proves it | Built |
| A3 | No automatic checks on each change | CM-3, RA-5, SA-11 | GitHub Actions: `npm ci`, `npm audit --audit-level=high`, `npm test`, `npm run pentest` and a web build on every push and pull request | Built |
| A4 | No written incident-response plan | IR-4, IR-6, IR-8; ABA Op. 483 | `docs/incident-response-plan.md`: a template the agency or firm completes, tied to Nyaya's alerts, audit log and backups | Built |
| A5 | Assessment tables out of date | CA-5 | Tables in the security assessment show today's status | Built |

**Phase B: set up what is built (deployment; no code)**

- Two-step sign-in is built but not switched on: tick "Require two-step sign-in" for each office and have everyone enrol, or rely on the identity provider's multi-factor.
- Single sign-on, virus scanning, HTTPS, FIPS, key manager, log shipping, alerts and backups: §4 and the checklist in §8.

**Phase C: build next (larger; not blockers)**

1. **SCIM provisioning**, so accounts are created and removed from the agency directory automatically. **SAML 2.0** for identity providers without OpenID Connect.
2. **Per-case encryption keys**, so disposal also destroys the case's key (crypto-erase).
3. **CJI labelling** of cases and documents, and export controls by label.
4. **More than one server:** move pending two-step sign-ins and rate-limit counters to a shared store.
5. **SIEM formats:** add CEF or LEEF if the agency's SIEM prefers them to JSON over syslog.

---
## 8. Checklist before go-live

- [ ] Hosting chosen; Management Control Agreement and CJIS Security Addendum signed
- [ ] Decision on AI and transcription recorded (off, or covered by an addendum)
- [ ] Server hardened, operating system in FIPS mode, `crypto.getFips()` = 1, CMVP certificate number recorded
- [ ] TLS certificate from the agency CA; TLS 1.2+ confirmed by scan
- [ ] Data key in a key manager or HSM; no `data/nyaya.key`
- [ ] SIEM receiving entries; 1-year retention set
- [ ] Alerts reaching the security team
- [ ] Virus scanner answering (Compliance tab: "Virus and malware scanning" Met); signatures updating daily
- [ ] Single sign-on working with provider multi-factor; Office rules set to single sign-on only
- [ ] Backups to separate storage; restore drill passed
- [ ] `NYAYA_COMPLIANCE=cjis` set; the server starts; every software and deployment row on the Compliance tab reads Met
- [ ] Demo offices removed; real accounts created with least privilege; the administrator has two-step sign-in
- [ ] Agency sign-in notice and breached-password list configured
- [ ] Background checks and training completed for every user and administrator
- [ ] Written procedures and incident response plan approved
- [ ] Independent penetration test passed
- [ ] Local Agency Security Officer and CJIS Systems Agency approval
