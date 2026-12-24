import { describe, expect, it } from "vitest";

import type { BodyInfo } from "../backend/types";
import { printedGrams, weightText } from "./weight";

const body = { valid: true, weight: { density_g_cm3: 1.24, material_known: true, solid_g: 100, skin_g: 40 } } as BodyInfo;

describe("filament weight", () => {
  it("goes from the skin to solid with the infill", () => {
    expect(printedGrams(body, 0)).toBe(40);
    expect(printedGrams(body, 15)).toBeCloseTo(49);
    expect(printedGrams(body, 100)).toBe(100);
  });
  it("is unknown without cadkit's numbers", () => {
    expect(printedGrams({ ...body, weight: undefined }, 15)).toBeNull();
    expect(printedGrams({ ...body, valid: false }, 15)).toBeNull();
  });
  it("shows a cost only with a price", () => {
    expect(weightText(12.34, null)).toBe("12.3 g");
    expect(weightText(250, 20)).toBe("250 g · 5.00");
  });
});
