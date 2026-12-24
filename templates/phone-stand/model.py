"""Phone stand: a base, a leaning back rest with a strut behind it, a ledge for the phone and a
slot for the cable.

Seen from the side it is one closed outline, so it prints lying on its side without supports.
The phone faces -Y.
"""

from math import cos, radians, sin

from build123d import *

from cadkit import Body


def make_stand(p):
    t = p.thickness
    a = radians(p.angle)
    ledge = p.phone_thickness + t  # how far the ledge reaches in front of the back rest

    def at(s, o):
        """A point s up the back rest and o in front of it, as (y, z). The ledge starts at s = 0."""
        return (s * cos(a) - o * sin(a), t + s * sin(a) + o * cos(a))

    front = at(0, ledge)[0]
    rear = front + p.base_depth

    def area(*points):
        return make_face(Polyline(*points, close=True))

    side = area((front, 0), (rear, 0), (rear, t), (front, t))
    side += area(at(0, 0), at(p.back_height, 0), at(p.back_height, -t), (at(0, -t)[0], 0), (at(0, 0)[0], 0))
    side += area(at(0, ledge), at(t, ledge), at(t, 0), at(0, -t), (at(0, -t)[0], 0), (front, 0))  # the ledge, solid down to the desk
    side += area(at(0, p.phone_thickness), at(t + p.lip_height, p.phone_thickness), at(t + p.lip_height, ledge), at(0, ledge))
    high = 0.55 * p.back_height
    side += area(at(high, -t / 2), (rear, t / 2), (rear - 1.6 * t, t / 2), at(high - 1.6 * t, -t / 2))  # the strut

    stand = extrude(Plane.YZ * side, p.width / 2, both=True)
    if p.cable_slot > 0:
        # Through the lip and the ledge, down to the base, so a cable can come up to the phone
        deep = at(t, 0)[0] - front
        stand -= Pos(0, front - 20, t) * Box(p.cable_slot, deep + 20, p.lip_height + 6 * t, align=(Align.CENTER, Align.MIN, Align.MIN))
    return stand


def build(p):
    return {"stand": Body(make_stand(p), color="#264653")}
