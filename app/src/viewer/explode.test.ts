import { describe, expect, it } from "vitest";

import { explodeOffsets, type Blocked, type BodyBox } from "./explode";
import type { Vec3 } from "./topo";

const box = (name: string, min: Vec3, max: Vec3): BodyBox => ({ name, min, max });
const pull = (boxes: BodyBox[], blocked?: Blocked) => Object.fromEntries(explodeOffsets(boxes, blocked));
/** Where a body's box ends up along Z. */
const z = (b: BodyBox, moves: Record<string, Vec3>) => [b.min[2] + moves[b.name][2], b.max[2] + moves[b.name][2]];

const box26 = box("case", [-36, -22, 0], [36, 22, 26]);
const lid = box("lid", [-36, -22, 23.5], [36, 22, 28]);
const pcb = box("pcb", [-25, -11, 3], [25, 11, 9]);

describe("explodeOffsets", () => {
  it("leaves a single body, and the largest one, where they are", () => {
    expect(pull([lid])).toEqual({ lid: [0, 0, 0] });
    expect(pull([])).toEqual({});
    expect(pull([lid, box26]).case).toEqual([0, 0, 0]);
  });

  it("lifts the lid off, with the board between it and the case and the light pipe on top", () => {
    const pipe = box("pipe", [19.5, 7.5, 25], [24.5, 12.5, 29]);
    const moves = pull([pipe, lid, pcb, box26]);
    for (const m of Object.values(moves)) expect(m.slice(0, 2)).toEqual([0, 0]);
    expect(z(pcb, moves)[0]).toBeGreaterThan(26);
    expect(z(lid, moves)[0]).toBeGreaterThan(z(pcb, moves)[1]);
    expect(z(pipe, moves)[0]).toBeGreaterThan(z(lid, moves)[1]);
  });

  it("takes screws out before the lid they go through, even if their heads are sunk", () => {
    const screws = [-30, 30].map((x) => box(`screw${x}`, [x - 3, -3, 10], [x + 3, 3, 27]));
    const moves = pull([...screws, lid, box26]);
    for (const s of screws) expect(z(s, moves)[0]).toBeGreaterThan(z(lid, moves)[1]);
    expect(moves["screw-30"]).toEqual(moves["screw30"]);
  });

  it("slides a shaft out along its bearing, not sideways", () => {
    const bearing = box("bearing", [-3.5, -11, -11], [3.5, 11, 11]);
    const shaft = box("shaft", [-25, -4, -4], [25, 4, 4]);
    const m = pull([bearing, shaft]).shaft;
    expect(m[0]).toBeGreaterThan(28.5);
    expect(m.slice(1)).toEqual([0, 0]);
  });

  it("moves feet down and a side button outwards", () => {
    const moves = pull([box26, box("foot", [-30, -18, -3], [-22, -10, 1]), box("button", [35, -3, 10], [38, 3, 16])]);
    expect(moves.foot[2]).toBeLessThan(0);
    expect(moves.foot.slice(0, 2)).toEqual([0, 0]);
    expect(moves.button[0]).toBeGreaterThan(0);
    expect(moves.button.slice(1)).toEqual([0, 0]);
  });

  it("takes an enclosed body out through the open side", () => {
    const openBelow: Blocked = (_b, _base, d) => (d.axis === 2 && d.sign < 0 ? 0 : 1);
    expect(pull([box26, pcb], openBelow).pcb[2]).toBeLessThan(-9);
    expect(pull([box26, pcb], () => 1).pcb[2]).toBeGreaterThan(23); // closed all round: up
  });

  it("doesn't push a board through the floor because its connector sticks out of the wall", () => {
    const floor: Blocked = (_b, _base, d) => (d.axis === 2 && d.sign > 0 ? 0 : 0.8);
    expect(pull([box26, box("pcb", [-15, -11, 3], [36.5, 11, 9])], floor).pcb[2]).toBeGreaterThan(23);
  });

  it("spreads bodies that lie side by side a little further", () => {
    const moves = pull([box("a", [0, 0, 0], [50, 50, 10]), box("b", [60, 0, 0], [100, 40, 10])]);
    expect(moves.b[0]).toBeGreaterThan(0);
    expect(moves.b.slice(1)).toEqual([0, 0]);
  });

  it("never lets two bodies that leave the same way overlap", () => {
    const stack = Array.from({ length: 8 }, (_, i) => box(`p${i}`, [-20 + i, -20, i * 2], [20 - i, 20, i * 2 + 5]));
    const moves = pull([box26, ...stack]);
    const ends = stack.map((b) => z(b, moves)).sort((p, q) => p[0] - q[0]);
    for (let i = 1; i < ends.length; i++) expect(ends[i][0]).toBeGreaterThan(ends[i - 1][1]);
  });
});
