import type { BodyInfo } from "../backend/types";

/** Filament for one body in grams, or null for builds from before cadkit reported weights. The numbers come from cadkit (weight.py). */
export function printedGrams(body: BodyInfo, infillPercent: number): number | null {
  if (!body.weight || !body.valid) return null;
  const { skin_g, solid_g } = body.weight;
  return skin_g + (infillPercent / 100) * (solid_g - skin_g);
}

/** "12.3 g", or "12.3 g · 0.25" with a price per kg. */
export function weightText(grams: number, pricePerKg: number | null): string {
  const g = `${grams < 100 ? grams.toFixed(1) : Math.round(grams)} g`;
  return pricePerKg ? `${g} · ${((grams / 1000) * pricePerKg).toFixed(2)}` : g;
}
