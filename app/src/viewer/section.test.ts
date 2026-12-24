import * as THREE from "three";
import { describe, expect, it } from "vitest";

import { hangs, overhangArea } from "./overhang";
import { cutPlane, CUT_SIDES } from "./section";

const box = new THREE.Box3(new THREE.Vector3(-10, -20, 0), new THREE.Vector3(10, 20, 30));
const kept = (side: Parameters<typeof cutPlane>[1], amount: number, x: number, y: number, z: number) =>
  cutPlane(box, side, amount).distanceToPoint(new THREE.Vector3(x, y, z)) >= 0;

describe("cutPlane", () => {
  it("takes a share off the named side", () => {
    expect(kept("right", 0.25, 4, 0, 5)).toBe(true); // cuts at x = 5
    expect(kept("right", 0.25, 6, 0, 5)).toBe(false);
    expect(kept("left", 0.25, -6, 0, 5)).toBe(false);
    expect(kept("front", 0.5, 0, -1, 5)).toBe(false);
    expect(kept("front", 0.5, 0, 1, 5)).toBe(true);
    expect(kept("back", 0.5, 0, 1, 5)).toBe(false);
    expect(kept("top", 0.1, 0, 0, 26)).toBe(true); // cuts at z = 27
    expect(kept("top", 0.1, 0, 0, 28)).toBe(false);
    expect(kept("bottom", 0.1, 0, 0, 2)).toBe(false);
  });

  it("cuts nothing at 0 and everything at 1", () => {
    for (const [side] of CUT_SIDES) {
      const [none, all] = [cutPlane(box, side, 0), cutPlane(box, side, 1)];
      const centre = box.getCenter(new THREE.Vector3());
      expect(none.distanceToPoint(centre)).toBeGreaterThan(0);
      expect(all.distanceToPoint(centre)).toBeLessThan(0);
      for (const p of [box.min, box.max]) {
        expect(none.distanceToPoint(p)).toBeGreaterThanOrEqual(0);
        expect(all.distanceToPoint(p)).toBeLessThanOrEqual(0);
      }
    }
  });
});

describe("hangs", () => {
  const down = (deg: number) => -Math.sin((deg * Math.PI) / 180); // normal Z of a surface leaning this far from vertical

  it("flags surfaces that lean more than 45 degrees, above the plate", () => {
    expect(hangs(down(90), 10, 0)).toBe(true);
    expect(hangs(down(50), 10, 0)).toBe(true);
    expect(hangs(down(45), 10, 0)).toBe(false);
    expect(hangs(down(0), 10, 0)).toBe(false);
    expect(hangs(1, 10, 0)).toBe(false); // a top face
    expect(hangs(down(90), 0, 0)).toBe(false); // lies on the plate
  });
});

describe("overhangArea", () => {
  const box = (x: number, y: number, z: number, at: [number, number, number]) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(x, y, z));
    m.position.set(...at);
    m.updateMatrixWorld(true);
    return m;
  };

  it("counts undersides in the air, not the one on the plate, at any height", () => {
    expect(overhangArea([box(10, 10, 10, [0, 0, 5])])).toBe(0);
    for (const lift of [0, 40]) expect(overhangArea([box(10, 10, 10, [0, 0, 5 + lift]), box(30, 10, 2, [0, 0, 11 + lift])])).toBeCloseTo(300);
    expect(overhangArea([])).toBe(0);
  });
});
