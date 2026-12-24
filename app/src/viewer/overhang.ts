import * as THREE from "three";

// The same rule as `cadkit check --full` (overhang() in cadkit/src/cadkit/fullcheck.py): change both.
export const OVERHANG_DEG = 45;
const SLACK_DEG = 1; // a 45 degree chamfer is fine
const ON_PLATE_MM = 0.05;

/** Whether a surface point with this outward normal hangs in the air. `z` and `plateZ` are in world mm. */
export function hangs(normalZ: number, z: number, plateZ: number): boolean {
  return -normalZ > Math.sin(THREE.MathUtils.degToRad(OVERHANG_DEG + SLACK_DEG)) && z > plateZ + ON_PLATE_MM;
}

/** Smaller than this is a rounding or a crease, not something to support. */
export const MIN_OVERHANG_MM2 = 5;

/** Area of the surfaces of one body that hang in the air, in mm². Its meshes must be in world mm. */
export function overhangArea(meshes: THREE.Mesh[]): number {
  const corners: THREE.Vector3[] = [];
  for (const m of meshes) {
    const position = m.geometry.getAttribute("position");
    const index = m.geometry.getIndex();
    for (let i = 0; i < (index?.count ?? position.count); i++) {
      corners.push(new THREE.Vector3().fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(m.matrixWorld));
    }
  }
  const plate = corners.reduce((z, c) => Math.min(z, c.z), Infinity);
  let area = 0;
  const [ab, ac] = [new THREE.Vector3(), new THREE.Vector3()];
  for (let i = 0; i + 2 < corners.length; i += 3) {
    const [a, b, c] = [corners[i], corners[i + 1], corners[i + 2]];
    const cross = ab.subVectors(b, a).cross(ac.subVectors(c, a));
    const twice = cross.length();
    if (twice > 1e-9 && hangs(cross.z / twice, Math.max(a.z, b.z, c.z), plate)) area += twice / 2;
  }
  return area < MIN_OVERHANG_MM2 ? 0 : area;
}

export interface OverhangUniforms {
  overhangOn: { value: number };
  /** Where the body's lowest point is drawn: every body prints on its own, standing on the plate. */
  overhangPlate: { value: number };
}

const RED = new THREE.Color(0.86, 0.12, 0.1);

/** Add to a material's shader `code`, which can ask whether the point `overhanging` hangs in the air. */
function patch(material: THREE.Material, uniforms: OverhangUniforms, code: string) {
  const limit = Math.sin(THREE.MathUtils.degToRad(OVERHANG_DEG + SLACK_DEG)).toFixed(5);
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vOverhangNormal;\nvarying float vOverhangZ;")
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        vOverhangNormal = mat3(modelMatrix) * normal;
        vOverhangZ = (modelMatrix * vec4(position, 1.0)).z;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        "#include <common>\nvarying vec3 vOverhangNormal;\nvarying float vOverhangZ;\nuniform float overhangOn;\nuniform float overhangPlate;",
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
        bool overhanging = -normalize(vOverhangNormal).z > ${limit} && vOverhangZ > overhangPlate + ${ON_PLATE_MM.toFixed(2)};
        ${code}`,
      );
  };
  material.customProgramCacheKey = () => code; // three.js would share one program between the two
}

/** Teach a body's material to paint its overhangs red. The uniforms switch it on and place the plate. */
export function addOverhangs(material: THREE.MeshStandardMaterial): OverhangUniforms {
  const uniforms: OverhangUniforms = { overhangOn: { value: 0 }, overhangPlate: { value: 0 } };
  patch(material, uniforms, `if (overhangOn > 0.5 && overhanging) diffuseColor.rgb = vec3(${RED.toArray().map((v) => v.toFixed(2)).join(", ")});`);
  return uniforms;
}

/**
 * A mesh's overhangs once more, faintly, over everything in front of them. They are on undersides
 * and often inside a closed case, so without this there may be nothing red to see.
 */
export function overhangGhost(geometry: THREE.BufferGeometry, uniforms: OverhangUniforms): THREE.Mesh {
  const material = new THREE.MeshBasicMaterial({ color: RED, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthTest: false, depthWrite: false });
  patch(material, uniforms, "if (!overhanging) discard;");
  const ghost = new THREE.Mesh(geometry, material);
  ghost.renderOrder = 4; // over the bodies, under highlights and labels
  ghost.visible = false;
  return ghost;
}
