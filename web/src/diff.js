// Word-level diff (longest common subsequence) for comparing revisions and AI
// suggestions. Whitespace is kept as its own token so the output re-joins
// exactly. Very long texts fall back to a paragraph-level diff to stay fast.

const MAX_CELLS = 4_000_000;

function lcsDiff(a, b) {
  const n = a.length;
  const m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  }
  const out = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push(["eq", a[i]]); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push(["del", a[i]]); i++; }
    else { out.push(["add", b[j]]); j++; }
  }
  while (i < n) out.push(["del", a[i++]]);
  while (j < m) out.push(["add", b[j++]]);
  return out;
}

// Group each run of changes into one deletion followed by one addition, so a
// rewritten phrase reads "old words" -> "new words" instead of alternating
// word by word. Whitespace shared inside a run joins both sides.
function group(ops) {
  const out = [];
  let del = "";
  let add = "";
  const flush = () => {
    if (del) out.push(["del", del]);
    if (add) out.push(["add", add]);
    del = "";
    add = "";
  };
  for (let i = 0; i < ops.length; i++) {
    const [op, t] = ops[i];
    if (op === "eq") {
      if ((del || add) && /^\s+$/.test(t) && ops[i + 1] && ops[i + 1][0] !== "eq") {
        del += t;
        add += t;
        continue;
      }
      flush();
      out.push(["eq", t]);
    } else if (op === "del") del += t;
    else add += t;
  }
  flush();
  return out;
}

function merge(ops) {
  const out = [];
  for (const [op, text] of group(ops)) {
    const last = out.at(-1);
    if (last && last.op === op) last.text += text;
    else out.push({ op, text });
  }
  return out;
}

export function diffWords(before = "", after = "") {
  if (before === after) return before ? [{ op: "eq", text: before }] : [];
  // Trim the common prefix/suffix first: most edits touch a small part.
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  while (start > 0 && /\S/.test(before[start - 1])) start--;
  let endA = before.length;
  let endB = after.length;
  while (endA > start && endB > start && before[endA - 1] === after[endB - 1]) { endA--; endB--; }
  while (endA < before.length && /\S/.test(before[endA])) { endA++; endB++; }
  const head = before.slice(0, start);
  const tail = before.slice(endA);
  const split = (s) => s.split(/(\s+)/).filter(Boolean);
  let a = split(before.slice(start, endA));
  let b = split(after.slice(start, endB));
  if (a.length * b.length > MAX_CELLS) {
    a = before.slice(start, endA).split(/(\n+)/).filter(Boolean);
    b = after.slice(start, endB).split(/(\n+)/).filter(Boolean);
  }
  const ops = a.length * b.length > MAX_CELLS ? [["del", a.join("")], ["add", b.join("")]] : lcsDiff(a, b);
  return merge([...(head ? [["eq", head]] : []), ...ops, ...(tail ? [["eq", tail]] : [])]);
}

// Three-way merge by section. `base` is what this user started from, `mine`
// is their unsaved copy, `theirs` is the newer saved revision. A section only
// one side changed takes that side; a section both changed differently keeps
// theirs and is reported as a conflict so nothing is silently lost.
export function mergeSections(base, mine, theirs) {
  const b = new Map(base.map((s) => [s.id, s]));
  const t = new Map(theirs.map((s) => [s.id, s]));
  const m = new Map(mine.map((s) => [s.id, s]));
  const same = (x, y) => !!x && !!y && x.heading === y.heading && x.body === y.body;
  const conflicts = [];
  const sections = theirs.map((s) => {
    const orig = b.get(s.id);
    if (!orig) return s; // they added it
    const my = m.get(s.id);
    if (!my) return same(orig, s) ? null : s; // I removed it; keep it if they changed it
    if (same(my, orig)) return s;
    if (same(s, orig) || same(my, s)) return my;
    conflicts.push(my);
    return s;
  }).filter(Boolean);
  for (const my of mine) if (!b.has(my.id) && !t.has(my.id)) sections.push(my); // I added it
  return { sections, conflicts };
}

// Section-level comparison of two revisions, matched by section id.
export function diffSections(before = [], after = []) {
  const prev = new Map(before.map((s) => [s.id, s]));
  const seen = new Set();
  const rows = after.map((s) => {
    const p = prev.get(s.id);
    seen.add(s.id);
    if (!p) return { id: s.id, change: "added", heading: s.heading, parts: [{ op: "add", text: s.body }] };
    const changed = p.body !== s.body || p.heading !== s.heading;
    return { id: s.id, change: changed ? "edited" : "same", heading: s.heading, headingBefore: p.heading !== s.heading ? p.heading : null, parts: diffWords(p.body, s.body) };
  });
  for (const p of before) if (!seen.has(p.id)) rows.push({ id: p.id, change: "removed", heading: p.heading, parts: [{ op: "del", text: p.body }] });
  return rows;
}
