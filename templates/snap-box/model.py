"""Box with a lid that snaps shut.

The lid has a lip on each side that drops into the box. A ridge along the two long lips clicks
into a groove in the box wall. The lips stop short of the corners so the long ones can bend.
Shown closed. Print the lid upside down. If it closes too hard, lower `snap`.
"""

from build123d import *

from cadkit import Body

BOTTOM = (Align.CENTER, Align.CENTER, Align.MIN)


def rounded_block(length, width, radius, height, z0=0.0):
    radius = max(min(radius, min(length, width) / 2 - 0.01), 0.01)
    return Pos(0, 0, z0) * extrude(RectangleRounded(length, width, radius), height)


def ridge(length, y, z, depth, side):
    """A triangular bar along X with its base at y, pointing towards `side` (+1 or -1). Its 45 degree flanks print without supports."""
    outline = Polyline((y - side * 0.3, z - depth - 0.3), (y + side * depth, z), (y - side * 0.3, z + depth + 0.3), close=True)
    face = make_face(Plane.YZ * outline)
    return Pos(-length / 2, 0, 0) * extrude(face, length, dir=(1, 0, 0))


def corner_gap(p):
    return max(p.corner_radius, p.wall) + 2


def ridge_z(p):
    return p.height - p.lip_height + p.snap + p.fit_clearance + 1


def make_box(p):
    box = rounded_block(p.length, p.width, p.corner_radius, p.height)
    box -= rounded_block(p.length - 2 * p.wall, p.width - 2 * p.wall, p.corner_radius - p.wall, p.height, z0=p.floor)
    run = p.length - 2 * corner_gap(p) - 4
    for side in (-1, 1):
        inner = side * (p.width / 2 - p.wall)
        box -= ridge(run + 2 * p.fit_clearance + 1, inner, ridge_z(p), p.snap + p.fit_clearance, side)
    # A slot at one end to pry the lid open with a coin or a fingernail
    box -= Pos(p.length / 2, 0, p.height - 1.5) * Box(4 * p.wall, 14, 3, align=BOTTOM)
    return box


def make_lid(p):
    c = p.fit_clearance
    lid = rounded_block(p.length, p.width, p.corner_radius, p.lid_thickness, z0=p.height)
    z0 = p.height - p.lip_height
    x, y = p.length / 2 - p.wall - c, p.width / 2 - p.wall - c
    gap = corner_gap(p)
    run = p.length - 2 * gap
    for side in (-1, 1):
        lid += Pos(0, side * (y - p.lip_wall / 2), z0) * Box(run, p.lip_wall, p.lip_height, align=BOTTOM)
        lid += Pos(side * (x - p.lip_wall / 2), 0, z0) * Box(p.lip_wall, p.width - 2 * gap, p.lip_height, align=BOTTOM)
        lid += ridge(run - 4, side * y, ridge_z(p), p.snap + c, side)
    return lid


def build(p):
    return {
        "box": Body(make_box(p), color="#3E5C76"),
        "lid": Body(make_lid(p), color="#8FB8DE"),
    }
