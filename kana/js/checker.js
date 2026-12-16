// Checker: decides whether a drawing matches a target kana.
// Pure functions only (no page access), so the trainer and the test page share it.
//
// How it compares:
//   1. Normalise: the whole drawing is moved and scaled into a 1 x 1 box,
//      and so is the model kana. Size and position on the pad don't matter.
//      Width and height scale separately (up to the profile's stretch limit),
//      so squashed or stretched writing still lines up.
//   2. Each stroke is re-spaced to the same number of points.
//   3. Stroke distance uses elastic matching (DTW): one part of a stroke can be
//      longer or shorter than the model's without pushing the rest out of line.
//      A form fits if the average stroke distance and the worst stroke are
//      both under the neatness limits, and (on fair/rigorous) each stroke's
//      share of the total length is close to the model's.
//   4. Lookalike check: rejected if another kana with the same stroke count
//      is a clearly better match.
//   5. If it doesn't fit in the drawn order, every reordering and reversal
//      is tried, to tell "right character, wrong order/direction" apart from
//      "messy or wrong character".

const POINTS = 20;              // points per stroke after re-spacing

// Neatness profiles. Lenient matches the old Claude trainer; fair (the default)
// and rigorous were tuned by hand-testing.
//   mean, worst: distance limits in box units (average over strokes, worst single stroke)
//   stretch:     how far width and height may scale apart (2 = up to 2x)
//   band:        elastic matching – how many places (out of 20) a point may slide
//   lengthTol:   stroke length balance – how far each stroke's share of the total
//                length may differ from the model's (0.3 = ±30%); null = off
export const NEATNESS = {
  lenient:  { mean: 0.16, worst: 0.34, stretch: 2,   band: 4, lengthTol: null },
  fair:     { mean: 0.11, worst: 0.24, stretch: 1.5, band: 3, lengthTol: 0.5 },
  rigorous: { mean: 0.06, worst: 0.13, stretch: 1.2, band: 2, lengthTol: 0.3 },
};
const RIVAL_MARGIN = 0.85;      // another kana must score below 85% of the target's score to reject it
const ORDER_MARGIN = 0.6;       // a reordering must score below 60% of the drawn order to count as an order mistake

const SHORT_STROKE = 0.12;      // strokes shorter than this (dots) skip the direction check

// Kana treated as the same drawing (see SPEC: へ/ヘ)
const EQUIVALENT = { 'へ': 'ヘ', 'ヘ': 'へ' };

// ---------- Geometry helpers ----------

// Accepts points as {x, y} (from the pad) or [x, y] (from kana.json)
function toXY(p) {
  return Array.isArray(p) ? { x: p[0], y: p[1] } : { x: p.x, y: p.y };
}

// Moves and scales all strokes into a 1 x 1 box, centred.
// Width and height scale separately, but never more than `stretch` times apart.
function normalise(strokes, stretch) {
  const pts = strokes.map(s => s.map(toXY));
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const s of pts) for (const p of s) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  const size = Math.max(maxX - minX, maxY - minY) || 1;
  const sx = Math.max(maxX - minX, size / stretch);
  const sy = Math.max(maxY - minY, size / stretch);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  return pts.map(s => s.map(p => ({ x: (p.x - cx) / sx, y: (p.y - cy) / sy })));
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

// Elastic distance (DTW) between two re-spaced strokes: each point is matched
// to a nearby point on the other stroke (within `band` places), keeping order.
function gap(a, b, band) {
  const n = a.length, m = b.length;
  let prev = new Float64Array(m + 1).fill(Infinity);
  let cur = new Float64Array(m + 1);
  prev[0] = 0;
  for (let i = 1; i <= n; i++) {
    cur.fill(Infinity);
    for (let j = Math.max(1, i - band); j <= Math.min(m, i + band); j++) {
      const d = Math.hypot(a[i - 1].x - b[j - 1].x, a[i - 1].y - b[j - 1].y);
      cur[j] = d + Math.min(prev[j - 1], prev[j], cur[j - 1]);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[m] / n;
}

// Prepares strokes for comparison: normalised, re-spaced, plus each stroke's
// length and its share of the total length
function prepare(strokes, stretch) {
  const norm = normalise(strokes, stretch);
  const out = norm.map(s => ({ pts: resample(s), len: strokeLength(s) }));
  const total = out.reduce((sum, s) => sum + s.len, 0) || 1;
  for (const s of out) s.share = s.len / total;
  return out;
}

// Model strokes, prepared once per stretch setting and then reused
function modelStrokes(form, stretch) {
  if (!form.cache[stretch]) form.cache[stretch] = prepare(form.raw, stretch);
  return form.cache[stretch];
}

// ---------- Comparison ----------

// Compares drawing and model stroke by stroke, in order.
// Returns the average and worst stroke distance, and per-stroke details.
function compareInOrder(drawn, model, profile) {
  let total = 0, worst = 0, lengthOk = true;
  const strokes = [];
  for (let i = 0; i < model.length; i++) {
    const fwd = gap(drawn[i].pts, model[i].pts, profile.band);
    const rev = gap([...drawn[i].pts].reverse(), model[i].pts, profile.band);
    const isDot = model[i].len < SHORT_STROKE;
    const backwards = !isDot && rev < fwd;
    const d = isDot ? Math.min(fwd, rev) : fwd;
    strokes.push({ fwd, rev, backwards });
    total += d;
    worst = Math.max(worst, d);
    // Stroke length balance (dots skipped: their length varies too much)
    if (profile.lengthTol !== null && !isDot && model.length > 1 &&
        Math.abs(drawn[i].share / model[i].share - 1) > profile.lengthTol) lengthOk = false;
  }
  return { mean: total / model.length, worst, lengthOk, strokes };
}

const fits = (r, profile) => r.mean < profile.mean && r.worst < profile.worst && r.lengthOk !== false;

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
function bestAnyOrder(drawn, model, profile) {
  const n = model.length;
  // gaps[d][m] = best gap of drawn stroke d to model stroke m, and whether it was reversed
  const gaps = drawn.map(d => model.map(m => {
    const fwd = gap(d.pts, m.pts, profile.band);
    const rev = gap([...d.pts].reverse(), m.pts, profile.band);
    const isDot = m.len < SHORT_STROKE;
    return { g: Math.min(fwd, rev), reversed: !isDot && rev < fwd };
  }));
  let best = null;
  for (const perm of permutations(n)) {        // perm[d] = model stroke that drawn stroke d matches
    let total = 0, worst = 0;
    for (let d = 0; d < n; d++) { total += gaps[d][perm[d]].g; worst = Math.max(worst, gaps[d][perm[d]].g); }
    if (!best || total / n < best.mean) best = { mean: total / n, worst, perm };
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
  return { mean: best.mean, worst: best.worst, mistakes };
}

// ---------- Public ----------

// Prepares every kana once, so checks don't redo the work each stroke.
// kanaList: the "kana" array from data/kana.json
export function prepareKana(kanaList) {
  return kanaList.map(k => ({
    char: k.char,
    romaji: k.romaji,
    script: k.script,
    forms: [{ name: 'textbook', raw: k.strokes, count: k.strokes.length, cache: {} }],   // variants come in step 4d
  }));
}

// Checks a drawing against a target.
//   drawnStrokes: array of strokes, each an array of points ({x,y} or [x,y])
//   target:       one entry from prepareKana()
//   all:          the full prepareKana() list (for the lookalike check)
//   options:      { neatness: 'lenient' | 'fair' | 'rigorous' }   (default: fair)
// Returns one of:
//   { status: 'pass', form, score }              score = average stroke distance
//   { status: 'wrong', form, mistakes, score }   right character, wrong order/direction
//   { status: 'wait' }                            could still become a match with more strokes
//   { status: 'no-match' }                        messy or a different character (silent)
export function check(drawnStrokes, target, all, options = {}) {
  const profile = NEATNESS[options.neatness || 'fair'];
  const count = drawnStrokes.length;
  const maxCount = Math.max(...target.forms.map(f => f.count));
  const forms = target.forms.filter(f => f.count === count);

  if (forms.length === 0) return { status: count < maxCount ? 'wait' : 'no-match' };

  const drawn = prepare(drawnStrokes, profile.stretch);
  const model = f => modelStrokes(f, profile.stretch);

  // Best in-order average of every other kana with this stroke count (lookalikes)
  let rival = Infinity;
  for (const k of all) {
    if (k.char === target.char || EQUIVALENT[target.char] === k.char) continue;
    for (const f of k.forms) {
      if (f.count !== count) continue;
      rival = Math.min(rival, compareInOrder(drawn, model(f), profile).mean);
    }
  }
  const beatsRivals = mean => !(rival < mean * RIVAL_MARGIN);

  // 1. Correct order and direction
  let bestPass = null;
  for (const f of forms) {
    const r = compareInOrder(drawn, model(f), profile);
    const ok = fits(r, profile) && !r.strokes.some(s => s.backwards) && beatsRivals(r.mean);
    if (ok && (!bestPass || r.mean < bestPass.score)) bestPass = { status: 'pass', form: f.name, score: r.mean };
  }
  // Similar strokes (like き's two horizontals) can fit even when swapped,
  // so a pass is still an order mistake if a reordering fits clearly better
  if (bestPass) {
    const f = forms.find(f => f.name === bestPass.form);
    const r = bestAnyOrder(drawn, model(f), profile);
    if (r.mistakes.length > 0 && r.mean < bestPass.score * ORDER_MARGIN) {
      return { status: 'wrong', form: f.name, mistakes: r.mistakes, score: r.mean };
    }
    return bestPass;
  }

  // 2. Right character, wrong order or direction
  //    (only if no other kana is a clearly better match in its correct order)
  let bestWrong = null;
  for (const f of forms) {
    const r = bestAnyOrder(drawn, model(f), profile);
    if (fits(r, profile) && beatsRivals(r.mean) && r.mistakes.length > 0) {
      if (!bestWrong || r.mean < bestWrong.score) {
        bestWrong = { status: 'wrong', form: f.name, mistakes: r.mistakes, score: r.mean };
      }
    }
  }
  if (bestWrong) return bestWrong;

  // 3. No match yet
  return { status: count < maxCount ? 'wait' : 'no-match' };
}
