# Nyaya incident response plan (template)

Fill in every `[bracketed]` item, have it approved by `[the agency head or managing partner]`, and review it every year and after every incident. It covers NIST 800-53 IR-4, IR-6 and IR-8, CJIS Security Policy §5.3, and ABA Formal Opinion 483 for law firms.

This template is not legal advice. Notification duties depend on the data and the jurisdiction. Confirm them with counsel and the CJIS Systems Agency.

| Role | Name | Contact (24 hours) |
|---|---|---|
| Incident lead | `[name]` | `[phone, email]` |
| Nyaya administrator | `[name]` | `[phone, email]` |
| Server / IT operator | `[name or vendor]` | `[phone, email]` |
| CJIS: Local Agency Security Officer (LASO) | `[name]` | `[phone, email]` |
| CJIS: CJIS Systems Officer at the CSA (California DOJ) | `[name]` | `[phone, email]` |
| Counsel / ethics (law firms: general counsel or insurer) | `[name]` | `[phone, email]` |

## 1. What counts as an incident

Any of these, whether confirmed or suspected:

- someone saw or took case material they were not allowed to;
- a stolen or lost laptop, phone or authenticator device of anyone with access;
- an account used by someone other than its owner;
- malware found on a server or on an upload;
- the audit log does not verify, or audit forwarding stops and is not explained;
- the encryption key, a backup or the data folder copied somewhere it should not be;
- case material sent to an outside service without approval.

## 2. How Nyaya raises the alarm

Nyaya sends these to the alert webhook (`NYAYA_ALERT_WEBHOOK`) and records them in the audit log as `security.alert`. Each one goes to the incident lead within `[15 minutes]`.

| Alert | What it may mean | First check |
|---|---|---|
| Account locked | Password guessing on one account | Ask the person; check the sign-in addresses in the audit log |
| Many failed sign-ins | Password guessing across accounts | Which usernames and addresses; block at the firewall if outside |
| Two-step sign-in turned off or reset | Account takeover | Confirm with the person and the administrator who did it |
| New administrator | Privilege escalation | Confirm with the office head |
| Office stopped requiring two-step sign-in | Weakened controls | Confirm with the office head |
| Malware blocked | Infected file from a source or a sender | Who uploaded it and from where; scan their device |
| Audit log check failed | Tampering or corruption | Treat as serious: preserve everything (step 3) |
| Audit forwarding failed | Log system down, or tampering | Restore forwarding; Nyaya resends what was missed |
| Backup failed | No recent restore point | Fix within `[24 hours]` |

## 3. Steps

1. **Record.** Open an incident record: time found, who found it, what was seen. Keep notes with times throughout.
2. **Contain.**
    - End the affected sessions: Office administration, then Sessions, then Sign out. Disabling an account ends all its sessions at once.
    - Disable the affected accounts, and reset their two-step sign-in if a device is lost.
    - If the server itself may be compromised: take it off the network, but do not wipe it.
    - If the encryption key may be exposed: rotate it (`npm run rotate-key`) after preserving evidence.
3. **Preserve evidence.**
    - Check the audit log under Office administration, then Audit integrity, then Check integrity.
    - Keep the copy in the agency's log system (SIEM) and the latest backup.
    - Copy the server's system logs. Do not change them.
4. **Assess.**
    - Which cases, people and records were involved? The audit log shows who viewed, exported or changed what, and when.
    - Was it criminal justice information (CJI)? Personal information covered by a breach-notification law? Client confidential information?
5. **Notify.** Use the deadlines below.
6. **Recover.**
    - If needed, restore from a verified backup (`npm run restore`, which checks a backup before `--apply`).
    - Re-enable accounts only after new passwords and two-step enrolment.
    - Confirm the audit chain verifies.
7. **Learn.** Within `[2 weeks]`, write what happened, why, and what changes. Update this plan and train the people involved.

## 4. Who must be told, and when

| Who | When | Applies to |
|---|---|---|
| Local Agency Security Officer and the CJIS Systems Officer | `[as the CSA requires; promptly, typically within 1 hour of a confirmed CJI incident]` | Any incident involving CJI |
| Affected people (breach notification) | `[per state law; California Civil Code §1798.29 / §1798.82: in the most expedient time possible]` | Personal information as the law defines it |
| State Attorney General | `[per state law; California: if more than 500 residents are notified]` | As above |
| Clients | Promptly, when their confidential information was or may have been disclosed (ABA Formal Opinion 483) | Law firms |
| Insurer | `[per policy]` | If insured |

## 5. Practice

- Run a tabletop exercise `[every year]`, using one of the alerts above as the start.
- Check after each exercise:
    - alerts reach the incident lead;
    - an administrator can end sessions and disable an account in under `[5 minutes]`;
    - a backup restores (`npm run restore` on a spare machine).
