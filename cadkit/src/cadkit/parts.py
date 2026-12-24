"""Sizes of bought parts (boards, motors, batteries, inserts), so a design doesn't have to guess.

    from cadkit import part

    pi = part("raspberry-pi-5")
    pi.size                 # (85.0, 56.0, 1.6)
    pi.holes                # hole centres, measured from the centre of the part
    pi.ports["USB-C power"] # (side, position along that side from the centre)
    pi.shape(clearance=0.3) # a stand-in solid, 0.3 mm larger all round, to subtract or to look at

Each part is a TOML file in `parts/`, with the drawing or datasheet its numbers come from. In the
files, holes and ports are measured from the part's bottom left corner, as drawings do; here they
are measured from its centre, as models do. A project's own `parts/<id>.toml` wins.
"""

from __future__ import annotations

import inspect
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .resources import data_dir
from .tomlcompat import tomllib

ID_RE = re.compile(r"^[a-z0-9][a-z0-9\-]*$")
KINDS = ("board", "box", "motor", "cylinder")
SIDES = ("left", "right", "top", "bottom")
KEYS = {"name", "category", "source", "kind", "notes", "size", "corner_radius", "diameter", "length", "bore",
        "hole_diameter", "holes", "screw", "ports", "values"}

# Clearance holes for metric screws, ISO 273 medium fit, mm.
SCREW_HOLES = {"M1.6": 1.8, "M2": 2.4, "M2.5": 2.9, "M3": 3.4, "M4": 4.5, "M5": 5.5, "M6": 6.6, "M8": 9.0}


class PartError(ValueError):
    pass


@dataclass(frozen=True)
class Part:
    id: str
    name: str
    category: str
    source: str
    kind: str
    size: tuple[float, float, float]
    """X, Y and Z of the box around it. Connectors and shafts that stand out are not included."""
    notes: str = ""
    corner_radius: float = 0.0
    diameter: float | None = None
    bore: float | None = None
    hole_diameter: float | None = None
    holes: tuple[tuple[float, float], ...] = ()
    screw: str | None = None
    ports: dict[str, tuple[str, float]] = field(default_factory=dict)
    values: dict[str, float] = field(default_factory=dict)

    @property
    def screw_hole(self) -> float | None:
        """Diameter of a hole that the part's screws pass through freely."""
        return SCREW_HOLES.get(self.screw or "")

    def shape(self, clearance: float = 0.0) -> Any:
        """A simple solid the size of the part, centred on X and Y, standing on z = 0.

        `clearance` makes the outside larger by that much on every side (and holes smaller), so
        subtracting the shape leaves a pocket the part fits in. It then reaches below z = 0 too.
        """
        from build123d import Align, Axis, Box, Cylinder, Pos, fillet

        low = (Align.CENTER, Align.CENTER, Align.MIN)
        c = clearance
        x, y, z = (v + 2 * c for v in self.size)
        if self.kind == "cylinder":
            solid = Cylinder(self.diameter / 2 + c, z, align=low)
            if self.bore and self.bore > 2 * c:
                solid -= Cylinder(self.bore / 2 - c, z, align=low)
        else:
            solid = Box(x, y, z, align=low)
            if self.corner_radius:
                solid = fillet(solid.edges().filter_by(Axis.Z), self.corner_radius + c)
            if self.kind == "board" and self.hole_diameter and self.hole_diameter > 2 * c:
                for hx, hy in self.holes:
                    solid -= Pos(hx, hy, 0) * Cylinder(self.hole_diameter / 2 - c, z, align=low)
        if self.kind == "motor":
            v = self.values
            solid += Pos(0, 0, z) * Cylinder(v["pilot_diameter"] / 2 + c, v["pilot_height"], align=low)
            solid += Pos(0, 0, z) * Cylinder(v["shaft_diameter"] / 2 + c, v["shaft_length"], align=low)
        return Pos(0, 0, -c) * solid

    def to_json(self) -> dict[str, Any]:
        d = {k: v for k, v in self.__dict__.items() if v not in (None, (), {}, "", 0.0)}
        d["size"] = list(self.size)
        if self.holes:
            d["holes"] = [list(h) for h in self.holes]
        if self.ports:
            d["ports"] = [{"name": n, "side": s, "at": a} for n, (s, a) in self.ports.items()]
        if self.screw_hole:
            d["screw_hole"] = self.screw_hole
        return d


def _read(path: Path) -> Part:
    def bad(why: str) -> PartError:
        return PartError(f"Part {path.name}: {why}")

    try:
        d = tomllib.loads(path.read_text(encoding="utf-8"))
    except tomllib.TOMLDecodeError as e:
        raise bad(str(e)) from None
    unknown = set(d) - KEYS
    if unknown:
        raise bad(f"unknown keys: {', '.join(sorted(unknown))}")
    missing = [k for k in ("name", "category", "source", "kind") if not isinstance(d.get(k), str) or not d[k]]
    if missing:
        raise bad(f"needs {', '.join(missing)}")
    if d["kind"] not in KINDS:
        raise bad(f"kind must be one of {', '.join(KINDS)}")
    try:
        if d["kind"] == "cylinder":
            dia = float(d["diameter"])
            size = (dia, dia, float(d["length"]))
        else:
            dia = None
            size = tuple(float(v) for v in d["size"])
            if len(size) != 3:
                raise bad("size needs 3 numbers")
        if min(size) <= 0:
            raise bad("sizes must be above 0")
        holes = []
        for hx, hy in d.get("holes", []):
            if not (0 <= hx <= size[0] and 0 <= hy <= size[1]):
                raise bad(f"hole [{hx}, {hy}] is outside the part")
            holes.append((round(hx - size[0] / 2, 3), round(hy - size[1] / 2, 3)))
        ports = {}
        for p in d.get("ports", []):
            if p["side"] not in SIDES:
                raise bad(f"port side must be one of {', '.join(SIDES)}")
            along = size[1] if p["side"] in ("left", "right") else size[0]
            ports[p["name"]] = (p["side"], round(p["at"] - along / 2, 3))
        values = {k: float(v) for k, v in d.get("values", {}).items()}
        if d["kind"] == "motor":
            values["pilot_diameter"], values["pilot_height"], values["shaft_diameter"], values["shaft_length"]  # noqa: B018
    except KeyError as e:
        raise bad(f"needs {e.args[0]}") from None
    except (TypeError, ValueError) as e:
        raise e if isinstance(e, PartError) else bad(str(e)) from None
    return Part(
        id=path.stem, name=d["name"], category=d["category"], source=d["source"], kind=d["kind"], size=size,
        notes=d.get("notes", ""), corner_radius=float(d.get("corner_radius", 0)), diameter=dia, bore=d.get("bore"),
        hole_diameter=d.get("hole_diameter"), holes=tuple(holes), screw=d.get("screw"), ports=ports, values=values,
    )


def _files(project_dir: Path | None) -> dict[str, Path]:
    files = {p.stem: p for p in data_dir("parts").glob("*.toml")}
    if project_dir is not None:
        files.update({p.stem: p for p in (project_dir / "parts").glob("*.toml")})
    return files


def list_parts(project_dir: Path | None = None) -> list[Part]:
    parts = [_read(p) for p in _files(project_dir).values()]
    return sorted(parts, key=lambda p: (p.category, p.id))


def load_part(part_id: str, project_dir: Path | None = None) -> Part:
    files = _files(project_dir)
    if not ID_RE.match(part_id) or part_id not in files:
        raise PartError(f"No part named {part_id!r}. 'cadkit parts' lists them; a project can add its own in parts/<id>.toml")
    return _read(files[part_id])


def part(part_id: str) -> Part:
    """A part by id, from the project's own parts/ folder or cadkit's library."""
    from . import fncache

    root = fncache.project_root()
    if root is None:  # model.py run on its own, not by cadkit: look next to the file that asks
        root = Path(inspect.stack()[1].filename).resolve().parent
    return load_part(part_id, root)
