"""How much filament a body needs, estimated from its geometry.

A slicer prints a solid skin (walls, top and bottom) and fills the rest partly. So:

    weight = density x (skin + infill share x (volume - skin)),   skin = surface area x SKIN_MM

It leaves out supports, brims and purging, and the slicer's own number is always the better one.
"""

from __future__ import annotations

import re
from typing import Any

from .body import Body

DEFAULT_INFILL = 15.0
SKIN_MM = 0.9  # two 0.42-0.45 mm walls; top and bottom layers are usually about 1 mm
DEFAULT_MATERIAL = "PLA"

# g/cm3, typical values for each kind of filament. Brands differ by a few percent.
DENSITY = {
    "PLA": 1.24, "PLA-CF": 1.24, "PETG": 1.27, "PETG-CF": 1.25, "PET-CF": 1.30, "PCTG": 1.27, "ABS": 1.04, "ASA": 1.05,
    "TPU": 1.22, "PC": 1.19, "PA": 1.12, "PA-CF": 1.09, "PP": 0.93, "HIPS": 1.06, "PVA": 1.24,
}


def density(material: str | None) -> tuple[float, bool]:
    """(g/cm3, known). `material` is free text such as "Clear PETG"; an unknown one counts as PLA."""
    text = re.sub(r"\bNYLON\b", "PA", (material or "").upper())
    text = re.sub(r"\bPA\d+", "PA", text)
    for name in sorted(DENSITY, key=len, reverse=True):
        if re.search(rf"(?<![A-Z0-9]){name}(?![A-Z0-9])", text):
            return DENSITY[name], True
    return DENSITY[DEFAULT_MATERIAL], False


def body_weight(body: Body) -> dict[str, Any]:
    """The two weights that give an estimate for any infill: see `printed_g`."""
    volume = max(0.0, body.shape.volume)
    rho, known = density(body.material)
    skin = min(volume, body.shape.area * SKIN_MM)
    return {"density_g_cm3": rho, "material_known": known,
            "solid_g": round(volume * rho / 1000, 3), "skin_g": round(skin * rho / 1000, 3)}


def printed_g(weight: dict[str, Any], infill: float = DEFAULT_INFILL) -> float:
    return weight["skin_g"] + infill / 100 * (weight["solid_g"] - weight["skin_g"])
