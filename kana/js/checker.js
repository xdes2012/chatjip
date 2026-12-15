// Checker: decides whether a drawing matches a target kana.
// Pure functions only (no page access), so the trainer and the test page share it.
//
// How it compares:
//   1. Normalise: the whole drawing is moved and scaled into a 1 x 1 box
//      (keeping its proportions), and so is the model kana. Size and position
//      on the pad don't matter.
//   2. Each stroke is re-spaced to the same number of points.
//   3. Stroke distance = average gap between matching points.
//      A form fits if every stroke is closer than the neatness threshold.
//   4. The target must fit better than every other kana with the same
//      stroke count (lookalike check).
//   5. If it doesn't fit in the drawn order, every reordering and reversal
//      is tried, to tell "right character, wrong order/direction" apart from
//      "messy or wrong character".

const POINTS = 20;              // points per stroke after re-spacing

export const NEATNESS = {       // max average gap per stroke, in box units
  lenient: 0.13,
  fair: 0.10,
  rigorous: 0.07,
};

const SHORT_STROKE = 0.12;      // strokes shorter than this (dots) skip the direction check

// Kana treated as the same drawing (see SPEC: へ/ヘ)
const EQUIVALENT = { 'へ': 'ヘ', 'ヘ': 'へ' };

// ---------- Geometry helpers ----------

// Accepts points as {x, y} (from the pad) or [x, y] (from kana.json)
function toXY(p) {
  return Array.isArray(p) ? { x: p[0], y: p[1] } : { x: p.x, y: p.y };
}

// Moves and scales all strokes into a 1 x 1 box, centred, keeping proportions
function normalise(strokes) {
  const pts = strokes.map(s => s.map(toXY));
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const s of pts) for (const p of s) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  const size = Math.max(maxX - minX, maxY - minY) || 1;
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  return pts.map(s => s.map(p => ({ x: (p.x - cx) / size, y: (p.y - cy) / size })));
}

function strokeLength(s) {
  let len = 0;
  for (let i = 1; i < s.length; i++) len += Math.hypot(s[i].x - s[i - 1].x, s[i].y - s[i - 1].y);
  return len;
}

// Re-spaces a stroke to exactly `n` evenly spaced points
function resample(s, n = POINTS) {
  const total = strokeLength(s);
  if (s.length < 2 || total === 0) return Array.from({ length: n }, () => ({ ...s[0] }));
  const step = total / (n - 1);
  const out = [{ ...s[0] }];
  let need = step;          // distance until the next point
  for (let i = 1; i < s.length && out.length < n - 1; i++) {
    let a = s[i - 1];
    const b = s[i];
    let seg = Math.hypot(b.x - a.x, b.y - a.y);
    while (seg >= need && out.length < n - 1) {
      const t = need / seg;
      a = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      out.push(a);
      seg -= need;
      need = step;
    }
    need -= seg;
  }
  out.push({ ...s[s.length - 1] });
  return out;
}

// Average gap between two re-spaced strokes
function gap(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.hypot(a[i].x - b[i].x, a[i].y - b[i].y);
  return sum / a.length;
}

// Prepares strokes for comparison: normalised, re-spaced, plus each stroke's length
function prepare(strokes) {
  const norm = normalise(strokes);
  return norm.map(s => ({ pts: resample(s), len: strokeLength(s) }));
}

// ---------- Comparison ----------

// Compares drawing and model stroke by stroke, in order.
// Returns the worst stroke's gap (the form's score) and per-stroke details.
function compareInOrder(drawn, model) {
  let worst = 0;
  const strokes = [];
  for (let i = 0; i < model.length; i++) {
    const fwd = gap(drawn[i].pts, model[i].pts);
    const rev = gap([...drawn[i].pts].reverse(), model[i].pts);
    const isDot = model[i].len < SHORT_STROKE;
    const backwards = !isDot && rev < fwd;
    strokes.push({ fwd, rev, backwards });
    worst = Math.max(worst, isDot ? Math.min(fwd, rev) : fwd);
  }
  return { score: worst, strokes };
}

// All orderings of [0..n-1]
function permutations(n) {
  if (n === 1) return [[0]];
  const out = [];
  for (const p of permutations(n - 1)) {
    for (let i = 0; i <= p.length; i++) out.push([...p.slice(0, i), n - 1, ...p.slice(i)]);
  }
  return out;
}

// Finds the best way to match drawn strokes to model strokes, ignoring order
// and direction. Returns the score and the mistakes it needed.
function bestAnyOrder(drawn, model) {
  const n = model.length;
  // gaps[d][m] = best gap of drawn stroke d to model stroke m, and whether it was reversed
  const gaps = drawn.map(d => model.map(m => {
    const fwd = gap(d.pts, m.pts);
    const rev = gap([...d.pts].reverse(), m.pts);
    const isDot = m.len < SHORT_STROKE;
    return { g: Math.min(fwd, rev), reversed: !isDot && rev < fwd };
  }));
  let best = null;
  for (const perm of permutations(n)) {        // perm[d] = model stroke that drawn stroke d matches
    let worst = 0;
    for (let d = 0; d < n; d++) worst = Math.max(worst, gaps[d][perm[d]].g);
    if (!best || worst < best.score) best = { score: worst, perm };
  }
  const mistakes = [];
  best.perm.forEach((m, d) => {
    if (m !== d) mistakes.push({ stroke: d + 1, type: 'order', shouldBe: m + 1 });
    else if (gaps[d][m].reversed) mistakes.push({ stroke: d + 1, type: 'direction' });
  });
  // Reversed strokes that are also out of order
  best.perm.forEach((m, d) => {
    if (m !== d && gaps[d][m].reversed) mistakes.push({ stroke: d + 1, type: 'direction' });
  });
  return { score: best.score, mistakes };
}

// ---------- Public ----------

// Prepares every kana once, so checks don't redo the work each stroke.
// kanaList: the "kana" array from data/kana.json
export function prepareKana(kanaList) {
  return kanaList.map(k => ({
    char: k.char,
    romaji: k.romaji,
    script: k.script,
    forms: [{ name: 'textbook', strokes: prepare(k.strokes) }],   // variants come in step 4d
  }));
}

// Checks a drawing against a target.
//   drawnStrokes: array of strokes, each an array of points ({x,y} or [x,y])
//   target:       one entry from prepareKana()
//   all:          the full prepareKana() list (for the lookalike check)
//   options:      { neatness: 'lenient' | 'fair' | 'rigorous' }
// Returns one of:
//   { status: 'pass', form, score }
//   { status: 'wrong', form, mistakes, score }   right character, wrong order/direction
//   { status: 'wait' }                            could still become a match with more strokes
//   { status: 'no-match' }                        messy or a different character (silent)
export function check(drawnStrokes, target, all, options = {}) {
  const limit = NEATNESS[options.neatness || 'lenient'];
  const count = drawnStrokes.length;
  const maxCount = Math.max(...target.forms.map(f => f.strokes.length));
  const forms = target.forms.filter(f => f.strokes.length === count);

  if (forms.length === 0) return { status: count < maxCount ? 'wait' : 'no-match' };

  const drawn = prepare(drawnStrokes);

  // Best in-order score of every other kana with this stroke count (lookalikes)
  let rival = Infinity;
  for (const k of all) {
    if (k.char === target.char || EQUIVALENT[target.char] === k.char) continue;
    for (const f of k.forms) {
      if (f.strokes.length !== count) continue;
      rival = Math.min(rival, compareInOrder(drawn, f.strokes).score);
    }
  }

  // 1. Correct order and direction
  let bestPass = null;
  for (const f of forms) {
    const r = compareInOrder(drawn, f.strokes);
    const ok = r.score <= limit && !r.strokes.some(s => s.backwards) && r.score < rival;
    if (ok && (!bestPass || r.score < bestPass.score)) bestPass = { status: 'pass', form: f.name, score: r.score };
  }
  if (bestPass) return bestPass;

  // 2. Right character, wrong order or direction
  //    (only if no other kana is a better match in its correct order)
  let bestWrong = null;
  for (const f of forms) {
    const r = bestAnyOrder(drawn, f.strokes);
    if (r.score <= limit && r.score < rival && r.mistakes.length > 0) {
      if (!bestWrong || r.score < bestWrong.score) {
        bestWrong = { status: 'wrong', form: f.name, mistakes: r.mistakes, score: r.score };
      }
    }
  }
  if (bestWrong) return bestWrong;

  // 3. No match yet
  return { status: count < maxCount ? 'wait' : 'no-match' };
}
