// How much a cited authority counts in the case's own courts: binding,
// persuasive only, possibly not citable, or unclear. Worked out from the
// citation itself (reporter, court parenthetical, statute's jurisdiction),
// so it needs no outside service. It never says whether a case is still good
// law (not overruled, reversed or depublished): that needs a citator, and
// every result says so.
//
// The forum is the state whose courts hear the case (the case's law state);
// the rules are for a state trial court.
import { findCitations, jurisdictionName } from "./law.js";

export const WEIGHTS = {
  binding: "Binding",
  persuasive: "Persuasive only",
  not_citable: "May not be citable",
  depends: "Depends on the question",
  guidance: "Guidance, not authority",
  unclear: "Court unclear",
};

export const GOOD_LAW = "Not checked whether it is still good law (overruled, reversed, depublished). Check it in a citator such as KeyCite or Shepard's.";

const US_SUPREME = /\b\d{1,3}\s+(?:U\.\s?S\.|S\.\s?Ct\.|L\.\s?Ed\.(?:\s?2d)?)\s+\d/;
const FED_CIRCUIT = /\b\d{1,4}\s+F\.(?:\s?(?:2d|3d|4th))?\s+\d|\((?:\d{1,2}(?:st|nd|rd|th)|D\.C\.|Fed\.)\s?Cir\./;
const FED_TRIAL = /\bF\.\s?Supp\.|\((?:[NSEWC]\.D\.|D\.)\s?[A-Z][a-z.]*\s?\d{4}\)/;
const FED_UNPUB = /\bF\.\s?App'?x\b/;
const UNPUBLISHED = /\b\d{4}\s+(?:WL|U\.S\.\s?Dist\.\s?LEXIS|[A-Za-z.]+\s?LEXIS)\s+\d+|\bunpub(?:lished|\.)|\bnonpub(?:lished)?\b|\bnot (?:certified for|officially) publi/i;
const CAL_SUPREME = /\b\d{1,3}\s+Cal\.(?:\s?(?:2d|3d|4th|5th))?\s+\d/;
const CAL_APP = /\b\d{1,3}\s+Cal\.\s?App\.(?:\s?(?:2d|3d|4th|5th))?(?:\s?Supp\.)?\s+\d/;
const CAL_RPTR = /\b\d{1,3}\s+Cal\.\s?Rptr\.(?:\s?(?:2d|3d))?\s+\d/;
const REGIONAL = /\b\d{1,4}\s+(?:P\.|N\.E\.|N\.W\.|S\.E\.|S\.W\.|So\.|A\.|N\.Y\.S\.)(?:\s?(?:2d|3d|4th))?\s+\d/;
// "(Wash. 2001)", "(Tex. Crim. App. 1999)", "(N.Y. App. Div. 2004)": another state's court.
const STATE_PAREN = /\((?:Ala|Alaska|Ariz|Ark|Colo|Conn|Del|D\.C|Fla|Ga|Haw|Idaho|Ill|Ind|Iowa|Kan|Ky|La|Me|Md|Mass|Mich|Minn|Miss|Mo|Mont|Neb|Nev|N\.H|N\.J|N\.M|N\.Y|N\.C|N\.D|Ohio|Okla|Or|Pa|R\.I|S\.C|S\.D|Tenn|Tex|Utah|Vt|Va|Wash|W\.\s?Va|Wis|Wyo|Cal)\.?[^()]{0,30}\d{4}\)/;

function stateOfParen(s) {
  const m = s.match(STATE_PAREN);
  if (!m) return null;
  return /^\(Cal\b/.test(m[0]) ? "CA" : "OTHER";
}

/**
 * Weigh one citation. raw: the citation text; context: the text right after
 * it (where the court and year usually sit); kind: from law.findCitations.
 */
export function weigh({ raw, kind, other = false, candidates = [] }, { forum = "CA", context = "" } = {}) {
  const f = jurisdictionName(forum) || forum;
  const s = `${raw} ${context}`;
  const out = (weight, court, reason) => ({ raw, kind, weight, label: WEIGHTS[weight], court, reason, goodLaw: kind === "case" ? GOOD_LAW : null });
  if (kind === "jury") return out("guidance", "Jury instruction", "Jury instructions state the law for jurors; they are not themselves binding authority. Check the current edition.");
  if (kind === "statute") {
    if (other) return out("persuasive", "Another state's statute", `It does not govern a ${f} prosecution.`);
    const jur = candidates.find((c) => c.jur)?.jur ?? null;
    if (jur === "US") return out("depends", "Federal statute", `Binding where federal law governs; it does not define ${f} crimes.`);
    if (jur === forum) return out("binding", `${f} statute`, `The controlling law in ${f} courts, in its current version.`);
    if (jur) return out("persuasive", `${jurisdictionName(jur)} statute`, `It does not govern a ${f} prosecution.`);
    return out("unclear", "Statute (code not named)", `Binding if it is a ${f} code section; the citation does not say which code.`);
  }
  // Case law
  if (UNPUBLISHED.test(s)) {
    return forum === "CA"
      ? out("not_citable", "Unpublished or not yet reported", "Cited by database number or marked unpublished. A California court may not rely on an unpublished California opinion (Cal. Rules of Court, rule 8.1115); find out whether it was published.")
      : out("unclear", "Unpublished or not yet reported", `Cited by database number or marked unpublished. Check ${f}'s rules on citing unpublished opinions and whether it was later published.`);
  }
  if (US_SUPREME.test(s)) return out("binding", "U.S. Supreme Court", "Binds every court on questions of federal law, including the Constitution.");
  if (FED_UNPUB.test(s)) return out("persuasive", "Federal court of appeals (unpublished)", "Not binding on state courts; an unpublished federal decision carries little weight.");
  if (FED_CIRCUIT.test(s)) return out("persuasive", "Federal court of appeals", `Not binding on ${f} state courts, even on federal questions; persuasive only.`);
  if (FED_TRIAL.test(s)) return out("persuasive", "Federal district court", "A federal trial court decision: persuasive only.");
  if (forum === "CA") {
    if (CAL_APP.test(s)) return out("binding", "California Court of Appeal", "A published Court of Appeal decision binds every California trial court. If appellate decisions conflict, the trial court may choose between them.");
    if (CAL_SUPREME.test(s)) return out("binding", "California Supreme Court", "Binds every California state court.");
    if (CAL_RPTR.test(s)) return out("binding", "California appellate court", "Cal.Rptr. reports both California Supreme Court and published Court of Appeal decisions; either binds a trial court. Add the official citation to tell which.");
  } else if (CAL_SUPREME.test(s) || CAL_APP.test(s) || CAL_RPTR.test(s)) {
    return out("persuasive", "California court", `A California decision: persuasive only in ${f}.`);
  }
  const paren = stateOfParen(s);
  if (paren === "OTHER" || (paren === "CA" && forum !== "CA")) return out("persuasive", "Another state's court", `Not binding in ${f}; persuasive only.`);
  if (REGIONAL.test(s)) return out("unclear", "Regional reporter", `Check which court decided it: a regional reporter carries decisions from several states${forum === "CA" ? ", including the California Supreme Court" : ""}.`);
  return out("unclear", "No reporter citation", "Find the full citation to tell which court decided it.");
}

/**
 * Every authority cited in a piece of text, weighed for the forum. A case
 * name followed closely by its reporter citation ("People v. Smith (2010) 50
 * Cal.4th 1") is one authority.
 */
export function weighText(text, forum = "CA") {
  const s = String(text ?? "");
  const cites = findCitations(s);
  const used = new Set();
  const out = [];
  cites.forEach((c, i) => {
    if (used.has(i)) return;
    let raw = c.raw;
    let end = c.end;
    if (c.kind === "case") {
      const next = cites[i + 1];
      if (next && next.kind === "case" && next.start - c.end <= 25 && /^\s*,?\s*(?:\(\d{4}\)\s*)?,?\s*$/.test(s.slice(c.end, next.start))) {
        used.add(i + 1);
        raw = s.slice(c.start, next.end).trim();
        end = next.end;
      }
    }
    // The court and year sit right after the citation; stop at the next one.
    const nextStart = cites.slice(i + 1).find((x, j) => !used.has(i + 1 + j))?.start ?? s.length;
    const context = s.slice(end, Math.min(end + 60, nextStart));
    out.push(weigh({ ...c, raw: raw.replace(/[.,;:]+$/, "") }, { forum, context }));
  });
  return out;
}
