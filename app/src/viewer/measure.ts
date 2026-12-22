/**
 * What to show for the picked faces and edges: a size for one item, a distance or angle for two.
 * Everything is in mm and world coordinates; units.ts turns it into text.
 *
 * Exact results come from cadkit's topology (rounded to 0.001 mm) or from flat faces, whose
 * triangles lie on the true surface. Results that touch curved faces or edges use the display
 * mesh and polylines, which cut corners on curves, so they are marked `exact: false`.
 */
import { along, closestBetween, closestSegments, cross, dot, norm, sub, unit, type Prim } from "./closest";
import { samePick, type Pick, type Topo, type TopoEdge, type TopoFace, type Vec3 } from "./topo";

export type MeasureKind =
  | "length" // one edge
  | "circle" // one circular edge; an arc also has length_mm
  | "hole" // one hole: diameter and depth
  | "cylinder" // any other cylindrical face
  | "gap" // two parallel flat faces
  | "angle" // two flat faces at an angle
  | "centres" // two circular edges, or round faces that aren't parallel
  | "axes" // two parallel round faces: the distance between their axes
  | "spacing" // two parallel straight edges: the distance between the lines they lie on
  | "distance"; // the shortest distance between anything else

export interface Measurement {
  kind: MeasureKind;
  exact: boolean;
  /** Length, gap or distance. */
  value_mm?: number;
  angle_deg?: number;
  radius_mm?: number;
  diameter_mm?: number;
  depth_mm?: number;
  length_mm?: number;
  /** From the first pick to the second, along X, Y and Z. */
  deltas_mm?: Vec3;
  /** The two measured points. Missing for sizes and plain angles. */
  from?: Vec3;
  to?: Vec3;
  /** Where the label goes. */
  at: Vec3;
}

/** A picked face's triangles in world mm, nine numbers each, or null if there are none. */
export type FaceTriangles = (body: string, faceId: number) => ArrayLike<number> | null;

const PARALLEL_DEG = 0.5;
/** Directions this close are the same but for rounding; between here and PARALLEL_DEG the gap depends on where you measure. */
const TRUE_PARALLEL_DEG = 0.1;
/** A cylindrical wall that goes at least this far round is a hole or a boss, not a slot end or a rounded corner. */
const ROUND_SHARE = 0.75;

interface Plane {
  normal: Vec3;
  center: Vec3;
  area: number;
}

interface Round {
  center: Vec3;
  dir: Vec3;
  radius: number;
  /** Missing for circular edges. */
  depth?: number;
  hole?: boolean;
}

interface Item {
  /** The same for two picks on one cylinder: OCCT often splits a hole's wall in two. */
  key: string;
  face?: TopoFace;
  edge?: TopoEdge;
  plane?: Plane;
  /** A face that goes (nearly) all the way round. */
  round?: Round;
  circle?: Round;
  line?: [Vec3, Vec3];
  prims: () => Prim[];
  /** The edges around a face, or the edge itself. */
  border: string[];
  /** Its triangles or segments are its true shape: straight edges, and flat faces with only straight sides. */
  straight: boolean;
}

/** Results that describe one item, even if it took several picks (the halves of a split hole). */
const ONE_ITEM: ReadonlySet<MeasureKind> = new Set<MeasureKind>(["length", "circle", "hole", "cylinder"]);

/** Measure mode: the picks after a click. A click adds the second item; once two are measured, it starts over. */
export function nextMeasurePicks(picks: Pick[], pick: Pick | null, shown: Measurement | null): Pick[] {
  if (!pick) return [];
  const two = picks.length > 1 && !(shown && ONE_ITEM.has(shown.kind));
  if (two) return [pick];
  return picks.some((p) => samePick(p, pick)) ? picks : [...picks, pick];
}

export function measure(picks: Pick[], topos: Map<string, Topo>, triangles: FaceTriangles): Measurement | null {
  if (picks.length > 8) return null; // even split holes don't make two items out of this many
  const items: Item[] = [];
  for (const p of picks) {
    const topo = topos.get(p.body);
    const item = topo && describe(topo, p, triangles);
    if (!item) return null;
    if (!items.some((i) => i.key === item.key)) items.push(item);
  }
  if (items.length === 1) return measureOne(items[0]);
  if (items.length === 2) return measureTwo(items[0], items[1]);
  return null;
}

// -------------------------------------------------------------------- one item

function measureOne({ face, edge, round }: Item): Measurement | null {
  if (edge) {
    if (edge.type === "circle" && edge.radius !== undefined) {
      const full = Math.abs(edge.length - 2 * Math.PI * edge.radius) < 0.01;
      const size = { radius_mm: edge.radius, diameter_mm: 2 * edge.radius };
      return { kind: "circle", exact: true, ...size, ...(full ? {} : { length_mm: edge.length }), at: edge.mid };
    }
    return { kind: "length", exact: true, value_mm: edge.length, at: edge.mid };
  }
  if (face?.type !== "cylinder" || face.radius === undefined) return null;
  const size = { exact: true, radius_mm: face.radius, diameter_mm: 2 * face.radius, at: face.point ?? face.center };
  return round?.hole ? { kind: "hole", ...size, depth_mm: round.depth } : { kind: "cylinder", ...size };
}

// -------------------------------------------------------------------- two items

function measureTwo(a: Item, b: Item): Measurement | null {
  if (a.plane && b.plane) return planes(a, a.plane, b, b.plane);
  const ra = a.round ?? a.circle;
  const rb = b.round ?? b.circle;
  if (ra && rb) return centres(ra, rb, !!(a.circle && b.circle));
  if (a.line && b.line) return lines(a.line, b.line);
  return shortest(a, b);
}

function planes(a: Item, pa: Plane, b: Item, pb: Plane): Measurement {
  const angle = lineAngle(pa.normal, pb.normal);
  const onA = a.face!.point ?? pa.center;
  const onB = b.face!.point ?? pb.center;
  if (angle > PARALLEL_DEG) return { kind: "angle", exact: true, angle_deg: angle, at: middle(onA, onB) };
  // Measure square to the bigger face, whose direction is better defined, from a point on the smaller one.
  const n = pa.area >= pb.area ? pa.normal : pb.normal;
  const d = dot(sub(pb.center, pa.center), n);
  const from = pa.area >= pb.area ? along(onB, n, -d) : onA;
  const to = pa.area >= pb.area ? onB : along(onA, n, d);
  return { kind: "gap", exact: angle < TRUE_PARALLEL_DEG, value_mm: Math.abs(d), from, to, at: middle(from, to) };
}

function centres(a: Round, b: Round, edges: boolean): Measurement {
  const angle = lineAngle(a.dir, b.dir);
  const straight = sub(b.center, a.center);
  // A hole has no one centre along its depth, so parallel holes are measured between their axes.
  const axes = !edges && angle <= PARALLEL_DEG;
  const v = axes ? along(straight, a.dir, -dot(straight, a.dir)) : straight;
  const to = along(a.center, v, 1);
  return {
    kind: axes ? "axes" : "centres",
    exact: !axes || angle < TRUE_PARALLEL_DEG,
    value_mm: norm(v),
    ...(!edges && !axes ? { angle_deg: angle } : {}),
    deltas_mm: v,
    from: a.center,
    to,
    at: middle(a.center, to),
  };
}

function lines(a: [Vec3, Vec3], b: [Vec3, Vec3]): Measurement {
  const da = sub(a[1], a[0]);
  const db = sub(b[1], b[0]);
  const angle = lineAngle(da, db);
  if (angle <= PARALLEL_DEG) {
    // Square to the longer edge, from the middle of the shorter one.
    const flip = norm(da) < norm(db);
    const [long, short] = flip ? [b, a] : [a, b];
    const dir = unit(flip ? db : da);
    const p = middle(...short);
    const foot = along(long[0], dir, dot(sub(p, long[0]), dir));
    const [from, to] = flip ? [p, foot] : [foot, p];
    const d = norm(sub(to, from));
    // Two edges in line with each other: the distance between the lines is 0, so show the space between the ends.
    if (d > 0.005) return { kind: "spacing", exact: true, value_mm: d, from, to, at: middle(from, to) };
  }
  const c = closestSegments(...a, ...b);
  return {
    kind: "distance",
    exact: true,
    value_mm: c.distance,
    ...(angle > PARALLEL_DEG ? { angle_deg: angle } : {}),
    from: c.a,
    to: c.b,
    at: middle(c.a, c.b),
  };
}

function shortest(a: Item, b: Item): Measurement | null {
  const c = closestBetween(a.prims(), b.prims());
  if (!c) return null;
  const [flat, other] = a.plane ? [a, b] : [b, a];
  const angle = flat.plane && other.line ? 90 - lineAngle(flat.plane.normal, sub(other.line[1], other.line[0])) : undefined;
  return {
    kind: "distance",
    exact: (a.straight && b.straight) || a.border.some((e) => b.border.includes(e)) || squareToFlat(flat, other, sub(c.b, c.a)),
    value_mm: c.distance,
    ...(angle !== undefined ? { angle_deg: Math.max(0, angle) } : {}),
    from: c.a,
    to: c.b,
    at: middle(c.a, c.b),
  };
}

/** The distance runs square to a flat face from an edge that is straight, or level with the face all along: no curve is involved. */
function squareToFlat(flat: Item, other: Item, v: Vec3): boolean {
  if (!flat.plane || !other.edge) return false;
  const d = norm(v);
  if (d < 1e-3 || norm(cross(v, flat.plane.normal)) > 1e-3 * d) return false;
  if (other.line) return true;
  const heights = other.edge.points.map((p) => dot(sub(p, flat.plane!.center), flat.plane!.normal));
  return Math.max(...heights) - Math.min(...heights) < 0.002;
}

// -------------------------------------------------------------------- describing a pick

function describe(topo: Topo, p: Pick, triangles: FaceTriangles): Item | null {
  if (p.kind === "edge") {
    const edge = topo.edges.find((e) => e.id === p.id);
    if (!edge) return null;
    const line: [Vec3, Vec3] | undefined = edge.type === "line" ? [edge.start, edge.end] : undefined;
    return {
      key: `${p.body}/edge/${p.id}`,
      edge,
      line,
      circle: edge.type === "circle" ? circleOf(edge) : undefined,
      border: [`${p.body}/${p.id}`],
      prims: () => (line ? [line] : edge.points.slice(1).map((q, i) => [edge.points[i], q])),
      straight: !!line,
    };
  }
  const face = topo.faces.find((f) => f.id === p.id);
  if (!face) return null;
  const prims = () => toTriangles(triangles(p.body, p.id));
  const edges = topo.edges.filter((e) => e.faces.includes(face.id));
  const border = edges.map((e) => `${p.body}/${e.id}`);
  const item: Item = { key: `${p.body}/face/${p.id}`, face, prims, border, straight: false };
  if (face.type === "plane") {
    item.plane = planeOf(face, prims());
    item.straight = edges.length > 0 && edges.every((e) => e.type === "line");
  } else if (face.type === "cylinder") {
    const wall = wallOf(topo, face, (id) => triangles(p.body, id));
    if (wall) {
      item.key = `${p.body}/wall/${wall.faces.join(",")}`;
      item.prims = () => wall.faces.flatMap((id) => toTriangles(triangles(p.body, id)));
      if (wall.share >= ROUND_SHARE) item.round = wall.round;
    }
  }
  return item;
}

/** A flat face's plane from its triangles: topology rounds the direction to 3 decimals, which matters on a tilted face. */
function planeOf(face: TopoFace, tris: Prim[]): Plane | undefined {
  let sum: Vec3 = [0, 0, 0];
  let center: Vec3 = [0, 0, 0];
  let total = 0;
  for (const [a, b, c] of tris) {
    const n = cross(sub(b, a), sub(c, a));
    const w = norm(n);
    sum = along(sum, n, 1);
    total += w;
    for (const v of [a, b, c]) center = along(center, v, w / 3);
  }
  if (total > 0 && norm(sum) > 0.5 * total) return { normal: unit(sum), center: along([0, 0, 0], center, 1 / total), area: total / 2 };
  return face.normal && { normal: unit(face.normal), center: face.center, area: face.area };
}

/** The direction a circular edge's axis points, from the points on it. */
function circleOf(edge: TopoEdge): Round | undefined {
  if (!edge.center || edge.radius === undefined) return undefined;
  let best: Vec3 = [0, 0, 0];
  const first = sub(edge.points[0], edge.center);
  for (const p of edge.points) {
    const n = cross(first, sub(p, edge.center));
    if (norm(n) > norm(best)) best = n;
  }
  return norm(best) > 0 ? { center: edge.center, dir: unit(best), radius: edge.radius } : undefined;
}

/**
 * The whole cylindrical wall a face belongs to, how far round it goes (0 to 1), and its middle and
 * depth along the axis. cadkit's own hole list isn't enough: it includes slot ends and grooves,
 * joins holes that only share an axis, and takes the depth from bounding boxes, which is wrong
 * for a tilted hole.
 */
function wallOf(topo: Topo, face: TopoFace, triangles: (id: number) => ArrayLike<number> | null) {
  if (!face.axis || face.radius === undefined) return null;
  const dir = unit(face.axis.dir);
  const origin = face.axis.point;
  const pieces = topo.faces
    .filter((f) => f.type === "cylinder" && f.axis && f.concave === face.concave && Math.abs((f.radius ?? 0) - face.radius!) < 1e-3)
    .filter((f) => {
      const off = sub(f.axis!.point, origin);
      return lineAngle(unit(f.axis!.dir), dir) < TRUE_PARALLEL_DEG && norm(along(off, dir, -dot(off, dir))) < 0.01;
    })
    .map((f) => {
      const tris = toTriangles(triangles(f.id));
      const ts = tris.flat().map((v) => dot(sub(v, origin), dir));
      return { id: f.id, tris, lo: Math.min(...ts), hi: Math.max(...ts) };
    })
    .filter((w) => w.tris.length);
  const start = pieces.find((w) => w.id === face.id);
  if (!start) return null;
  // Keep the pieces that join up with this one; another hole further along the same axis is separate.
  let { lo, hi } = start;
  const wall = new Set([start]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const w of pieces) {
      if (wall.has(w) || w.lo > hi + 0.01 || w.hi < lo - 0.01) continue;
      wall.add(w);
      lo = Math.min(lo, w.lo);
      hi = Math.max(hi, w.hi);
      grew = true;
    }
  }
  const round: Round = { center: along(origin, dir, (lo + hi) / 2), dir, radius: face.radius, depth: hi - lo, hole: !!face.concave };
  const share = shareAround([...wall].flatMap((w) => w.tris), origin, dir);
  return { faces: [...wall].map((w) => w.id).sort((x, y) => x - y), round, share };
}

/** How much of the full turn around an axis these triangles cover, 0 to 1. */
function shareAround(tris: Prim[], origin: Vec3, dir: Vec3): number {
  const bins = new Uint8Array(72);
  const step = (2 * Math.PI) / bins.length;
  const u = unit(cross(dir, Math.abs(dir[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
  const w = cross(dir, u);
  for (const tri of tris) {
    const angles = tri.map((v) => Math.atan2(dot(sub(v, origin), w), dot(sub(v, origin), u)));
    const turns = angles.map((x) => {
      const d = x - angles[0];
      return d > Math.PI ? d - 2 * Math.PI : d < -Math.PI ? d + 2 * Math.PI : d;
    });
    const from = Math.round((angles[0] + Math.min(...turns)) / step);
    const to = Math.round((angles[0] + Math.max(...turns)) / step);
    for (let i = from; i < to; i++) bins[(i + 2 * bins.length) % bins.length] = 1;
  }
  return bins.reduce((s, b) => s + b, 0) / bins.length;
}

// -------------------------------------------------------------------- small helpers

function toTriangles(flat: ArrayLike<number> | null): Prim[] {
  const out: Prim[] = [];
  if (flat)
    for (let i = 0; i + 8 < flat.length; i += 9) {
      const v = (k: number): Vec3 => [flat[i + k], flat[i + k + 1], flat[i + k + 2]];
      out.push([v(0), v(3), v(6)]);
    }
  return out;
}

const middle = (a: Vec3, b: Vec3): Vec3 => along(a, sub(b, a), 0.5);

/** The angle between two directions, ignoring which way they point: 0 to 90 degrees. */
function lineAngle(a: Vec3, b: Vec3): number {
  return (Math.atan2(norm(cross(a, b)), Math.abs(dot(a, b))) * 180) / Math.PI;
}
