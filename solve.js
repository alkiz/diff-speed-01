// solve.js — a fast, dependency-free drop-in for makefun-diff 1.0.0.
//
// It returns exactly makefun-diff's answer for every input { old, new }: the
// rule in the house baseline's vendor/makefun-diff/index.js header. Lines are
// cut after every "\n" (a "\r" is part of its line) and a last line with no
// "\n" is a line too; two lines are equal only when the same code units. The
// edit script keeps the common prefix, then the common suffix of the lines
// left; between them Myers's greedy search from the first lines, keeping on
// each diagonal the path reaching furthest into the old text and, when a
// deletion and an insertion reach the same point, the deletion's, never moving
// past either text's end, pruning no edge diagonal, following every run of
// lines equal in both as far as it goes; the first path to reach both ends is
// the script. The patch is the makefun-diff/1 form with hunks of up to 3 kept
// lines of context and runs at most 6 kept lines apart sharing a hunk.
//
// It is faster than the reference because it works on interned line ids
// (plain integers) in typed arrays, allocates nothing in the search's hot
// loop, records the Myers V rows once so the script is recovered by
// backtracking instead of carrying a linked history on every diagonal, and
// ends each middle array with a sentinel id so the snake needs no bounds
// checks at all.

/** The run kinds, as the patch writes them. */
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** The kept lines a hunk shows before and after each change run. */
const CONTEXT = 3;

/** Sentinel ids ending the old and the new middle arrays; no real line id equals either, and they differ from each other. */
const SENTINEL_A = -2147483648;
const SENTINEL_B = -2147483647;

/**
 * A text's lines as integer ids. Equal lines share an id, so the search
 * compares integers, never strings. The Map is shared by both texts of one
 * case, so a line of the old text and the same line of the new text get the
 * same id. Only the last line can end without "\n"; that is folded into its
 * id (as -1 - id) so a bare line never equals a line that ends with one.
 * `parts` keeps the line contents (without "\n") for writing the patch.
 */
function tokenize(text, intern) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  // The last part is a line only when it is not empty: a text ending in "\n"
  // has no line after its last newline, and the empty text has no lines.
  const n = parts[last] === '' ? last : parts.length;
  const bareLast = n > 0 && parts[last] !== '';
  const ids = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const content = parts[i];
    let id = intern.get(content);
    if (id === undefined) {
      id = intern.size;
      intern.set(content, id);
    }
    ids[i] = i === n - 1 && bareLast ? -1 - id : id;
  }
  return { parts, n, ids, bareLast };
}

/**
 * Myers's greedy search on the trimmed middle (a, b: Int32Array line ids of
 * lengths n, m, each ending in its sentinel). Returns the edit script as runs
 * [{ kind, count }] in order (KEEP / DELETE / INSERT, consecutive runs of one
 * kind merged), or [] when the middle is empty. The V row of each d is
 * recorded once; the script is recovered by backtracking from the first
 * (d, k) that reaches both ends, recomputing each step's choice from the V
 * rows with the same rule the forward pass used.
 */
function myers(a, b, n, m) {
  if (n === 0 && m === 0) return [];
  const vRows = [];
  // d = 0: the snake from the first lines (the sentinels stop it at either end).
  let x = 0;
  while (a[x] === b[x]) x++;
  const row0 = new Int32Array(1);
  row0[0] = x;
  vRows.push(row0);
  if (x >= n && x >= m) return [{ kind: KEEP, count: x }];

  let termD = -1;
  let termK = 0;
  const maxD = n + m;
  const kTerm = n - m; // only this diagonal can reach both ends
  for (let d = 1; d <= maxD; d++) {
    const row = new Int32Array(2 * d + 1);
    const prev = vRows[d - 1];
    const prevLen = prev.length;
    const jTerm = kTerm + d;
    for (let j = 0; j <= 2 * d; j += 2) {
      const k = j - d;
      // The (d-1)-points on the neighbouring diagonals; -1 when the diagonal
      // was never reached (an edge slot no earlier d wrote).
      const xDel = j >= 2 ? prev[j - 2] : -1;
      const xIns = j < prevLen ? prev[j] : -1;
      // A move past the end of either text is no candidate (-2). byDel is the
      // deletion's reach into the old text, byIns the insertion's; the
      // deletion wins when both reach the same point.
      const byDel = xDel >= 0 && xDel < n ? xDel : -2;
      const byIns = xIns >= 0 && xIns - k <= m ? xIns - 1 : -2;
      if (byDel === -2 && byIns === -2) {
        row[j] = -1;
        continue;
      }
      let xx = (byDel >= byIns ? byDel : byIns) + 1;
      let y = xx - k;
      // Follow every run of lines equal in both as far as it goes; the
      // sentinels end the run at either text's end, so no bounds checks.
      while (a[xx] === b[y]) {
        xx++;
        y++;
      }
      row[j] = xx;
      if (j === jTerm && xx >= n) {
        termD = d;
        termK = k;
        break;
      }
    }
    vRows.push(row);
    if (termD >= 0) break;
  }
  if (termD < 0) throw new Error('diff-speed: the search ended without reaching both ends');

  // Backtrack from the first (d, k) that reached both ends, collecting the
  // runs in reverse. At each step the choice is recomputed from the V rows
  // with the forward pass's rule (deletion when it reaches at least as far
  // into the old text); the kept lines are the snake between the step and
  // the recorded point.
  const segs = [];
  const pushRev = (kind, count) => {
    if (count <= 0) return;
    const s = segs[segs.length - 1];
    if (s !== undefined && s.kind === kind) s.count += count;
    else segs.push({ kind, count });
  };
  let d = termD;
  let k = termK;
  x = vRows[d][k + d];
  while (d > 0) {
    const prev = vRows[d - 1];
    const iDel = k + d - 2;
    const iIns = k + d;
    const xDel = iDel >= 0 ? prev[iDel] : -1;
    const xIns = iIns < prev.length ? prev[iIns] : -1;
    const byDel = xDel >= 0 && xDel < n ? xDel : -2;
    const byIns = xIns >= 0 && xIns - k <= m ? xIns - 1 : -2;
    if (byDel >= byIns) {
      pushRev(KEEP, x - (xDel + 1));
      pushRev(DELETE, 1);
      x = xDel;
      k = k - 1;
    } else {
      pushRev(KEEP, x - xIns);
      pushRev(INSERT, 1);
      x = xIns;
      k = k + 1;
    }
    d--;
  }
  pushRev(KEEP, x); // the d = 0 snake from the first lines
  segs.reverse();
  return segs;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, t, i) {
  const content = t.parts[i];
  if (i === t.n - 1 && t.bareLast) return `${op}${content}\n%\n`;
  return `${op}${content}\n`;
}

/** makefun-diff 1.0.0's answer for one case's input: its patch, as one JSON string. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const intern = new Map();
  const a = tokenize(input.old, intern);
  const b = tokenize(input.new, intern);
  const n = a.n;
  const m = b.n;
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a.ids[prefix] === b.ids[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a.ids[n - 1 - suffix] === b.ids[m - 1 - suffix]) suffix++;
  const nMid = n - prefix - suffix;
  const mMid = m - prefix - suffix;
  // The middle arrays, each ending in its sentinel so the search's snakes
  // need no bounds checks (a copy: the sentinel sits exactly past the middle).
  const aMid = new Int32Array(nMid + 1);
  aMid.set(a.ids.subarray(prefix, n - suffix));
  aMid[nMid] = SENTINEL_A;
  const bMid = new Int32Array(mMid + 1);
  bMid.set(b.ids.subarray(prefix, m - suffix));
  bMid[mMid] = SENTINEL_B;
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(...myers(aMid, bMid, nMid, mMid));
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', a, at));
      for (let i = 0; i < c.dels; i++) out.push(written('-', a, c.o + i));
      for (let i = 0; i < c.ins; i++) out.push(written('+', b, c.p + i));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', a, at));
  }
  return out.join('');
}
