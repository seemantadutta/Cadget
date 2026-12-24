import { describe, expect, it } from "vitest";

import parts from "../backend/fixtures/parts.json";
import type { LibraryPart } from "../backend/types";
import { filterParts, offsetText, partPrompt, valueName } from "./parts";

const library = parts as unknown as LibraryPart[];
const ids = (q: string) => filterParts(library, q).map((p) => p.id);

describe("parts library", () => {
  it("finds parts by any words, in any order", () => {
    expect(ids("")).toHaveLength(library.length);
    expect(ids("5 raspberry")).toContain("raspberry-pi-5");
    expect(ids("M3 insert")).toEqual(["insert-m3"]);
    expect(ids("no such thing")).toEqual([]);
  });

  it("says where a connector is", () => {
    expect(offsetText({ side: "bottom", at: -31.3 }, "mm")).toBe("bottom edge, 31.3 mm left of the middle");
    expect(offsetText({ side: "right", at: 4 }, "mm")).toBe("right edge, 4 mm above the middle");
    expect(offsetText({ side: "top", at: 0 }, "mm")).toBe("top edge, in the middle");
  });

  it("names the part for the agent", () => {
    expect(partPrompt(library.find((p) => p.id === "raspberry-pi-5")!)).toContain('part("raspberry-pi-5")');
    expect(valueName("hole_depth")).toBe("Hole depth");
  });
});
