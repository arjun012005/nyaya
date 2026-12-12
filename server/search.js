// BM25 retrieval over a case's passages. Small and dependency-free.
const STOP = new Set(
  "a an and are as at be but by for from had has have he her his i in is it its of on or she that the their them they this to was were what when where which who will with you your did does do not no yes".split(" "),
);

// Light suffix stripping so "arrive", "arrived" and "arriving" match, and
// nouns meet their verbs: observation/observed, identification/identified,
// location/located, information/informed.
const VOWEL = /[aeiou]/;
function cut(t, suffix, min = 3) {
  const rest = t.slice(0, -suffix.length);
  return t.endsWith(suffix) && rest.length >= min ? rest : null;
}
function stem(t) {
  if (/^\d/.test(t) || t.length <= 3) return t;
  let r;
  if ((r = cut(t, "ification"))) t = r;
  else if ((r = cut(t, "ation"))) t = VOWEL.test(r.at(-1)) ? t.slice(0, -3) : r; // creation -> creat (meets created)
  else if ((r = cut(t, "ating")) && !VOWEL.test(r.at(-1))) t = r;
  else if ((r = cut(t, "ated")) && !VOWEL.test(r.at(-1))) t = r;
  else if (t.endsWith("ing") && t.length > 5) t = t.slice(0, -3);
  else if (t.endsWith("ied") && t.length > 4) t = t.slice(0, -3) + "y";
  else if (t.endsWith("ed") && t.length > 4) t = t.slice(0, -2);
  else if (t.endsWith("s") && !t.endsWith("ss") && t.length > 3) t = t.slice(0, -1);
  if ((r = cut(t, "ify"))) t = r;
  else if ((r = cut(t, "ate")) && !VOWEL.test(r.at(-1))) t = r;
  if (t.endsWith("e") && t.length > 4) t = t.slice(0, -1);
  return t;
}

export function tokenize(text) {
  return (text.toLowerCase().match(/[a-z0-9:]+/g) || []).filter((t) => !STOP.has(t) && t.length > 1).map(stem);
}

export function search(passages, query, k = 12) {
  const q = [...new Set(tokenize(query))];
  if (!q.length || !passages.length) return [];
  const docs = passages.map((p) => tokenize(`${p.speaker ?? ""} ${p.text}`));
  const N = docs.length;
  const avg = docs.reduce((s, d) => s + d.length, 0) / N || 1;
  const df = Object.fromEntries(q.map((t) => [t, docs.filter((d) => d.includes(t)).length]));
  const k1 = 1.4;
  const b = 0.75;
  const scored = docs.map((d, i) => {
    let score = 0;
    for (const t of q) {
      const f = d.filter((x) => x === t).length;
      if (!f) continue;
      const idf = Math.log(1 + (N - df[t] + 0.5) / (df[t] + 0.5));
      score += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.length) / avg)));
    }
    return { passage: passages[i], score };
  });
  return scored.filter((s) => s.score > 0).sort((a, b2) => b2.score - a.score).slice(0, k);
}
