import * as THREE from "three";

// The same rule as `cadkit check --full` (overhang() in cadkit/src/cadkit/fullcheck.py): change both.
export const OVERHANG_DEG = 45;
const SLACK_DEG = 1; // a 45 degree chamfer is fine
const ON_PLATE_MM = 0.05;

/** Whether a surface point with this outward normal hangs in the air. `z` and `plateZ` are in world mm. */
export function hangs(normalZ: number, z: number, plateZ: number): boolean {
  return -normalZ > Math.sin(THREE.MathUtils.degToRad(OVERHANG_DEG + SLACK_DEG)) && z > plateZ + ON_PLATE_MM;
}

export interface OverhangUniforms {
  overhangOn: { value: number };
  /** Where the body's lowest point is drawn: every body prints on its own, standing on the plate. */
  overhangPlate: { value: number };
}

/** Teach a body's material to paint its overhangs red. The uniforms switch it on and place the plate. */
export function addOverhangs(material: THREE.MeshStandardMaterial): OverhangUniforms {
  const uniforms: OverhangUniforms = { overhangOn: { value: 0 }, overhangPlate: { value: 0 } };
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
        if (overhangOn > 0.5 && -normalize(vOverhangNormal).z > ${limit} && vOverhangZ > overhangPlate + ${ON_PLATE_MM.toFixed(2)})
          diffuseColor.rgb = vec3(0.86, 0.12, 0.10);`,
      );
  };
  return uniforms;
}
