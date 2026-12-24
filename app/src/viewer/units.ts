/** Measurements as text. Models are always in mm; inches are only a way to show them. */
import type { Measurement } from "./measure";

export type DisplayUnits = "mm" | "in";

const trim = (v: number, decimals: number) => String(+v.toFixed(decimals) + 0);

/** "12.5" (mm, up to 2 decimals) or "0.492" (inches, up to 3), without the unit. */
function lengthNumber(mm: number, units: DisplayUnits) {
  return units === "in" ? trim(mm / 25.4, 3) : trim(mm, 2);
}

export function formatLength(mm: number, units: DisplayUnits) {
  return `${lengthNumber(mm, units)} ${units}`;
}

export function formatAngle(deg: number) {
  return `${trim(deg, 1)}°`;
}

/** "90.0 × 60.0 × 25.0 mm" */
export function formatBox(size: number[], units: DisplayUnits) {
  return size.map((v) => (units === "in" ? (v / 25.4).toFixed(3) : v.toFixed(1))).join(" × ") + ` ${units}`;
}

/** "320 mm²" or "0.5 in²" */
export function formatArea(mm2: number, units: DisplayUnits) {
  return units === "in" ? `${trim(mm2 / 645.16, 2)} in²` : `${Math.round(mm2)} mm²`;
}

/** The value alone, for the label in the 3D view. */
export function measurementValue(m: Measurement, units: DisplayUnits): string {
  const len = (mm: number | undefined) => formatLength(mm ?? 0, units);
  const about = m.exact ? "" : "≈ ";
  switch (m.kind) {
    case "circle":
    case "cylinder":
      return `Ø ${len(m.diameter_mm)}`;
    case "hole":
      return `Ø ${len(m.diameter_mm)}, ${len(m.depth_mm)} deep`;
    case "angle":
      return `${about}${formatAngle(m.angle_deg ?? 0)}`;
    default:
      return `${about}${len(m.value_mm)}`;
  }
}

/** The full line, for the selection bar and (always in mm) the agent. */
export function measurementText(m: Measurement, units: DisplayUnits): string {
  const len = (mm: number | undefined) => formatLength(mm ?? 0, units);
  const value = measurementValue(m, units);
  const angle = m.angle_deg === undefined ? "" : `, at ${formatAngle(m.angle_deg)}`;
  switch (m.kind) {
    case "length":
      return `Length ${value}`;
    case "circle":
      return `Radius ${len(m.radius_mm)}, ${value}${m.length_mm === undefined ? "" : `, arc length ${len(m.length_mm)}`}`;
    case "hole":
      return `Hole ${value}`;
    case "cylinder":
      return `Radius ${len(m.radius_mm)}, ${value}`;
    case "gap":
      return `Gap ${value}`;
    case "angle":
      return `Angle ${value}`;
    case "centres":
    case "axes": {
      const d = m.deltas_mm && m.deltas_mm.map((v, i) => `Δ${"XYZ"[i]} ${lengthNumber(Math.abs(v), units)}`).join(", ");
      return `${m.kind === "axes" ? "Between centre lines" : "Centre to centre"} ${value}${d ? ` (${d})` : ""}${angle}`;
    }
    case "spacing":
      return `Between parallel edges ${value}`;
    case "distance":
      return `Shortest distance ${value}${angle}`;
  }
}
