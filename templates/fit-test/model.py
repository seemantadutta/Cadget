"""Fit test: finds the gap your printer and filament need between parts that fit together.

1. Print both bodies flat, with the settings and filament you use for real parts.
2. Push the peg into each hole. Pick the one that fits the way you want: snug, or free to move.
3. Count the dots in front of that hole. The gap is dots x gap_step (0.05 mm), on each side:
   4 dots are 0.20 mm.
4. In Cadget, enter it in Preferences > Printer > Fit gap. Or run `cadkit set-fit 0.2` in a project.
"""

from build123d import *

from cadkit import Body

BOTTOM = (Align.CENTER, Align.CENTER, Align.MIN)
DOT = 1.4
DOT_PITCH = 2.8
DOTS_IN_ROW = 5


def gaps(p):
    return [p.gap_step * (i + 1) for i in range(p.gap_count)]


def pitch(p):
    return max(p.peg_diameter + 2 * gaps(p)[-1] + 4, DOTS_IN_ROW * DOT_PITCH + 2)


def make_plate(p):
    step = pitch(p)
    dots_deep = 2 * DOT_PITCH + 2
    depth = p.peg_diameter + 2 * gaps(p)[-1] + 6
    length = step * p.gap_count + 2
    plate = Pos(0, -dots_deep / 2, 0) * extrude(RectangleRounded(length, depth + dots_deep, 2), p.thickness)
    for i, gap in enumerate(gaps(p)):
        x = (i - (p.gap_count - 1) / 2) * step
        plate -= Pos(x, 0, 0) * Cylinder(p.peg_diameter / 2 + gap, 3 * p.thickness)
        for d in range(i + 1):
            row, col = divmod(d, DOTS_IN_ROW)
            in_row = min(DOTS_IN_ROW, i + 1 - row * DOTS_IN_ROW)
            at = Pos(x + (col - (in_row - 1) / 2) * DOT_PITCH, -depth / 2 - 0.5 - row * DOT_PITCH, p.thickness - 0.6)
            plate -= at * Cylinder(DOT / 2, 2, align=BOTTOM)
    return plate


def make_peg(p):
    """A straight peg on a wide grip. The tip is chamfered, so a bulging first layer can't spoil the test."""
    grip = extrude(RegularPolygon(p.peg_diameter / 2 + 4, 6), 5)
    peg = Pos(0, 0, 5) * Cylinder(p.peg_diameter / 2, p.thickness + 4, align=BOTTOM)
    peg = chamfer(peg.edges().group_by(Axis.Z)[-1], 0.6)
    return Pos(0, p.peg_diameter + 14, 0) * (grip + peg)


def build(p):
    return {
        "plate": Body(make_plate(p), color="#577590"),
        "peg": Body(make_peg(p), color="#F3722C"),
    }
