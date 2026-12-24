import type { LibraryPart } from "../backend/types";
import { formatLength, type DisplayUnits } from "../viewer/units";

/** Parts that have every word of the search in their name, id or category. */
export function filterParts(parts: LibraryPart[], query: string): LibraryPart[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return parts.filter((p) => {
    const text = `${p.name} ${p.id} ${p.category}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

export const partCode = (id: string) => `part("${id}")`;

/** What goes into the agent's prompt. */
export const partPrompt = (p: LibraryPart) => `Use the ${p.name} from the parts library, ${partCode(p.id)} in cadkit. `;

/** "hole_diameter" -> "Hole diameter" */
export function valueName(key: string) {
  const words = key.replace(/_/g, " ");
  return words[0].toUpperCase() + words.slice(1);
}

/** Where a connector sits: "bottom edge, 31.3 mm left of the middle". */
export function offsetText({ side, at }: { side: string; at: number }, units: DisplayUnits) {
  if (Math.abs(at) < 0.05) return `${side} edge, in the middle`;
  const flat = side === "top" || side === "bottom";
  const way = flat ? (at < 0 ? "left of" : "right of") : at < 0 ? "below" : "above";
  return `${side} edge, ${formatLength(Math.abs(at), units)} ${way} the middle`;
}
