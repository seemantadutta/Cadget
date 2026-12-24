"""Wall hook with two countersunk screws.

The wall is at y = 0 and the hook stands out towards -Y. Print it lying on its side: the layers
then run along the hook, which is what makes it strong.
"""

from build123d import *

from cadkit import Body


def outline(p):
    """The hook seen from the side: plate, arm and tip."""
    t, h = p.thickness, p.hook_thickness
    out = t + p.reach  # inside of the tip
    shape = make_face(
        Plane.YZ
        * Polyline(
            (0, 0), (-out - h, 0), (-out - h, p.tip_height), (-out, p.tip_height), (-out, h), (-t, h), (-t, p.height), (0, p.height),
            close=True,
        )
    )
    return shape


def make_hook(p):
    t, h = p.thickness, p.hook_thickness
    hook = Pos(-p.width / 2, 0, 0) * extrude(outline(p), p.width, dir=(1, 0, 0))
    out = t + p.reach

    def edge_at(y, z):
        return [e for e in hook.edges().filter_by(Axis.X) if abs(e.center().Y - y) < 0.01 and abs(e.center().Z - z) < 0.01]

    # Round the inside corners, where a hook breaks, and the outside of the bend
    hook = fillet(edge_at(-t, h) + edge_at(-out, h), min(p.reach / 2, p.tip_height - h) * 0.6)
    hook = fillet(edge_at(-out - h, 0), h * 0.8)
    hook = fillet(edge_at(-out - h, p.tip_height) + edge_at(-out, p.tip_height), h * 0.35)

    # Both screws sit above the tip, so a screwdriver can reach them
    low = p.tip_height + p.screw_head / 2 + 4
    high = p.height - p.screw_head / 2 - 4
    for z in (low, high):
        front = Plane(origin=(0, -t, z), z_dir=(0, -1, 0))
        hook -= front * CounterSinkHole(p.screw_hole / 2, p.screw_head / 2, depth=t + 1)
    return hook


def build(p):
    return {"hook": Body(make_hook(p), color="#C8553D")}
