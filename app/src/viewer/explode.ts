/**
 * Exploded view: how far each body moves, and which way, to show an assembly pulled apart.
 *
 * The largest body stays put. Every other body slides out of it along X, Y or Z, the way it would
 * come apart by hand: a lid lifts off, a shaft slides out along its bearing. Bodies that leave the
 * same way are stacked in order, so what was under the lid stays between the case and the lid.
 *
 * This works on bounding boxes (and a rough test of which side is open), not on real clearances. It is for looking inside, not for checking
 * whether something can be assembled. Everything is in mm.
 */
import type { Vec3 } from "./topo";

export interface BodyBox {
  name: string;
  min: Vec3;
  max: Vec3;
}

type Axis = 0 | 1 | 2;
export interface Direction {
  axis: Axis;
  sign: 1 | -1;
}

/** How much of `body`'s way out of `base` in a direction is blocked, 0 (open) to 1. */
export type Blocked = (body: string, base: string, dir: Direction) => number;

const AXES: Axis[] = [0, 1, 2];
/** The space between two exploded bodies, as a share of the assembly's diagonal. */
const GAP_SHARE = 0.25;
/** A body may stick out this much (share of the other's size) and still count as inside it. */
const FIT = 0.05;
/** A body this much slimmer than a plate it passes through is a screw or a pin, not something under a cover. */
const SLIM = 1 / 8;

const size = (b: BodyBox, a: Axis) => b.max[a] - b.min[a];
const volume = (b: BodyBox) => size(b, 0) * size(b, 1) * size(b, 2);
const others = (axis: Axis) => AXES.filter((a) => a !== axis);
const section = (b: BodyBox, axis: Axis) => others(axis).reduce<number>((area, a) => area * size(b, a), 1);

function fits(inner: BodyBox, outer: BodyBox, axes: Axis[]) {
  return axes.every((a) => {
    const slack = size(outer, a) * FIT;
    return inner.min[a] >= outer.min[a] - slack && inner.max[a] <= outer.max[a] + slack;
  });
}

/** Whether two bodies would meet if one slid along the axis. */
function inLine(a: BodyBox, b: BodyBox, axis: Axis) {
  return others(axis).every((k) => Math.min(a.max[k], b.max[k]) - Math.max(a.min[k], b.min[k]) > 1e-3);
}

/** How far the body slides before its box is clear of the base. Negative if it already is. */
function travel(b: BodyBox, base: BodyBox, { axis, sign }: Direction) {
  return sign > 0 ? base.max[axis] - b.min[axis] : b.max[axis] - base.min[axis];
}

function wayOut(b: BodyBox, base: BodyBox, blocked?: Blocked): Direction {
  const up: Direction = { axis: 2, sign: 1 };
  // Along an axis where one goes through or covers the other, if there is one
  const sliding = AXES.filter((a) => fits(b, base, others(a)) || fits(base, b, others(a)));
  const axes = sliding.length ? sliding : AXES;
  const dirs = axes.flatMap((axis): Direction[] => [axis === 2 ? up : { axis, sign: 1 }, { axis, sign: -1 }]);
  const cost = dirs.map((d) => Math.round((blocked?.(b.name, base.name, d) ?? 0) * 5));
  const open = dirs.filter((_, i) => cost[i] === Math.min(...cost));
  const inside = fits(b, base, [2]) && ([0, 1] as Axis[]).every((a) => b.min[a] >= base.min[a] && b.max[a] <= base.max[a]);
  if (inside && open.includes(up)) return up;
  return open.reduce((best, d) => (travel(b, base, d) < travel(b, base, best) - 1e-6 ? d : best));
}

/** The body's extent along a direction: lo is its trailing end, hi its leading end. */
function extent(b: BodyBox, { axis, sign }: Direction) {
  return sign > 0 ? { lo: b.min[axis], hi: b.max[axis] } : { lo: -b.max[axis], hi: -b.min[axis] };
}

/** Whether `a` has to leave before `b`, going the same way: `a` ends up further out. */
function isOver(a: BodyBox, b: BodyBox, dir: Direction): boolean {
  if (!inLine(a, b, dir.axis)) return false;
  const [p, q] = [extent(a, dir), extent(b, dir)];
  if (p.lo >= q.hi - 1e-3) return true;
  if (q.lo >= p.hi - 1e-3) return false;
  const through = (x: BodyBox, y: BodyBox) => {
    const [i, o] = [extent(x, dir), extent(y, dir)];
    return i.lo < o.lo && i.hi > (o.lo + o.hi) / 2 && section(x, dir.axis) < section(y, dir.axis) * SLIM;
  };
  if (through(a, b)) return true;
  if (through(b, a)) return false;
  return Math.abs(p.hi - q.hi) > 1e-3 ? p.hi > q.hi : volume(a) < volume(b);
}

/** Each body's move, in mm, when fully exploded. The body that stays put has a zero move. */
export function explodeOffsets(boxes: BodyBox[], blocked?: Blocked): Map<string, Vec3> {
  const moves = new Map<string, Vec3>(boxes.map((b) => [b.name, [0, 0, 0]]));
  if (boxes.length < 2) return moves;
  const base = boxes.reduce((best, b) => (volume(b) > volume(best) ? b : best));
  const gap = GAP_SHARE * Math.hypot(...AXES.map((a) => Math.max(...boxes.map((b) => b.max[a])) - Math.min(...boxes.map((b) => b.min[a]))));

  const groups = new Map<string, { dir: Direction; bodies: BodyBox[] }>();
  for (const b of boxes) {
    if (b === base) continue;
    const dir = wayOut(b, base, blocked);
    const key = `${dir.axis}${dir.sign}`;
    const group = groups.get(key) ?? { dir, bodies: [] };
    group.bodies.push(b);
    groups.set(key, group);
  }

  for (const { dir, bodies } of groups.values()) {
    const placed = [{ box: base, hi: extent(base, dir).hi }];
    const waiting = [...bodies];
    while (waiting.length) {
      // The innermost one next. Boxes can't always tell; then any order will do.
      const next = waiting.find((b) => !waiting.some((o) => o !== b && isOver(b, o, dir))) ?? waiting[0];
      waiting.splice(waiting.indexOf(next), 1);
      const { lo, hi } = extent(next, dir);
      const move = Math.max(gap, ...placed.filter((p) => inLine(p.box, next, dir.axis)).map((p) => p.hi + gap - lo));
      placed.push({ box: next, hi: hi + move });
      moves.get(next.name)![dir.axis] = dir.sign * move;
    }
  }
  return moves;
}
