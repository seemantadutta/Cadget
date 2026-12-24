"""Drawer divider: one long strip and a number of cross strips that slot into it.

Measure the drawer and take 1 mm off each way. The long strip is slotted from the top and the
cross strips from below. Shown put together; print the strips lying flat.
"""

from build123d import *

from cadkit import Body

BOTTOM = (Align.CENTER, Align.CENTER, Align.MIN)


def cross_positions(p):
    pitch = p.length / (p.cross_count + 1)
    return [-p.length / 2 + pitch * (i + 1) for i in range(p.cross_count)]


def build(p):
    slot = p.thickness + 2 * p.fit_clearance
    half = p.height / 2 + p.fit_clearance  # a little deeper than half, so the tops end up level

    long_strip = Box(p.length, p.thickness, p.height, align=BOTTOM)
    for x in cross_positions(p):
        long_strip -= Pos(x, 0, p.height - half) * Box(slot, 2 * slot, p.height, align=BOTTOM)

    cross = Box(p.thickness, p.depth, p.height, align=BOTTOM)
    cross -= Pos(0, 0, half - p.height) * Box(2 * slot, slot, p.height, align=BOTTOM)

    bodies = {"long": Body(long_strip, color="#2A9D8F")}
    for i, x in enumerate(cross_positions(p), 1):
        bodies[f"cross_{i}"] = Body(Pos(x, 0, 0) * cross, color="#E9C46A")
    return bodies
