import { describe, expect, it } from "vitest";

import { closestBetween, type Prim } from "./closest";
import { measure, nextMeasurePicks } from "./measure";
import { selectionFile, summarize, type Pick, type Topo, type TopoEdge, type TopoFace, type Vec3 } from "./topo";
import { formatAngle, formatBox, formatLength, measurementText } from "./units";

// ---------------------------------------------------------------- a small made-up body

const topo: Topo = { body: "part", units: "mm", faces: [], edges: [], features: [] };
const meshes = new Map<number, number[]>();
const topos = new Map([["part", topo]]);
const run = (...picks: Pick[]) => measure(picks, topos, (_, id) => meshes.get(id) ?? null);
const face = (id: number): Pick => ({ body: "part", kind: "face", id });
const edge = (id: number): Pick => ({ body: "part", kind: "edge", id });
const box: [Vec3, Vec3] = [
  [0, 0, 0],
  [0, 0, 0],
];

function addFace(f: Partial<TopoFace>, tris: number[]): Pick {
  const id = topo.faces.length;
  topo.faces.push({ id, type: "plane", area: 0, center: [0, 0, 0], bbox: box, ...f });
  meshes.set(id, tris);
  return face(id);
}

function addEdge(e: Partial<TopoEdge>): Pick {
  const id = topo.edges.length;
  topo.edges.push({ id, type: "line", length: 0, start: [0, 0, 0], end: [0, 0, 0], mid: [0, 0, 0], faces: [], points: [], ...e });
  return edge(id);
}

function line(start: Vec3, end: Vec3, faces: number[] = []) {
  return addEdge({ start, end, length: Math.hypot(...start.map((v, i) => v - end[i])), points: [start, end], faces });
}

/** A flat parallelogram: corner and two sides. */
function flat(o: Vec3, u: Vec3, v: Vec3) {
  const at = (a: number, b: number) => o.map((x, i) => x + a * u[i] + b * v[i]);
  const p = addFace({ type: "plane" }, [at(0, 0), at(1, 0), at(1, 1), at(0, 0), at(1, 1), at(0, 1)].flat());
  topo.faces[p.id].point = at(2 / 3, 1 / 3) as Vec3;
  const c = [at(0, 0), at(1, 0), at(1, 1), at(0, 1)] as Vec3[];
  c.forEach((q, i) => line(q, c[(i + 1) % 4], [p.id]));
  return p;
}

/** Part of a cylinder's wall, from angle a0 to a1 (degrees), around an axis tilted about X. */
function wall(base: Vec3, r: number, depth: number, a0 = 0, a1 = 360, tilt = 0, concave = true) {
  const t = (tilt * Math.PI) / 180;
  const put = (deg: number, z: number) => {
    const a = (deg * Math.PI) / 180;
    const [x, y] = [r * Math.cos(a), r * Math.sin(a)];
    return [base[0] + x, base[1] + y * Math.cos(t) - z * Math.sin(t), base[2] + y * Math.sin(t) + z * Math.cos(t)];
  };
  const n = Math.round((a1 - a0) / 10);
  const tris: number[] = [];
  for (let i = 0; i < n; i++) {
    const [p, q] = [a0 + ((a1 - a0) * i) / n, a0 + ((a1 - a0) * (i + 1)) / n];
    tris.push(...put(p, 0), ...put(q, 0), ...put(q, depth), ...put(p, 0), ...put(q, depth), ...put(p, depth));
  }
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  return addFace({ type: "cylinder", radius: r, concave, axis: { point: base, dir: [0, r3(-Math.sin(t)), r3(Math.cos(t))] } }, tris);
}

function circle(center: Vec3, r: number, turn = 360) {
  const points = Array.from({ length: 25 }, (_, i): Vec3 => {
    const a = ((turn * i) / 24 / 180) * Math.PI;
    return [center[0] + r * Math.cos(a), center[1] + r * Math.sin(a), center[2]];
  });
  return addEdge({ type: "circle", center, radius: r, length: (2 * Math.PI * r * turn) / 360, start: points[0], end: points[24], mid: points[12], points });
}

// ---------------------------------------------------------------- one item

describe("one item", () => {
  it("measures edges", () => {
    expect(run(line([0, 0, 0], [3, 4, 0]))).toMatchObject({ kind: "length", value_mm: 5, exact: true });
    const full = run(circle([0, 0, 0], 5))!;
    expect(full).toMatchObject({ kind: "circle", radius_mm: 5, diameter_mm: 10 });
    expect(full.length_mm).toBeUndefined();
    expect(run(circle([0, 0, 0], 5, 90))!.length_mm).toBeCloseTo(7.854, 3);
  });

  it("gives a hole's diameter and depth, tilted or split in two", () => {
    expect(run(wall([10, 0, 0], 1.8, 4.5))).toMatchObject({ kind: "hole", diameter_mm: 3.6 });
    expect(run(wall([20, 0, 0], 1.8, 4.5, 0, 360, 15))!.depth_mm).toBeCloseTo(4.5, 2);
    const a = wall([30, 0, 0], 2, 6, 0, 180);
    const b = wall([30, 0, 0], 2, 6, 180, 360);
    expect(run(a)).toMatchObject({ kind: "hole", depth_mm: 6 });
    expect(run(a, b)).toMatchObject({ kind: "hole", depth_mm: 6 });
  });

  it("keeps holes apart that only share an axis", () => {
    const near = wall([40, 0, 0], 2, 3);
    wall([40, 0, 50], 2, 3);
    expect(run(near)!.depth_mm).toBeCloseTo(3);
  });

  it("doesn't call slot ends or bosses holes", () => {
    expect(run(wall([50, 0, 0], 3, 2, 0, 180))).toMatchObject({ kind: "cylinder", radius_mm: 3 });
    expect(run(wall([60, 0, 0], 3, 2, 0, 360, 0, false))).toMatchObject({ kind: "cylinder" });
  });

  it("shows nothing for a flat face, an empty selection or three items", () => {
    const f = flat([0, 0, 0], [1, 0, 0], [0, 1, 0]);
    expect(run(f)).toBeNull();
    expect(run()).toBeNull();
    expect(run(f, line([0, 0, 0], [1, 0, 0]), line([0, 0, 1], [1, 0, 1]))).toBeNull();
  });
});

// ---------------------------------------------------------------- two items

describe("two items", () => {
  it("measures the gap between parallel flat faces, whichever way they face", () => {
    const a = flat([0, 0, 0], [10, 0, 0], [0, 10, 0]);
    for (const b of [flat([50, 0, 2.2], [1, 0, 0], [0, 1, 0]), flat([0, 0, 2.2], [0, 1, 0], [1, 0, 0])]) {
      const m = run(a, b)!;
      expect(m).toMatchObject({ kind: "gap", exact: true });
      expect(m.value_mm).toBeCloseTo(2.2, 9);
      expect(m.from![2]).toBeCloseTo(0, 9);
      expect(m.to![2]).toBeCloseTo(2.2, 9);
      expect(m.from![0]).toBeCloseTo(m.to![0], 9); // square to the faces
      expect(run(b, a)!.value_mm).toBeCloseTo(2.2, 9);
    }
  });

  it("keeps a tilted gap exact across a long part", () => {
    const [c, s] = [Math.cos(0.26), Math.sin(0.26)];
    const n = [0, -s, c];
    const a = flat([0, 0, 0], [10, 0, 0], [0, 10 * c, 10 * s]);
    const b = flat([0, 90 * c + 2 * n[1], 90 * s + 2 * n[2]], [10, 0, 0], [0, 10 * c, 10 * s]);
    expect(run(a, b)!.value_mm).toBeCloseTo(2, 6);
  });

  it("gives the angle between other flat faces", () => {
    const m = run(flat([0, 0, 0], [10, 0, 0], [0, 10, 0]), flat([0, 0, 0], [10, 0, 0], [0, 7, 7]))!;
    expect(m.kind).toBe("angle");
    expect(m.angle_deg).toBeCloseTo(45, 6);
    expect(m.value_mm).toBeUndefined();
  });

  it("measures parallel holes between their axes, whatever their depths", () => {
    const m = run(wall([0, 100, 0], 2, 10), wall([23, 100, -4], 1, 3))!;
    expect(m).toMatchObject({ kind: "axes", exact: true });
    expect(m.value_mm).toBeCloseTo(23, 6);
    expect(m.deltas_mm![0]).toBeCloseTo(23, 6);
    expect(m.deltas_mm![2]).toBeCloseTo(0, 6);
    const coaxial = run(wall([0, 150, 0], 2.5, 1.8), wall([0, 150, 1.8], 1.45, 4.4))!;
    expect(coaxial.value_mm).toBeCloseTo(0, 6);
  });

  it("measures circular edges centre to centre", () => {
    const m = run(circle([0, 0, 0], 2), circle([3, 4, 12], 2))!;
    expect(m).toMatchObject({ kind: "centres", value_mm: 13, deltas_mm: [3, 4, 12] });
  });

  it("measures straight edges", () => {
    expect(run(line([0, 0, 0], [10, 0, 0]), line([20, 3, 4], [22, 3, 4]))).toMatchObject({ kind: "spacing", value_mm: 5 });
    expect(run(line([0, 0, 0], [10, 0, 0]), line([12, 0, 0], [20, 0, 0]))).toMatchObject({ kind: "distance", value_mm: 2 });
    const m = run(line([0, 0, 0], [10, 0, 0]), line([5, -5, 3], [5, 5, 3]))!;
    expect(m).toMatchObject({ kind: "distance", value_mm: 3 });
    expect(m.angle_deg).toBeCloseTo(90);
  });

  it("measures an edge to a flat face", () => {
    const f = flat([0, 0, 0], [10, 0, 0], [0, 10, 0]);
    const m = run(f, line([5, 5, 2], [5, 5, 9]))!;
    expect(m).toMatchObject({ kind: "distance", exact: true, value_mm: 2 });
    expect(m.angle_deg).toBeCloseTo(90);
    expect(run(circle([5, 5, 4], 2), f)).toMatchObject({ exact: true, value_mm: 4 }); // level with the face
    expect(run(circle([20, 5, 0], 2), f)).toMatchObject({ exact: false }); // beside it: the curve matters
  });

  it("knows that faces sharing an edge touch", () => {
    const [a, b] = [wall([300, 0, 0], 2, 4), flat([298, -2, 0], [4, 0, 0], [0, 4, 0])];
    const rim = circle([300, 0, 0], 2);
    topo.edges[rim.id].faces = [a.id, b.id];
    expect(run(a, b)).toMatchObject({ kind: "distance", exact: true });
    expect(run(a, b)!.value_mm).toBeCloseTo(0, 6);
  });

  it("marks distances to curved faces as approximate", () => {
    const m = run(wall([5, 5, 0], 2, 4), flat([10, 0, 0], [0, 10, 0], [0, 0, 10]))!;
    expect(m).toMatchObject({ kind: "distance", exact: false });
    expect(m.value_mm).toBeCloseTo(3, 1);
  });
});

// ---------------------------------------------------------------- closest points

describe("measure mode clicks", () => {
  /** Clicks one after the other; the picks after the last one. */
  const clicks = (...ps: (Pick | null)[]) => ps.reduce<Pick[]>((picks, p) => nextMeasurePicks(picks, p, run(...picks)), []);

  it("takes two items, then starts over", () => {
    const [a, b, c] = [0, 1, 2].map((z) => flat([300, 0, z], [1, 0, 0], [0, 1, 0]));
    expect(clicks(a)).toEqual([a]);
    expect(clicks(a, a)).toEqual([a]); // a double-click is still one item
    expect(clicks(a, b)).toEqual([a, b]);
    expect(clicks(a, b, c)).toEqual([c]);
    expect(clicks(a, b, b)).toEqual([b]);
    expect(clicks(a, b, null)).toEqual([]); // empty space
  });

  it("counts the halves of a split hole as one item", () => {
    const [a, b] = [wall([310, 0, 0], 2, 6, 0, 180), wall([310, 0, 0], 2, 6, 180, 360)];
    const other = wall([330, 0, 0], 2, 6);
    expect(clicks(a, b, other)).toEqual([a, b, other]);
    expect(run(a, b, other)).toMatchObject({ kind: "axes", value_mm: 20 });
    expect(clicks(a, b, other, a)).toEqual([a]);
  });
});

describe("closestBetween", () => {
  it("finds crossing triangles", () => {
    const a: Prim = [[-5, -5, 0], [5, -5, 0], [0, 5, 0]];
    const b: Prim = [[0, 0, -3], [0.1, 0, -3], [0, 0, 3]];
    expect(closestBetween([a], [b])!.distance).toBe(0);
  });

  it("finds the nearest point quickly on dense faces", () => {
    const sheet = (n: number, z: (x: number, y: number) => number): Prim[] => {
      const v = (i: number, j: number): Vec3 => [i / n, j / n, z(i / n, j / n)];
      const out: Prim[] = [];
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) out.push([v(i, j), v(i + 1, j), v(i + 1, j + 1)], [v(i, j), v(i + 1, j + 1), v(i, j + 1)]);
      return out;
    };
    const top = (x: number, y: number) => 1 + (x - 0.3) ** 2 + (y - 0.7) ** 2;
    const started = performance.now();
    const c = closestBetween(sheet(70, () => 0), sheet(70, top))!; // 9800 triangles each
    expect(performance.now() - started).toBeLessThan(2000);
    expect(c.distance).toBeCloseTo(1, 3);
    expect(c.b[0]).toBeCloseTo(0.3, 1);
  });
});

// ---------------------------------------------------------------- text

describe("text", () => {
  it("formats both units", () => {
    expect(formatLength(12.5, "mm")).toBe("12.5 mm");
    expect(formatLength(12.5, "in")).toBe("0.492 in");
    expect(formatLength(-0.0001, "mm")).toBe("0 mm");
    expect(formatAngle(90)).toBe("90°");
    expect(formatBox([25.4, 50.8, 10], "in")).toBe("1.000 × 2.000 × 0.394 in");
    expect(formatBox([90, 60, 25], "mm")).toBe("90.0 × 60.0 × 25.0 mm");
  });

  it("tells the agent mm, with the approximation marked", () => {
    const picks = [wall([5, 205, 0], 2, 4), flat([10, 200, 0], [0, 10, 0], [0, 0, 10])];
    const m = run(...picks)!;
    expect(measurementText(m, "in")).toMatch(/^Shortest distance ≈ 0\.1\d* in$/);
    expect(summarize(picks, topos, m)).toMatch(/2 faces on part\. Shortest distance ≈ 3(\.\d+)? mm\. Details:/);
    const file = selectionFile(picks, topos, m) as { measurement?: Record<string, unknown> };
    expect(file.measurement).toMatchObject({ kind: "distance", exact: false });
    expect(file.measurement).not.toHaveProperty("at");
    expect(selectionFile(picks, topos)).not.toHaveProperty("measurement");
  });
});
