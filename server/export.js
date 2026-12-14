// Exportable work product: a self-contained, printable HTML report in which
// every reviewed proposition carries its source citation and quoted passage.
import { lawPassage } from "./law.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// Cells that start with = + - @ tab or CR are evaluated as formulas by Excel
// and Sheets. Source names and extracted text come from third parties, so
// such cells are prefixed with an apostrophe (shown as text, not run).
export function toCsv(rows) {
  return rows.map((r) => r.map((v) => {
    let s = String(v ?? "");
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }).join(",")).join("\r\n");
}

const LABEL = {
  direct_conflict: "Direct conflict", changed_recollection: "Changed recollection", omission: "Omission", ambiguity: "Ambiguity",
  different_vantage_point: "Different vantage point", non_comparable_time: "Non-comparable time",
  potentially_exculpatory: "Potentially exculpatory", potential_impeachment: "Potential impeachment", other_review: "Other review",
};

export function renderReport(b) {
  const c = b.case;
  const pById = Object.fromEntries(b.passages.map((p) => [p.id, p]));
  const sById = Object.fromEntries(b.sources.map((s) => [s.id, s]));
  const cited = new Set();
  const cite = (id) => {
    const p = pById[id];
    if (!p) return `<span class="bad">[unresolved ${esc(id)}]</span>`;
    cited.add(id);
    const s = sById[p.sourceId];
    return `<a href="#${esc(id)}" class="cite">${esc(s?.name)}, p.${p.page} ¶${p.para}${p.timecode ? ` @ ${esc(p.timecode)}` : ""}</a>`;
  };

  const reviewed = b.assertions.filter((a) => ["accepted", "edited"].includes(a.status));
  const pendingCount = b.assertions.filter((a) => ["unreviewed", "flagged"].includes(a.status)).length;
  const events = b.events.filter((e) => e.state !== "rejected").sort((x, y) => `${x.date} ${x.time || "99"}`.localeCompare(`${y.date} ${y.time || "99"}`));
  const isPro = c.mode === "prosecution";

  const section = (title, body) => `<section><h2>${title}</h2>${body}</section>`;

  const manifest = `<table><thead><tr><th>Source</th><th>Status</th><th>Pages</th><th>SHA-256</th><th>Custodian / origin</th></tr></thead><tbody>${b.sources.map((s) => `<tr><td>${esc(s.name)}<div class="muted">${esc(s.id)}</div></td><td class="st-${esc(s.status)}">${esc(s.status)}${s.error ? `<div class="muted">${esc(s.error)}</div>` : ""}</td><td>${s.pageCount}</td><td class="mono">${esc(s.sha256.slice(0, 16))}…</td><td>${esc(s.custodian)}<div class="muted">${esc(s.origin)}</div></td></tr>`).join("")}</tbody></table>
  ${(c.expected || []).filter((x) => x.status === "missing").length ? `<p><strong>Expected material not received:</strong></p><ul>${c.expected.filter((x) => x.status === "missing").map((x) => `<li>${esc(x.label)}${x.note ? ` — <span class="muted">${esc(x.note)}</span>` : ""}</li>`).join("")}</ul>` : ""}`;

  const facts = reviewed.length
    ? `<ol class="facts">${reviewed.map((a) => {
      const last = a.history.at(-1);
      return `<li><p>${esc(a.text)} ${a.kind === "inference" ? '<span class="tag">inference</span>' : ""}</p><p class="cites">Source: ${a.support.map(cite).join("; ")}${a.conflicts.length ? ` · <span class="warn">Conflicting: ${a.conflicts.map(cite).join("; ")}</span>` : ""}</p><p class="muted">${esc(a.status)} by ${esc(last?.by)} (${esc(last?.role)}) ${esc(last?.at?.slice(0, 10))}${last?.note ? ` — ${esc(last.note)}` : ""}</p></li>`;
    }).join("")}</ol>`
    : "<p class='muted'>No reviewed assertions yet.</p>";

  const timeline = `<table><thead><tr><th>When</th><th>Event</th><th>State</th><th>Sources (time as stated)</th></tr></thead><tbody>${events.map((e) => `<tr><td class="mono">${esc(e.date)} ${esc(e.time || "—")}</td><td>${esc(e.title)}${e.note ? `<div class="muted">${esc(e.note)}</div>` : ""}</td><td class="ev-${esc(e.state)}">${esc(e.state)}</td><td>${e.supports.map((s) => `${cite(s.passageId)}${s.claimedTime ? ` <span class="muted">“${esc(s.claimedTime)}”</span>` : ""}`).join("<br>")}</td></tr>`).join("")}</tbody></table>`;

  const matrix = b.issues.map((i) => {
    const sup = i.links.filter((l) => l.relation === "supporting");
    const con = i.links.filter((l) => l.relation === "contrary");
    return `<div class="issue"><h3>${esc(i.label)}</h3><p>${esc(i.description)}</p>${i.authority ? `<p class="muted">Authority note: ${esc(i.authority)}</p>` : ""}${(i.lawIds ?? []).length ? `<p class="muted">Law: ${i.lawIds.map((id) => esc(lawPassage(id)?.citation ?? id)).join("; ")}</p>` : ""}
      <div class="cols"><div><h4>Supporting / relevant</h4><ul>${sup.map((l) => `<li>${cite(l.passageId)}</li>`).join("") || "<li class='muted'>None linked</li>"}</ul></div>
      <div><h4>Contrary</h4><ul>${con.map((l) => `<li>${cite(l.passageId)}</li>`).join("") || "<li class='muted'>None linked</li>"}</ul></div>
      <div><h4>Missing</h4><ul>${i.missing.map((m) => `<li>${esc(m)}</li>`).join("") || "<li class='muted'>None noted</li>"}</ul></div>
      <div><h4>Open questions</h4><ul>${i.questions.map((m) => `<li>${esc(m)}</li>`).join("") || "<li class='muted'>None noted</li>"}</ul></div></div></div>`;
  }).join("");

  const cx = `<table><thead><tr><th>Category</th><th>Description</th><th>Sources</th><th>Disposition</th></tr></thead><tbody>${b.contradictions.map((x) => `<tr><td>${esc(LABEL[x.category] || x.category)}</td><td>${esc(x.description)}</td><td>${cite(x.a)}<br>${cite(x.b)}</td><td>${esc(x.disposition)}${x.rationale ? `<div class="muted">${esc(x.rationale)} — ${esc(x.reviewer)}</div>` : ""}</td></tr>`).join("")}</tbody></table>`;

  const dq = isPro ? section("Disclosure review log", `<p class="muted">Items flagged for attorney review. Decisions are made and recorded by the responsible attorney, not by Nyaya.</p><table><thead><tr><th>Material</th><th>Concern</th><th>Status</th><th>Decision record</th></tr></thead><tbody>${b.disclosures.map((d) => `<tr><td>${cite(d.passageId)}<div class="muted">${esc(d.note)}</div></td><td>${esc(LABEL[d.concern] || d.concern)}</td><td>${esc(d.status)}</td><td>${d.decidedBy ? `${esc(d.decidedBy)} ${esc(d.decidedAt?.slice(0, 10))}<div class="muted">${esc(d.rationale)}${d.productionId ? ` · ${esc(d.productionId)}` : ""}</div>` : "<span class='muted'>Awaiting attorney review</span>"}</td></tr>`).join("")}</tbody></table>`) : "";

  // Render facts/timeline first so the appendix knows every cited passage.
  const body = [
    section("Evidence manifest", manifest),
    section("Reviewed propositions", `<p class="muted">Only assertions a reviewer has accepted or edited appear here. ${pendingCount} assertion(s) await review and are excluded.</p>${facts}`),
    section("Chronology", `<p class="muted">Times are shown as each source states them. Disputed events are not silently resolved.</p>${timeline}`),
    section(isPro ? "Elements and issues matrix" : "Issues matrix", matrix),
    section("Contradiction and discrepancy review", cx),
    dq,
  ].join("");

  const appendix = [...cited].map((id) => {
    const p = pById[id];
    const s = sById[p.sourceId];
    return `<div class="passage" id="${esc(id)}"><div class="muted mono">${esc(id)} · ${esc(s?.name)} · p.${p.page} ¶${p.para}${p.timecode ? ` · ${esc(p.timecode)}` : ""}${p.speaker ? ` · ${esc(p.speaker)}` : ""} · sha256 ${esc(s?.sha256.slice(0, 12))}…</div><blockquote>${esc(p.text)}</blockquote></div>`;
  }).join("");

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(c.title)} — Nyaya case report</title>
<style>
body{font:14px/1.55 Georgia,"Times New Roman",serif;color:#1d2433;max-width:1000px;margin:40px auto;padding:0 24px}
h1{font-size:26px;margin:0}h2{font-size:18px;border-bottom:2px solid #1d2433;padding-bottom:4px;margin-top:36px}h3{font-size:15px;margin:16px 0 4px}h4{font:600 11px/1.4 system-ui,sans-serif;text-transform:uppercase;letter-spacing:.06em;color:#5a6478;margin:6px 0}
table{border-collapse:collapse;width:100%;font:13px/1.45 system-ui,sans-serif}th,td{border-bottom:1px solid #dde1e8;padding:6px 8px;text-align:left;vertical-align:top}th{background:#f3f5f8}
.muted{color:#5a6478;font-size:12px}.mono{font-family:ui-monospace,Consolas,monospace;font-size:12px}.cite{color:#0f5b66}.warn{color:#9a5b00}.bad{color:#b3261e}
.tag{font:11px system-ui;background:#fff4d6;border:1px solid #e8c46a;padding:0 5px;border-radius:3px}
.cols{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;font:13px system-ui,sans-serif}.cols ul{padding-left:16px;margin:0}
.issue{border:1px solid #dde1e8;border-radius:6px;padding:4px 14px 12px;margin:12px 0}
.facts li{margin-bottom:10px}.facts p{margin:2px 0}.cites{font:12px system-ui,sans-serif}
.passage{margin:10px 0}blockquote{margin:4px 0 0;padding:6px 12px;border-left:3px solid #0f5b66;background:#f6f8fa}
.banner{font:12px system-ui,sans-serif;background:#fff4d6;border:1px solid #e8c46a;padding:8px 12px;border-radius:6px;margin:16px 0}
.st-failed,.st-unsupported,.st-empty{color:#b3261e}.st-duplicate{color:#9a5b00}.ev-disputed{color:#9a5b00;font-weight:600}
@media print{a{color:inherit;text-decoration:none}section{break-inside:avoid-page}}
</style></head><body>
<p class="muted">Nyaya case report · generated ${esc(new Date().toISOString().slice(0, 16).replace("T", " "))} UTC</p>
<h1>${esc(c.title)}</h1>
<p>${esc(c.caseNumber)} · ${esc(c.jurisdiction)} · ${esc(c.matterType)} · ${esc(c.status)}</p>
<div class="banner">Work product prepared with Nyaya. Every proposition links to its source passage (appendix). AI-assisted material is a starting point for professional review, not a legal conclusion. Verify all authority independently.</div>
${body}
<section><h2>Appendix — cited source passages</h2>${appendix}</section>
</body></html>`;
}
