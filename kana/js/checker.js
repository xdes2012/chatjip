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

import { toXY, normalise, strokeLength, resample, smooth, angle, turnAt, bow, dtw } from './geometry.js';

// ======================= Tuning =======================
// Every adjustable number lives here.

// Neatness profiles. Lenient matches the old Claude trainer; fair (the default)
// and rigorous were tuned by hand-testing.
//   mean, worst: distance limits in box units (average over strokes, worst single stroke)
//   stretch:     how far width and height may scale apart (2 = up to 2x)
//   band:        elastic matching – how many places (out of 20) a point may slide
//   lengthTol:   stroke length balance – how far each stroke's share of the total
//                length may differ from the model's (0.3 = ±30%); null = off
//   endTol:      each stroke's ends must sit where its own shape says, within this
//                distance (start-to-end span compared with the model's); a stroke may
//                run on past an end in the same direction if the extra part crosses nothing
//   hookDir:     a drawn hook must point within this many degrees (either side) of the
//                model's; null = not checked (strict mode then still uses STRICT_HOOK_DIR)
//   shape:       null = off, or
//                  bow:    a clearly curved model stroke must bow at least this share as much
//                  square: squarishness, judged section by section against the model (see squarish()):
//                          excess – how many degrees sharper than the model a corner may be
//                          bunch  – how much more bunched into a few corners the turning may be
//                  corner: a sharp model corner needs at least this turn (degrees); null = off
// Rigorous's mean/worst are a stopgap: once a second handwriting set exists (SPEC:
// font-based forms), other neat styles can match their own form and these can tighten again.
export const NEATNESS = {
  lenient:  { mean: 0.16, worst: 0.34, stretch: 2,   band: 4, lengthTol: null, endTol: 0.35,
              hookDir: null, shape: null },
  fair:     { mean: 0.11, worst: 0.24, stretch: 1.5, band: 3, lengthTol: 0.5, endTol: 0.25,
              hookDir: 60, shape: { bow: 0.4, square: { excess: 35, bunch: 0.2 }, corner: null } },
  rigorous: { mean: 0.075, worst: 0.16, stretch: 1.2, band: 2, lengthTol: 0.3, endTol: 0.25,
              hookDir: 45, shape: { bow: 0.6, square: { excess: 25, bunch: 0.15 }, corner: 45 } },
};

// Matching
const POINTS = 20;              // points per stroke after re-spacing (for distances)
const SHORT_STROKE = 0.12;      // strokes shorter than this (dots) skip the direction, hook and shape checks
const RIVAL_MARGIN = 0.85;      // another kana must score below 85% of the target's score to reject it
const CROSS_SCRIPT_MARGIN = 0.7; // ...or below 70% for a kana from the other script (styles overlap, e.g. う/ラ)
const ORDER_MARGIN = 0.6;       // a reordering must score below 60% of the drawn order to count as an order mistake

// Hooks (hane)
const DENSE = 40;               // points per stroke for hook and shape measurements
const HOOK_FROM = 0.6;          // a hook's corner is looked for in the last 40% of a stroke
const HOOK_TURN_MODEL = 40;     // corner sharpness (degrees) that counts as the model's hook
const HOOK_TURN_DRAWN = 45;     // ...and as a hook in a drawing (a bit stricter, to ignore wobble)
const HOOK_TAIL_MIN = 0.06;     // a hook's tail is 6–35% of the stroke
const HOOK_TAIL_MAX = 0.35;
const HOOK_CUT = 0.05;          // the hookless stroke stops this share before the hook's corner
const STRICT_HOOK_DIR = 90;     // strict mode, where the neatness level doesn't check direction
const FLICK_SHARE = 0.5;        // a drawn hook under half the model hook's length may be a flick after the real one
const HOOK_DIR_MIN_LEN = 0.05;  // with strict off, drawn hooks shorter than this (a pen-lift flick) aren't direction-checked

// Shape check
const SMOOTH_PASSES = 2;        // smoothing before measuring turns, so wobble isn't a corner
const TURN_WINDOW = 3;          // turns are measured over this many points either side (of 40)
const CURVED = 0.2;             // a model stroke bowing more than this counts as clearly curved
const SQUARE_EDGE = 0.2;        // squarishness ignores the first and last 20% of a stroke (pen flicks)
const SQUARE_WINDOW = 4;        // squarishness: the model is checked this many points (of 40) either side
const SQUARE_CORNER = 55;       // a drawn corner sharper than this (degrees)...
const SQUARE_MODEL_SMOOTH = 35; // ...where the model turns less than this nearby is an extra side
const SQUARE_MIN_BOW = 0.08;     // straight model strokes (bow below this) aren't judged for squarishness
const SQUARE_MIN_TURNING = 60;  // squarishness is only judged where the model turns at least this much in total
const CORNER = 70;              // a model stroke turning more than this (degrees) has a sharp corner
const SHAPE_MIN_LEN = 0.35;     // shorter strokes (dots, ticks) skip the shape check
const CORNER_MIN_LEN = 0.5;     // ...and strokes shorter than this skip the corner and squarishness rules
// Each end of a stroke left out of the shape check (pen landing / lift-off flicks):
// 10%, more on short strokes where a flick is a bigger share, at most 25%
const edge = len => Math.min(0.25, Math.max(0.1, 0.06 / len));

// Variants
const SPLIT_TURN = 60;          // そ's split point: its first corner sharper than this (degrees)

// ======================= Kana data rules =======================

// Kana treated as the same drawing (see SPEC: へ/ヘ)
const EQUIVALENT = { 'へ': 'ヘ', 'ヘ': 'へ' };

// Strokes that end in a hook (hane) in the textbook form, by kana (stroke numbers from 1).
// Strict mode requires these hooks; otherwise they may be dropped.
const HOOKED = {
  'い': [1], 'う': [1], 'え': [1], 'か': [1], 'き': [3], 'け': [1], 'こ': [1], 'さ': [2], 'せ': [2], 'た': [3],
  'な': [3], 'に': [1], 'は': [1], 'ほ': [1], 'り': [1], 'オ': [2], 'カ': [1], 'ホ': [2],
};

// Variant forms, accepted only with strict mode off (see SPEC).
// Each rule turns the textbook strokes into another accepted form.
// Strokes are { pts, hook } objects so hook marks follow the strokes around.
const join = (s, i) => [...s.slice(0, i), { pts: [...s[i].pts, ...s[i + 1].pts], hook: s[i + 1].hook }, ...s.slice(i + 2)];
const order = (s, ...o) => o.map(n => s[n - 1]);
const splitAtCorner = (s, i) => {
  const k = firstCorner(s[i].pts.map(toXY), SPLIT_TURN);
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

// Index of a stroke's first turn sharper than `minTurn` degrees (moving on to
// the sharpest point of that corner), or its middle if there's none
function firstCorner(s, minTurn) {
  const k = 2;
  const r = resample(s, DENSE);
  for (let i = k; i < DENSE - k; i++) {
    const t = turnAt(r, i, k);
    if (t > minTurn) {
      let best = i, bestT = t;
      for (let j = i + 1; j < Math.min(DENSE - k, i + 4); j++) {
        const tj = turnAt(r, j, k);
        if (tj > bestT) { best = j; bestT = tj; }
      }
      return Math.round(best / (DENSE - 1) * (s.length - 1));
    }
  }
  return Math.floor(s.length / 2);
}

// ======================= Hooks =======================
// Everything about hooks is in this section.

// Finds a hook: a sharp turn in the last part of a stroke, followed by a short
// tail. Returns the index (in the stroke's own points) where it starts, or -1.
function findHook(s, minTurn) {
  const k = 2;
  const r = resample(s, DENSE);
  let best = { turn: 0, at: -1 };
  for (let i = Math.floor(DENSE * HOOK_FROM); i < DENSE - k; i++) {
    const t = turnAt(r, i, k);
    if (t > best.turn) best = { turn: t, at: i };
  }
  const tail = (DENSE - 1 - best.at) / (DENSE - 1);
  if (best.turn < minTurn || tail < HOOK_TAIL_MIN || tail > HOOK_TAIL_MAX) return -1;
  return Math.round(best.at / (DENSE - 1) * (s.length - 1));
}

// Hook details for one normalised stroke.
//   hooked: true/false for model strokes (from the HOOKED list), null for drawings
//           (drawings are searched for a hook in every stroke)
// Returns { at: share of the stroke where the hook starts (or null), body: the
// stroke without its hook (or null) }
function hookOf(s, hooked) {
  const h = hooked === null ? findHook(s, HOOK_TURN_DRAWN) : hooked ? findHook(s, HOOK_TURN_MODEL) : -1;
  if (h < 0) return { at: null, body: null };
  // cut a little before the corner, so the corner itself isn't part of the body
  const body = s.slice(0, Math.max(2, h + 1 - Math.round(s.length * HOOK_CUT)));
  return { at: h / (s.length - 1), body };
}

// Where the shape check should stop on a drawn stroke: before the hook
// (whichever comes first: the drawn hook, or where the model's hook starts)
function shapeEnd(d, m) {
  return m.hookAt === null ? 1 - edge(m.len) : Math.min(m.hookAt, d.hookAt ?? 1) - edge(m.len);
}

// Does the drawn hook point the same way as the model's, within `tol` degrees either side?
function hookSameWay(d, m, tol) {
  const dir = st => {
    const i = Math.round(st.hookAt * (DENSE - 1)), r = st.dense;
    return { x: r[DENSE - 1].x - r[i].x, y: r[DENSE - 1].y - r[i].y };
  };
  return angle(dir(d), dir(m)) <= tol;
}

// Length of a drawn hook's tail (box units)
function hookLength(d) {
  const r = d.dense, i = Math.round(d.hookAt * (DENSE - 1));
  return Math.hypot(r[DENSE - 1].x - r[i].x, r[DENSE - 1].y - r[i].y);
}

// Hooks for one stroke: strict mode needs the hook; any drawn hook must point the right way
// (on fair/rigorous always, and in strict mode on every level)
function hookOk(d, m, profile, strict) {
  if (!m.hookless) return true;                         // the model has no hook here
  if (strict && !d.hook) return false;                  // strict: hook required
  const tol = profile.hookDir ?? (strict ? STRICT_HOOK_DIR : null);
  if (!d.hook || tol === null) return true;
  if (!strict && hookLength(d) < HOOK_DIR_MIN_LEN) return true;   // a tiny flick (strict checks every hook)
  if (hookSameWay(d, m, tol)) return true;
  return hookLength(d) < FLICK_SHARE * hookLength(m) && flickAfterHookOk(d, m, tol);
}

// A pen flick after a proper hook can be picked up as the hook. When the "hook"
// is much shorter than the model's, cut it off and check the hook before it.
function flickAfterHookOk(d, m, tol) {
  const i = Math.round(d.hookAt * (DENSE - 1));
  const body = d.dense.slice(0, i + 1);
  const h = findHook(body, HOOK_TURN_DRAWN);
  if (h < 0) return false;
  const r = resample(body, DENSE), j = Math.round(h / (body.length - 1) * (DENSE - 1));
  const mi = Math.round(m.hookAt * (DENSE - 1));
  const u = { x: r[DENSE - 1].x - r[j].x, y: r[DENSE - 1].y - r[j].y };
  const v = { x: m.dense[DENSE - 1].x - m.dense[mi].x, y: m.dense[DENSE - 1].y - m.dense[mi].y };
  return angle(u, v) <= tol;
}

// ======================= Shape =======================

// Bow and sharpest turn of the part of a stroke between `from` and `to`
// (shares of its length)
function shapeOf(dense, from, to) {
  const n = dense.length - 1;
  const part = dense.slice(Math.round(n * from), Math.max(Math.round(n * from) + 2, Math.round(n * to) + 1));
  let turn = 0;
  for (let i = TURN_WINDOW; i < part.length - TURN_WINDOW; i++) turn = Math.max(turn, turnAt(part, i, TURN_WINDOW));
  return { bow: bow(part), turn };
}

// How sharply a stroke turns at each of its DENSE points (0 near the ends)
function turnsOf(dense) {
  return dense.map((_, i) => (i < TURN_WINDOW || i > dense.length - 1 - TURN_WINDOW ? 0 : turnAt(dense, i, TURN_WINDOW)));
}

// Squarishness, judged section by section against the model, on the middle
// 60% of the stroke (pen flicks and hooks left out). Tuned on real squarish
// drawings so that none of the good drawings trip it. A section is squarish when
// a corner is much sharper than the model's at that point (`excess`) AND either:
//   - it's an extra side: a corner where the model curves smoothly, or
//   - the turning is bunched: a smooth curve spreads its turning out, a squarish
//     one does most of it in a few sharp corners (share of the total turning in
//     the 3 sharpest points, compared with the model's)
function squarish(d, m, sq) {
  const n = DENSE - 1;
  const from = Math.max(TURN_WINDOW, Math.round(n * Math.max(SQUARE_EDGE, edge(m.len))));
  const to = Math.min(n - TURN_WINDOW, Math.round(n * Math.min(1 - SQUARE_EDGE, shapeEnd(d, m))));
  let excess = 0, extraSide = false;
  const dTurns = [], mTurns = [];
  for (let i = from; i <= to; i++) {
    let near = 0;                                           // the model's sharpest turn nearby
    for (let j = Math.max(0, i - SQUARE_WINDOW); j <= Math.min(n, i + SQUARE_WINDOW); j++) near = Math.max(near, m.turns[j]);
    const t = d.turns[i];
    excess = Math.max(excess, t - near);
    if (t > SQUARE_CORNER && t >= d.turns[i - 1] && t >= d.turns[i + 1] && near < SQUARE_MODEL_SMOOTH) extraSide = true;
    dTurns.push(t);
    mTurns.push(m.turns[i]);
  }
  const sum = a => a.reduce((x, y) => x + y, 0);
  const top3 = a => sum([...a].sort((x, y) => y - x).slice(0, 3));
  const dSum = sum(dTurns), mSum = sum(mTurns);
  if (excess < sq.excess || mSum < SQUARE_MIN_TURNING) return false;   // straight parts are left to other rules
  if (extraSide) return true;
  if (dSum < SQUARE_MIN_TURNING) return false;
  return top3(dTurns) / dSum - top3(mTurns) / mSum >= sq.bunch;
}

// Does a drawn stroke have the same shape character as the model stroke?
function shapeOk(d, m, shape) {
  if (!shape || !m.shape || !d.dense || m.len < SHAPE_MIN_LEN) return true;
  const ms = m.shape;
  const ds = shapeOf(d.dense, edge(m.len), shapeEnd(d, m));
  if (ms.bow > CURVED && ds.bow < shape.bow * ms.bow) return false;      // curve drawn too straight
  if (m.len >= CORNER_MIN_LEN && m.shape.bow >= SQUARE_MIN_BOW && squarish(d, m, shape.square)) return false;
  if (shape.corner !== null && m.len >= CORNER_MIN_LEN &&
      ms.turn > CORNER && ds.turn < shape.corner) return false;           // corner rounded off
  return true;
}

// ======================= Preparing strokes =======================

// Prepares one normalised stroke: re-spaced points, length, hook and shape data.
//   hooked: see hookOf()
function prepareStroke(s, hooked) {
  const len = strokeLength(s);
  const st = { pts: resample(s, POINTS), len, hooklessLen: len };
  if (len < SHORT_STROKE) return st;      // dots: no hook or shape checks
  const hook = hookOf(s, hooked);
  st.hook = hook.at !== null;
  st.hookAt = hook.at;
  if (hook.body && hooked !== null) {     // model strokes: a hookless version, for dropped hooks
    st.hookless = resample(hook.body, POINTS);
    st.hooklessLen = strokeLength(hook.body);
  }
  st.dense = smooth(resample(s, DENSE), SMOOTH_PASSES);
  st.turns = turnsOf(st.dense);
  if (hooked !== null) st.shape = shapeOf(st.dense, edge(len), hook.at !== null ? hook.at - edge(len) : 1 - edge(len));
  return st;
}

// Adds each stroke's share of the total length (in the given stroke order)
function withShares(list) {
  const total = list.reduce((sum, s) => sum + s.len, 0) || 1;
  return list.map(s => ({ ...s, share: s.len / total, hooklessShare: s.hooklessLen / total }));
}

// Prepares a whole drawing or model.
//   hooks: for model strokes, true/false per stroke; for drawings, null
function prepare(strokes, stretch, hooks = null) {
  const norm = normalise(strokes, stretch);
  const out = withShares(norm.map((s, i) => prepareStroke(s, hooks ? hooks[i] : null)));
  out.norm = norm;                         // kept for re-preparing in another order
  return out;
}

// Model strokes, prepared once per stretch setting and then reused
function modelStrokes(form, stretch) {
  if (!form.cache[stretch]) form.cache[stretch] = prepare(form.raw, stretch, form.hooks);
  return form.cache[stretch];
}

// ======================= Comparison =======================

// Distance from a drawn stroke to a model stroke; with strict mode off, the
// model's hookless version counts too (a dropped hook)
function strokeGap(pts, m, profile, strict) {
  const g = dtw(pts, m.pts, profile.band);
  return !strict && m.hookless ? Math.min(g, dtw(pts, m.hookless, profile.band)) : g;
}

// Average stroke distance only (for the lookalike check, which needs nothing else).
// Stops early once the average can't get below `bound` (it can only grow).
function meanDistance(drawn, model, profile, strict, bound = Infinity) {
  let total = 0;
  for (let i = 0; i < model.length; i++) {
    const fwd = strokeGap(drawn[i].pts, model[i], profile, strict);
    total += model[i].len < SHORT_STROKE
      ? Math.min(fwd, strokeGap([...drawn[i].pts].reverse(), model[i], profile, strict))   // dots: either direction
      : fwd;
    if (total / model.length >= bound) break;
  }
  return total / model.length;
}

// Compares drawing and model stroke by stroke, in order.
// Returns the average and worst stroke distance, and per-stroke details.
function compareInOrder(drawn, model, profile, strict) {
  let total = 0, worst = 0, lengthOk = true, hooksOk = true, shapesOk = true, endsOk = true;
  const strokes = [];
  for (let i = 0; i < model.length; i++) {
    const fwd = strokeGap(drawn[i].pts, model[i], profile, strict);
    const rev = strokeGap([...drawn[i].pts].reverse(), model[i], profile, strict);
    const isDot = model[i].len < SHORT_STROKE;
    if (!isDot && !hookOk(drawn[i], model[i], profile, strict)) hooksOk = false;
    if (!isDot && !shapeOk(drawn[i], model[i], profile.shape)) shapesOk = false;
    const backwards = !isDot && rev < fwd;
    const d = isDot ? Math.min(fwd, rev) : fwd;
    // Ends: each stroke must start and stop where its shape should (dots skipped)
    if (!isDot && profile.endTol !== null && !strokeEndsOk(drawn, i, model[i], profile.endTol, strict)) endsOk = false;
    strokes.push({ fwd, rev, backwards });
    total += d;
    worst = Math.max(worst, d);
    // Stroke length balance (dots skipped: their length varies too much;
    // with strict mode off, the hookless length counts too)
    if (profile.lengthTol !== null && !isDot && model.length > 1) {
      const off = share => Math.abs(drawn[i].share / share - 1) > profile.lengthTol;
      if (off(model[i].share) && (strict || !model[i].hookless || off(model[i].hooklessShare))) lengthOk = false;
    }
  }
  return { mean: total / model.length, worst, lengthOk, hooksOk, shapesOk, endsOk, strokes };
}

// ---------- Stroke ends ----------
// Judged on the stroke itself, not its place in the box (placement is the
// distance check's job): the stroke's start-to-end span must match the model's.
// A stroke that runs on past one end is fine if the extra part carries on in the
// stroke's own direction and crosses nothing (no new loops or shapes).

const span = p => ({ x: p.at(-1).x - p[0].x, y: p.at(-1).y - p[0].y });
const spanOff = (a, b) => { const u = span(a), v = span(b); return Math.hypot(u.x - v.x, u.y - v.y); };
const dirOf = (p, q) => ({ x: q.x - p.x, y: q.y - p.y });

// Do segments p1-p2 and p3-p4 cross?
function segmentsCross(p1, p2, p3, p4) {
  const side = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  return side(p1, p2, p3) * side(p1, p2, p4) < 0 && side(p3, p4, p1) * side(p3, p4, p2) < 0;
}

// Does the polyline `part` cross any of the `others` polylines?
function crossesAny(part, others) {
  for (let i = 1; i < part.length; i++) {
    for (const o of others) {
      for (let j = 1; j < o.length; j++) if (segmentsCross(part[i - 1], part[i], o[j - 1], o[j])) return true;
    }
  }
  return false;
}

// Tries treating the end of drawn stroke `a` (or its start, if `atStart`) as an
// extension past the model stroke `b`. True if, once the extension is set aside,
// the span matches, and the extension heads the same way and crosses nothing.
function extensionOk(a, b, tol, others, atStart) {
  if (atStart) { a = [...a].reverse(); b = [...b].reverse(); }
  // Line the strokes up at their (other) end, then find where the model's end falls on the drawing
  const shift = { x: b[0].x - a[0].x, y: b[0].y - a[0].y };
  let j = 0, best = Infinity;
  for (let k = 0; k < a.length; k++) {
    const d = Math.hypot(a[k].x + shift.x - b.at(-1).x, a[k].y + shift.y - b.at(-1).y);
    if (d < best) { best = d; j = k; }
  }
  if (j >= a.length - 2) return false;                         // nothing left over to be an extension
  const main = a.slice(0, j + 1), extra = a.slice(j);
  if (spanOff(main, b) > tol) return false;                    // the rest of the stroke must still fit
  const modelDir = dirOf(b.at(-4), b.at(-1)), extraDir = dirOf(extra[0], extra.at(-1));
  if (angle(modelDir, extraDir) > 45) return false;            // must carry on the same way
  return !crossesAny(extra, [...others, main.slice(0, -2)]);   // and cross nothing, itself included
}

function strokeEndsOk(drawn, i, m, tol, strict) {
  const a = drawn[i].dense || drawn[i].pts;
  const spans = [m.pts];
  if (!strict && m.hookless) spans.push(m.hookless);           // a dropped hook ends earlier
  if (spans.some(b => spanOff(a, b) <= tol)) return true;
  const others = drawn.filter((_, k) => k !== i).map(d => d.dense || d.pts);
  return spans.some(b => extensionOk(a, b, tol, others, false) || extensionOk(a, b, tol, others, true));
}

const fits = (r, profile) => r.mean < profile.mean && r.worst < profile.worst &&
  r.lengthOk !== false && r.hooksOk !== false && r.shapesOk !== false && r.endsOk !== false;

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

// Matches the drawing to a form in any order and direction, then applies the
// same length, shape and hook checks as a normal check, so neatness problems
// never show up as a false "wrong order"
function anyOrder(drawn, model, profile, strict) {
  const r = bestAnyOrder(drawn, model, profile, strict);
  // Rearrange the drawing into the matched order; reversed strokes are prepared again
  const reordered = [];
  r.perm.forEach((m, d) => {
    reordered[m] = r.reversed[d] ? prepareStroke([...drawn.norm[d]].reverse(), null) : drawn[d];
  });
  const c = compareInOrder(withShares(reordered), model, profile, strict);
  return { ...r, lengthOk: c.lengthOk, hooksOk: c.hooksOk, shapesOk: c.shapesOk, endsOk: c.endsOk };
}

// ======================= Public =======================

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

  // Best in-order average of every other kana with this stroke count (lookalikes).
  // Only worked out if a form otherwise fits (most strokes never get that far).
  //  Kana from the other script need to be a much clearer match to count against you.
  let rival = null;
  const beatsRivals = mean => {
    if (rival === null) {
      rival = { same: Infinity, cross: Infinity };
      for (const k of all) {
        if (k.char === target.char || EQUIVALENT[target.char] === k.char) continue;
        const key = k.script === target.script ? 'same' : 'cross';
        for (const f of k.forms) {
          if (f.count !== count || !allowed(f)) continue;
          rival[key] = Math.min(rival[key], meanDistance(drawn, model(f), profile, strict, rival[key]));
        }
      }
    }
    return !(rival.same < mean * RIVAL_MARGIN) && !(rival.cross < mean * CROSS_SCRIPT_MARGIN);
  };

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
    const r = anyOrder(drawn, model(f), profile, strict);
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
    const r = anyOrder(drawn, model(f), profile, strict);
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

// Helpers for the test page (not used by the trainer)
export const testing = { findHook, HOOK_TURN_MODEL };
