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
//   4. Shape check (fair/rigorous): curves must stay curves, smooth strokes
//      mustn't have sharp corners, and (rigorous) corners must stay corners.
//   5. Lookalike check: rejected if another kana with the same stroke count
//      is a clearly better match.
//   6. If it doesn't fit in the drawn order, every reordering and reversal
//      is tried, to tell "right character, wrong order/direction" apart from
//      "messy or wrong character".
//
// Each kana has its textbook form (KanjiVG) plus, with strict mode off,
// rule-built variant forms (joined/split strokes, alternative orders) and
// hookless versions of hooked strokes. Strict mode: textbook only, hooks required.

const POINTS = 20;              // points per stroke after re-spacing
const DENSE = 40;               // points per stroke for hook and shape measurements

// Neatness profiles. Lenient matches the old Claude trainer; fair (the default)
// and rigorous were tuned by hand-testing.
//   mean, worst: distance limits in box units (average over strokes, worst single stroke)
//   stretch:     how far width and height may scale apart (2 = up to 2x)
//   band:        elastic matching – how many places (out of 20) a point may slide
//   lengthTol:   stroke length balance – how far each stroke's share of the total
//                length may differ from the model's (0.3 = ±30%); null = off
//   shape:       null = off, or
//                  bow:    a clearly curved model stroke must bow at least this share as much
//                  turn:   a smooth model stroke's sharpest turn must stay under this (degrees)
//                  corner: a sharp model corner needs at least this turn (degrees); null = off
export const NEATNESS = {
  lenient:  { mean: 0.16, worst: 0.34, stretch: 2,   band: 4, lengthTol: null, shape: null },
  fair:     { mean: 0.11, worst: 0.24, stretch: 1.5, band: 3, lengthTol: 0.5,
              shape: { bow: 0.4, turn: 80, corner: null } },
  rigorous: { mean: 0.06, worst: 0.13, stretch: 1.2, band: 2, lengthTol: 0.3,
              shape: { bow: 0.6, turn: 60, corner: 45 } },
};

const CURVED = 0.2;             // a model stroke bowing more than this counts as clearly curved
const SMOOTH = 45;              // a model stroke turning less than this (degrees) counts as smooth
const CORNER = 70;              // a model stroke turning more than this (degrees) has a sharp corner
const SHAPE_MIN_LEN = 0.35;     // shorter strokes (dots, ticks) skip the shape check
const CORNER_MIN_LEN = 0.5;     // ...and strokes shorter than this skip the corner rule
const RIVAL_MARGIN = 0.85;      // another kana must score below 85% of the target's score to reject it
const ORDER_MARGIN = 0.6;       // a reordering must score below 60% of the drawn order to count as an order mistake

const SHORT_STROKE = 0.12;      // strokes shorter than this (dots) skip the direction check

// Kana treated as the same drawing (see SPEC: へ/ヘ)
const EQUIVALENT = { 'へ': 'ヘ', 'ヘ': 'へ' };

// Strokes that end in a hook (hane) in the textbook form, by kana (stroke numbers from 1).
// Strict mode requires these hooks; otherwise they may be dropped.
const HOOKED = {
  'い': [1], 'か': [1], 'き': [3], 'け': [1], 'こ': [1], 'さ': [2], 'せ': [2], 'た': [3],
  'な': [3], 'に': [1], 'は': [1], 'ほ': [1], 'り': [1], 'オ': [2], 'カ': [1], 'ホ': [2],
};

// Variant forms, accepted only with strict mode off (see SPEC).
// Each rule turns the textbook strokes into another accepted form.
// Strokes are { pts, hook } objects so hook marks follow the strokes around.
const join = (s, i) => [...s.slice(0, i), { pts: [...s[i].pts, ...s[i + 1].pts], hook: s[i + 1].hook }, ...s.slice(i + 2)];
const order = (s, ...o) => o.map(n => s[n - 1]);
const splitAtCorner = (s, i) => {
  const k = firstCorner(s[i].pts.map(toXY), 60);          // the stroke's first sharp corner
  return [...s.slice(0, i), { pts: s[i].pts.slice(0, k + 1), hook: false }, { pts: s[i].pts.slice(k), hook: s[i].hook }, ...s.slice(i + 1)];
};
const VARIANTS = {
  'き': [['joined', s => join(s, 2)]],
  'さ': [['joined', s => join(s, 1)]],
  'り': [['joined', s => join(s, 0)]],
  'ふ': [['joined', s => join(s, 0)]],
  'そ': [['split', s => splitAtCorner(s, 0)]],
  'も': [['order', s => order(s, 2, 3, 1)]],
  'せ': [['order', s => order(s, 1, 3, 2)]],
  'や': [['order', s => order(s, 1, 3, 2)]],
  'ゆ': [['order', s => order(s, 2, 1)]],
  'オ': [['order', s => order(s, 2, 1, 3)]],
  'ホ': [['order', s => order(s, 2, 1, 3, 4)]],
  'ヲ': [['joined', s => [{ pts: [...s[0].pts, ...s[2].pts], hook: false }, s[1]]],
         ['order', s => order(s, 1, 3, 2)]],
};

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

const angle = (a, b) => {
  const la = Math.hypot(a.x, a.y), lb = Math.hypot(b.x, b.y);
  if (!la || !lb) return 0;
  return Math.acos(Math.max(-1, Math.min(1, (a.x * b.x + a.y * b.y) / (la * lb)))) * 180 / Math.PI;
};

// Lightly smooths a stroke (moving average) so hand wobble doesn't count as corners
function smooth(r, passes = 2) {
  for (let p = 0; p < passes; p++) {
    r = r.map((q, i) => (i === 0 || i === r.length - 1) ? q : {
      x: (r[i - 1].x + q.x + r[i + 1].x) / 3,
      y: (r[i - 1].y + q.y + r[i + 1].y) / 3,
    });
  }
  return r;
}

// Index of the first turn sharper than `minTurn` degrees (k-point window)
function firstCorner(s, minTurn, k = 2) {
  const r = resample(s, DENSE);
  for (let i = k; i < DENSE - k; i++) {
    const t = angle({ x: r[i].x - r[i - k].x, y: r[i].y - r[i - k].y },
                    { x: r[i + k].x - r[i].x, y: r[i + k].y - r[i].y });
    if (t > minTurn) {
      // walk on to the sharpest point of this corner
      let best = i, bestT = t;
      for (let j = i + 1; j < Math.min(DENSE - k, i + 4); j++) {
        const tj = angle({ x: r[j].x - r[j - k].x, y: r[j].y - r[j - k].y },
                         { x: r[j + k].x - r[j].x, y: r[j + k].y - r[j].y });
        if (tj > bestT) { best = j; bestT = tj; }
      }
      return Math.round(best / (DENSE - 1) * (s.length - 1));
    }
  }
  return Math.floor(s.length / 2);
}

// Finds a hook: a sharp turn in the last 40% of a stroke with a short tail.
// Returns the index where the hook starts, or -1.
function findHook(s, minTurn) {
  const r = resample(s, DENSE);
  let best = { turn: 0, at: -1 };
  for (let i = Math.floor(DENSE * 0.6); i < DENSE - 2; i++) {
    const t = angle({ x: r[i].x - r[i - 2].x, y: r[i].y - r[i - 2].y },
                    { x: r[i + 2].x - r[i].x, y: r[i + 2].y - r[i].y });
    if (t > best.turn) best = { turn: t, at: i };
  }
  const tail = (DENSE - 1 - best.at) / (DENSE - 1);
  if (best.turn < minTurn || tail < 0.06 || tail > 0.35) return -1;
  return Math.round(best.at / (DENSE - 1) * (s.length - 1));
}

// How far a stroke bows away from the straight line between its ends,
// relative to that line's length (0 = straight)
function bow(s) {
  const a = s[0], b = s[s.length - 1];
  const cx = b.x - a.x, cy = b.y - a.y, c = Math.hypot(cx, cy);
  if (c < 0.05) return 1;    // ends meet (a loop): counts as very curved
  let m = 0;
  for (const p of s) m = Math.max(m, Math.abs((p.x - a.x) * cy - (p.y - a.y) * cx) / c);
  return Math.min(1, m / c);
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

// Prepares strokes for comparison: normalised and re-spaced, plus each
// stroke's length, share of the total length, hook and shape measurements.
//   hooks: for model strokes, which strokes have a textbook hook (true/false per stroke)
//          for a drawing, leave out: hooks are looked for in every stroke
function prepare(strokes, stretch, hooks = null) {
  const norm = normalise(strokes, stretch);
  const out = norm.map((s, i) => {
    const len = strokeLength(s);
    const st = { pts: resample(s), len, hooklessLen: len };
    if (len < SHORT_STROKE) return st;     // dots: no hook or shape checks
    // Hook: model strokes use the textbook list; drawings are searched (more loosely)
    const h = hooks ? (hooks[i] ? findHook(s, 40) : -1) : findHook(s, 45);
    st.hook = h >= 0;
    // The stroke without its hook (cut a little before the corner, so the
    // corner itself doesn't count as part of the stroke's shape)
    const body = h >= 0 ? s.slice(0, Math.max(2, h + 1 - Math.round(s.length * 0.05))) : s;
    if (h >= 0 && hooks) { st.hookless = resample(body); st.hooklessLen = strokeLength(body); }
    // For the shape check: smoothed points, and where the hook starts (share of the stroke)
    st.dense = smooth(resample(s, DENSE));
    st.hookAt = h >= 0 ? h / (s.length - 1) : null;
      if (hooks) st.shape = shapeOf(st.dense, edge(len), st.hookAt !== null ? st.hookAt - 0.05 : 1 - edge(len));
    return st;
  });
  const total = out.reduce((sum, s) => sum + s.len, 0) || 1;
  for (const s of out) { s.share = s.len / total; s.hooklessShare = s.hooklessLen / total; }
  return out;
}

// Model strokes, prepared once per stretch setting and then reused
function modelStrokes(form, stretch) {
  if (!form.cache[stretch]) form.cache[stretch] = prepare(form.raw, stretch, form.hooks);
  return form.cache[stretch];
}

// How much of each end of a stroke the shape check leaves out: 10%, or more on
// short strokes, where a landing or lift-off flick is a bigger share
const edge = len => Math.min(0.25, Math.max(0.1, 0.06 / len));

// Bow and sharpest turn of the part of a stroke between `from` and `to`
// (shares of its length). Measured on the middle part only, so the little
// flicks a pen makes when landing or lifting off don't count.
function shapeOf(dense, from, to) {
  const n = dense.length - 1;
  const part = dense.slice(Math.round(n * from), Math.max(Math.round(n * from) + 2, Math.round(n * to) + 1));
  const k = 3;
  let turn = 0;
  for (let i = k; i < part.length - k; i++) {
    turn = Math.max(turn, angle({ x: part[i].x - part[i - k].x, y: part[i].y - part[i - k].y },
                                { x: part[i + k].x - part[i].x, y: part[i + k].y - part[i].y }));
  }
  return { bow: bow(part), turn };
}

// Does a drawn stroke have the same shape character as the model stroke?
function shapeOk(d, m, shape) {
  if (!shape || !m.shape || !d.dense || m.len < SHAPE_MIN_LEN) return true;
  const ms = m.shape;
  // Drawing: where the model has a hook, stop before the hook (whichever comes
  // first: the drawn hook, if one was found, or where the model's hook starts)
  const e = edge(m.len);
  const end = m.hookAt === null ? 1 - e : Math.min(m.hookAt, d.hookAt ?? 1) - 0.05;
  const ds = shapeOf(d.dense, e, end);
  if (ms.bow > CURVED && ds.bow < shape.bow * ms.bow) return false;      // curve drawn too straight
  if (ms.turn < SMOOTH && ds.turn > shape.turn) return false;            // corner on a smooth stroke
  if (shape.corner !== null && m.len >= CORNER_MIN_LEN &&
      ms.turn > CORNER && ds.turn < shape.corner) return false;           // corner rounded off
  return true;
}

// ---------- Comparison ----------

// Compares drawing and model stroke by stroke, in order.
// Returns the average and worst stroke distance, and per-stroke details.
function compareInOrder(drawn, model, profile, strict) {
  let total = 0, worst = 0, lengthOk = true, hooksOk = true, shapesOk = true;
  const strokes = [];
  for (let i = 0; i < model.length; i++) {
    const fwd = strokeGap(drawn[i].pts, model[i], profile, strict);
    const rev = strokeGap([...drawn[i].pts].reverse(), model[i], profile, strict);
    const isDot = model[i].len < SHORT_STROKE;
    if (strict && model[i].hookless && !drawn[i].hook) hooksOk = false;   // strict: hook required
    if (!isDot && !shapeOk(drawn[i], model[i], profile.shape)) shapesOk = false;
    const backwards = !isDot && rev < fwd;
    const d = isDot ? Math.min(fwd, rev) : fwd;
    strokes.push({ fwd, rev, backwards });
    total += d;
    worst = Math.max(worst, d);
    // Stroke length balance (dots skipped: their length varies too much)
    //  (with strict mode off, the hookless length counts too)
    if (profile.lengthTol !== null && !isDot && model.length > 1) {
      const off = share => Math.abs(drawn[i].share / share - 1) > profile.lengthTol;
      if (off(model[i].share) && (strict || !model[i].hookless || off(model[i].hooklessShare))) lengthOk = false;
    }
  }
  return { mean: total / model.length, worst, lengthOk, hooksOk, shapesOk, strokes };
}

// Distance from a drawn stroke to a model stroke; with strict mode off, the
// model's hookless version counts too (a dropped hook)
function strokeGap(pts, m, profile, strict) {
  const g = gap(pts, m.pts, profile.band);
  return !strict && m.hookless ? Math.min(g, gap(pts, m.hookless, profile.band)) : g;
}

const fits = (r, profile) => r.mean < profile.mean && r.worst < profile.worst &&
  r.lengthOk !== false && r.hooksOk !== false && r.shapesOk !== false;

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
function bestAnyOrder(drawn, model, profile, strict) {
  const n = model.length;
  // gaps[d][m] = best gap of drawn stroke d to model stroke m, and whether it was reversed
  const gaps = drawn.map(d => model.map(m => {
    const fwd = strokeGap(d.pts, m, profile, strict);
    const rev = strokeGap([...d.pts].reverse(), m, profile, strict);
    const isDot = m.len < SHORT_STROKE;
    return { g: Math.min(fwd, rev), reversed: !isDot && rev < fwd };
  }));
  let best = null;
  for (const perm of permutations(n)) {        // perm[d] = model stroke that drawn stroke d matches
    let total = 0, worst = 0;
    for (let d = 0; d < n; d++) { total += gaps[d][perm[d]].g; worst = Math.max(worst, gaps[d][perm[d]].g); }
    if (!best || total / n < best.mean) best = { mean: total / n, worst, perm };
  }
  const reversed = best.perm.map((m, d) => gaps[d][m].reversed);
  const mistakes = [];
  best.perm.forEach((m, d) => {
    if (m !== d) mistakes.push({ stroke: d + 1, type: 'order', shouldBe: m + 1 });
    else if (gaps[d][m].reversed) mistakes.push({ stroke: d + 1, type: 'direction' });
  });
  // Reversed strokes that are also out of order
  best.perm.forEach((m, d) => {
    if (m !== d && gaps[d][m].reversed) mistakes.push({ stroke: d + 1, type: 'direction' });
  });
  return { mean: best.mean, worst: best.worst, mistakes, perm: best.perm, reversed };
}

// ---------- Public ----------

// Prepares every kana once, so checks don't redo the work each stroke.
// kanaList: the "kana" array from data/kana.json
export function prepareKana(kanaList) {
  return kanaList.map(k => {
    const hooked = HOOKED[k.char] || [];
    const base = k.strokes.map((pts, i) => ({ pts, hook: hooked.includes(i + 1) }));
    const makeForm = (name, strokes) => ({
      name,
      strict: name === 'textbook',             // allowed in strict mode?
      raw: strokes.map(s => s.pts),
      hooks: strokes.map(s => s.hook),
      count: strokes.length,
      cache: {},
    });
    const forms = [makeForm('textbook', base)];
    for (const [name, rule] of VARIANTS[k.char] || []) forms.push(makeForm(name, rule(base)));
    return { char: k.char, romaji: k.romaji, script: k.script, forms };
  });
}

// Checks a drawing against a target.
//   drawnStrokes: array of strokes, each an array of points ({x,y} or [x,y])
//   target:       one entry from prepareKana()
//   all:          the full prepareKana() list (for the lookalike check)
//   options:      { neatness: 'lenient' | 'fair' | 'rigorous',   (default: fair)
//                   strict: true | false }                         (default: false)
// Returns one of:
//   { status: 'pass', form, score }              score = average stroke distance
//   { status: 'wrong', form, mistakes, score }   right character, wrong order/direction
//   { status: 'wait' }                            could still become a match with more strokes
//   { status: 'no-match' }                        messy or a different character (silent)
export function check(drawnStrokes, target, all, options = {}) {
  const profile = NEATNESS[options.neatness || 'fair'];
  const strict = !!options.strict;
  const allowed = f => !strict || f.strict;
  const count = drawnStrokes.length;
  const maxCount = Math.max(...target.forms.filter(allowed).map(f => f.count));
  const forms = target.forms.filter(f => allowed(f) && f.count === count);

  if (forms.length === 0) return { status: count < maxCount ? 'wait' : 'no-match' };

  const drawn = prepare(drawnStrokes, profile.stretch);
  const model = f => modelStrokes(f, profile.stretch);

  // Matches the drawing to a form in any order and direction, then applies the
  // same length, shape and hook checks as a normal check, so neatness problems
  // never show up as a false "wrong order".
  const anyOrder = f => {
    const r = bestAnyOrder(drawn, model(f), profile, strict);
    const reordered = [];
    r.perm.forEach((m, d) => {
      const pts = drawnStrokes[d].map(toXY);
      reordered[m] = r.reversed[d] ? [...pts].reverse() : pts;
    });
    const c = compareInOrder(prepare(reordered, profile.stretch), model(f), profile, strict);
    return { ...r, lengthOk: c.lengthOk, hooksOk: c.hooksOk, shapesOk: c.shapesOk };
  };

  // Best in-order average of every other kana with this stroke count (lookalikes)
  let rival = Infinity;
  for (const k of all) {
    if (k.char === target.char || EQUIVALENT[target.char] === k.char) continue;
    for (const f of k.forms) {
      if (f.count !== count || !allowed(f)) continue;
      rival = Math.min(rival, compareInOrder(drawn, model(f), profile, strict).mean);
    }
  }
  const beatsRivals = mean => !(rival < mean * RIVAL_MARGIN);

  // 1. Correct order and direction
  let bestPass = null;
  for (const f of forms) {
    const r = compareInOrder(drawn, model(f), profile, strict);
    const ok = fits(r, profile) && !r.strokes.some(s => s.backwards) && beatsRivals(r.mean);
    if (ok && (!bestPass || r.mean < bestPass.score)) bestPass = { status: 'pass', form: f.name, score: r.mean };
  }
  // Similar strokes (like き's two horizontals) can fit even when swapped,
  // so a pass is still an order mistake if a reordering fits clearly better
  if (bestPass) {
    const f = forms.find(f => f.name === bestPass.form);
    const r = anyOrder(f);
    if (r.mistakes.length > 0 && r.mean < bestPass.score * ORDER_MARGIN && fits(r, profile)) {
      return { status: 'wrong', form: f.name, mistakes: r.mistakes, score: r.mean };
    }
    return bestPass;
  }

  // 2. Right character, wrong order or direction
  //    (only if no other kana is a clearly better match in its correct order).
  //    Mistakes are always explained against the textbook form when it has
  //    this many strokes, since that's what the learner is shown.
  let bestWrong = null;
  const textbook = forms.filter(f => f.name === 'textbook');
  for (const f of textbook.length ? textbook : forms) {
    const r = anyOrder(f);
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
