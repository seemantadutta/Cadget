"""Cable clip: push the cable in from the top, hold the clip down with one screw.

Print it on its side, so the arms bend along the layers and don't split.
"""

from math import asin, cos, radians, sin

from build123d import *

from cadkit import Body


def make_clip(p):
    r = p.cable_diameter / 2
    outer = r + p.wall
    z = p.base_thickness + r  # centre of the cable; the ring overlaps the base
    tab = p.screw_head + 4

    ring = Pos(0, z) * Circle(outer)
    # The opening is a wedge from the centre, and the ends of the arms are round, so the cable slides in
    middle = r + p.wall / 2
    half = asin((p.opening * r + p.wall / 2) / middle)
    far = 3 * outer
    ring -= Pos(0, z) * make_face(Polyline((0, 0), (-far * sin(half), far * cos(half)), (far * sin(half), far * cos(half)), close=True))
    for side in (-1, 1):
        ring += Pos(side * middle * sin(half), z + middle * cos(half)) * Circle(p.wall / 2)
    base = Pos(tab / 2, p.base_thickness / 2) * Rectangle(2 * outer + tab, p.base_thickness)
    profile = ring + base - Pos(0, z) * Circle(r)

    clip = extrude(Plane.XZ * profile, p.width / 2, both=True)
    x = outer + tab / 2
    clip -= Pos(x, 0, 0) * Cylinder(p.screw_hole / 2, 4 * p.base_thickness)
    return clip


def build(p):
    return {"clip": Body(make_clip(p), color="#4B4E6D")}
