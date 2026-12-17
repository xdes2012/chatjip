// Geometry helpers for strokes: measuring, re-spacing, smoothing, comparing.
// Shared by the checker and the test page. Points are {x, y}.

// Accepts points as {x, y} (from the pad) or [x, y] (from kana.json)
export function toXY(p) {
  return Array.isArray(p) ? { x: p[0], y: p[1] } : { x: p.x, y: p.y };
}

// Moves and scales all strokes into a 1 x 1 box, centred.
// Width and height scale separately, but never more than `stretch` times apart.
export function normalise(strokes, stretch) {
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

export function strokeLength(s) {
  let len = 0;
  for (let i = 1; i < s.length; i++) len += Math.hypot(s[i].x - s[i - 1].x, s[i].y - s[i - 1].y);
  return len;
}

// Re-spaces a stroke to exactly `n` evenly spaced points
export function resample(s, n) {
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

// Lightly smooths a stroke (moving average), so hand wobble doesn't count as corners
export function smooth(r, passes) {
  for (let p = 0; p < passes; p++) {
    r = r.map((q, i) => (i === 0 || i === r.length - 1) ? q : {
      x: (r[i - 1].x + q.x + r[i + 1].x) / 3,
      y: (r[i - 1].y + q.y + r[i + 1].y) / 3,
    });
  }
  return r;
}

// Angle between two direction vectors, in degrees
export function angle(a, b) {
  const la = Math.hypot(a.x, a.y), lb = Math.hypot(b.x, b.y);
  if (!la || !lb) return 0;
  return Math.acos(Math.max(-1, Math.min(1, (a.x * b.x + a.y * b.y) / (la * lb)))) * 180 / Math.PI;
}

// How sharply a stroke turns at point i, looking k points either side
export function turnAt(r, i, k) {
  return angle({ x: r[i].x - r[i - k].x, y: r[i].y - r[i - k].y },
               { x: r[i + k].x - r[i].x, y: r[i + k].y - r[i].y });
}

// How far a stroke bows away from the straight line between its ends,
// relative to that line's length (0 = straight)
export function bow(s) {
  const a = s[0], b = s[s.length - 1];
  const cx = b.x - a.x, cy = b.y - a.y, c = Math.hypot(cx, cy);
  if (c < 0.05) return 1;    // ends meet (a loop): counts as very curved
  let m = 0;
  for (const p of s) m = Math.max(m, Math.abs((p.x - a.x) * cy - (p.y - a.y) * cx) / c);
  return Math.min(1, m / c);
}

// Elastic distance (DTW) between two re-spaced strokes: each point is matched
// to a nearby point on the other stroke (within `band` places), keeping order.
export function dtw(a, b, band) {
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
