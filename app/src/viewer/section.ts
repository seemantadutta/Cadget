import * as THREE from "three";

/** Which side of the model the section view cuts away. */
export type CutSide = "right" | "left" | "front" | "back" | "top" | "bottom";

export const CUT_SIDES: [CutSide, string][] = [
  ["front", "Front"],
  ["back", "Back"],
  ["right", "Right"],
  ["left", "Left"],
  ["top", "Top"],
  ["bottom", "Bottom"],
];

const SIDES: Record<CutSide, { axis: 0 | 1 | 2; sign: 1 | -1 }> = {
  right: { axis: 0, sign: 1 },
  left: { axis: 0, sign: -1 },
  back: { axis: 1, sign: 1 },
  front: { axis: 1, sign: -1 }, // the Front view looks from -Y
  top: { axis: 2, sign: 1 },
  bottom: { axis: 2, sign: -1 },
};

/** The plane that takes the share `amount` (0 to 1) off that side of the box. Its normal points at what is kept. */
export function cutPlane(box: THREE.Box3, side: CutSide, amount: number): THREE.Plane {
  const { axis, sign } = SIDES[side];
  const [from, to] = sign > 0 ? [box.max, box.min] : [box.min, box.max];
  const at = THREE.MathUtils.lerp(from.getComponent(axis), to.getComponent(axis), amount);
  return new THREE.Plane(new THREE.Vector3().setComponent(axis, -sign), sign * at);
}

/** Diagonal hatching for cut surfaces, as in a technical drawing. Multiplied with the body's colour. */
function hatchTexture(): THREE.Texture {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d")!;
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, 64, 64);
  g.strokeStyle = "#8a8a8a";
  g.lineWidth = 7;
  for (const x of [-64, 0, 64]) {
    g.beginPath();
    g.moveTo(x - 8, 72);
    g.lineTo(x + 72, -8);
    g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/**
 * Closes one body where the section cuts it, so it looks solid instead of hollow.
 *
 * The body's back faces count up and its front faces count down in the stencil buffer. Where the
 * count isn't zero, the cut plane is inside the body, and only there the cap is drawn.
 */
export class Cap {
  readonly plane: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private readonly counters: THREE.Mesh[] = [];
  private readonly hatch = hatchTexture();

  constructor(meshes: THREE.Mesh[], color: THREE.Color, cut: THREE.Plane, order: number) {
    for (const mesh of meshes) {
      for (const [side, op] of [
        [THREE.BackSide, THREE.IncrementWrapStencilOp],
        [THREE.FrontSide, THREE.DecrementWrapStencilOp],
      ] as const) {
        const counter = new THREE.Mesh(
          mesh.geometry,
          new THREE.MeshBasicMaterial({
            side,
            clippingPlanes: [cut],
            colorWrite: false,
            depthWrite: false,
            depthTest: false,
            stencilWrite: true,
            stencilFunc: THREE.AlwaysStencilFunc,
            stencilFail: op,
            stencilZFail: op,
            stencilZPass: op,
          }),
        );
        counter.renderOrder = order;
        mesh.add(counter);
        this.counters.push(counter);
      }
    }
    this.plane = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({
        color: color.clone().lerp(new THREE.Color("#ffffff"), 0.25),
        map: this.hatch,
        side: THREE.DoubleSide,
        stencilWrite: true,
        stencilRef: 0,
        stencilFunc: THREE.NotEqualStencilFunc,
        stencilFail: THREE.ReplaceStencilOp,
        stencilZFail: THREE.ReplaceStencilOp,
        stencilZPass: THREE.ReplaceStencilOp,
      }),
    );
    this.plane.renderOrder = order + 0.5;
    this.plane.onAfterRender = (renderer) => renderer.clearStencil(); // the next body counts from zero
  }

  /** Lay the cap in the cut plane, large enough for `box`; `spacing` is the size of the hatching in mm. */
  place(cut: THREE.Plane, box: THREE.Box3, spacing: number, visible: boolean) {
    for (const c of this.counters) c.visible = visible;
    this.plane.visible = visible;
    if (!visible) return;
    const size = box.getSize(new THREE.Vector3()).length() * 1.1;
    cut.projectPoint(box.getCenter(new THREE.Vector3()), this.plane.position);
    this.plane.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), cut.normal);
    this.plane.scale.setScalar(size);
    this.hatch.repeat.setScalar(size / spacing);
  }

  dispose() {
    for (const c of this.counters) {
      c.removeFromParent();
      (c.material as THREE.Material).dispose(); // the geometry is the body's
    }
    this.plane.removeFromParent();
    this.plane.geometry.dispose();
    this.plane.material.dispose();
    this.hatch.dispose();
  }
}
