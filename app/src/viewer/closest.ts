/**
 * Closest points between two sets of triangles and line segments, in mm. Box trees on both sides
 * keep it quick on dense faces: only pairs whose boxes are nearer than the best so far are tried.
 */
import type { Vec3 } from "./topo";

/** Two points: a segment. Three: a triangle. */
export type Prim = Vec3[];

export interface Closest {
  distance: number;
  a: Vec3;
  b: Vec3;
}

export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/** a + b * t */
export const along = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + b[0] * t, a[1] + b[1] * t, a[2] + b[2] * t];
export const norm = (a: Vec3) => Math.sqrt(dot(a, a));
export const unit = (a: Vec3): Vec3 => {
  const l = norm(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
const pair = (a: Vec3, b: Vec3): Closest => ({ distance: norm(sub(b, a)), a, b });

/** Closest points of segments p0-p1 and q0-q1 (either may have no length). */
export function closestSegments(p0: Vec3, p1: Vec3, q0: Vec3, q1: Vec3): Closest {
  const d1 = sub(p1, p0);
  const d2 = sub(q1, q0);
  const r = sub(p0, q0);
  const a = dot(d1, d1);
  const e = dot(d2, d2);
  const f = dot(d2, r);
  let s = 0;
  let t = 0;
  if (a > 0 && e > 0) {
    const b = dot(d1, d2);
    const c = dot(d1, r);
    const denom = a * e - b * b;
    s = denom > 1e-12 * a * e ? clamp01((b * f - c * e) / denom) : 0;
    t = (b * s + f) / e;
    if (t < 0 || t > 1) {
      t = clamp01(t);
      s = clamp01((b * t - c) / a);
    }
  } else if (a > 0) s = clamp01(-dot(d1, r) / a);
  else if (e > 0) t = clamp01(f / e);
  return pair(along(p0, d1, s), along(q0, d2, t));
}

/** The point p projected onto the triangle's plane, if that lands inside the triangle. */
function footInside(p: Vec3, [a, b, c]: Prim): Vec3 | null {
  const n = cross(sub(b, a), sub(c, a));
  const nn = dot(n, n);
  if (nn === 0) return null;
  const foot = along(p, n, -dot(sub(p, a), n) / nn);
  for (const [u, v] of [
    [a, b],
    [b, c],
    [c, a],
  ])
    if (dot(cross(sub(v, u), sub(foot, u)), n) < 0) return null;
  return foot;
}

/** Where segment p-q passes through the triangle, if it does. */
function pierce(p: Vec3, q: Vec3, tri: Prim): Vec3 | null {
  const n = cross(sub(tri[1], tri[0]), sub(tri[2], tri[0]));
  const dp = dot(sub(p, tri[0]), n);
  const dq = dot(sub(q, tri[0]), n);
  if (dp * dq >= 0) return null; // same side, or only touching (the other tests find that)
  return footInside(along(p, sub(q, p), dp / (dp - dq)), tri);
}

const sides = (p: Prim): [Vec3, Vec3][] =>
  p.length === 2
    ? [[p[0], p[1]]]
    : [
        [p[0], p[1]],
        [p[1], p[2]],
        [p[2], p[0]],
      ];

function closestPrims(p: Prim, q: Prim): Closest {
  let best: Closest = { distance: Infinity, a: p[0], b: q[0] };
  const consider = (c: Closest) => {
    if (c.distance < best.distance) best = c;
  };
  const ps = sides(p);
  const qs = sides(q);
  for (const [a, b] of ps) for (const [c, d] of qs) consider(closestSegments(a, b, c, d));
  if (q.length === 3) {
    for (const v of p) {
      const foot = footInside(v, q);
      if (foot) consider(pair(v, foot));
    }
    for (const [a, b] of ps) {
      const x = pierce(a, b, q);
      if (x) return { distance: 0, a: x, b: x };
    }
  }
  if (p.length === 3) {
    for (const v of q) {
      const foot = footInside(v, p);
      if (foot) consider(pair(foot, v));
    }
    for (const [a, b] of qs) {
      const x = pierce(a, b, p);
      if (x) return { distance: 0, a: x, b: x };
    }
  }
  return best;
}

interface Box {
  lo: Vec3;
  hi: Vec3;
  prims?: Prim[];
  kids?: [Box, Box];
}

function boxTree(prims: Prim[]): Box {
  const lo: Vec3 = [Infinity, Infinity, Infinity];
  const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const p of prims)
    for (const v of p)
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], v[k]);
        hi[k] = Math.max(hi[k], v[k]);
      }
  if (prims.length <= 4) return { lo, hi, prims };
  const size = sub(hi, lo);
  const axis = size.indexOf(Math.max(...size));
  const mid = (p: Prim) => p.reduce((s, v) => s + v[axis], 0) / p.length;
  const sorted = prims.map((p) => ({ p, m: mid(p) })).sort((x, y) => x.m - y.m).map((x) => x.p);
  const half = sorted.length >> 1;
  return { lo, hi, kids: [boxTree(sorted.slice(0, half)), boxTree(sorted.slice(half))] };
}

function boxDistance(a: Box, b: Box): number {
  let s = 0;
  for (let k = 0; k < 3; k++) {
    const d = Math.max(0, a.lo[k] - b.hi[k], b.lo[k] - a.hi[k]);
    s += d * d;
  }
  return Math.sqrt(s);
}

const extent = (b: Box) => norm(sub(b.hi, b.lo));

export function closestBetween(as: Prim[], bs: Prim[]): Closest | null {
  if (!as.length || !bs.length) return null;
  let best: Closest = pair(as[0][0], bs[0][0]);
  const visit = (a: Box, b: Box) => {
    if (boxDistance(a, b) >= best.distance) return;
    if (a.prims && b.prims) {
      for (const p of a.prims)
        for (const q of b.prims) {
          const c = closestPrims(p, q);
          if (c.distance < best.distance) best = c;
        }
      return;
    }
    // Open the bigger box, nearer half first.
    const openA = !!a.kids && (!b.kids || extent(a) >= extent(b));
    const next: [Box, Box][] = openA ? a.kids!.map((k): [Box, Box] => [k, b]) : b.kids!.map((k): [Box, Box] => [a, k]);
    next.sort((x, y) => boxDistance(...x) - boxDistance(...y));
    for (const [x, y] of next) visit(x, y);
  };
  visit(boxTree(as), boxTree(bs));
  return best;
}
