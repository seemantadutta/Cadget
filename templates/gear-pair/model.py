"""Two spur gears that turn on a base plate.

Both gears need the same module. The ratio is teeth_large / teeth_small. The gears lift off the
posts, so all three parts print flat. `backlash` moves the gears apart a little, because printed
teeth come out slightly fat.
"""

from bd_warehouse.gear import SpurGear
from build123d import *

from cadkit import Body, cached

BOTTOM = (Align.CENTER, Align.CENTER, Align.MIN)
PRESSURE_ANGLE = 20
TIP = 0.8  # tooth height above the pitch circle, in modules (1 = full height)
LIFT = 0.4  # the gears ride on a small collar, clear of the plate


@cached
def gear(module, teeth, thickness, bore):
    g = SpurGear(module=module, tooth_count=teeth, pressure_angle=PRESSURE_ANGLE, thickness=thickness, align=BOTTOM)
    # Take a little off the pointed tips: a nozzle can't print them anyway
    tip = module * (teeth / 2 + TIP)
    return (Part() + g) & (Cylinder(tip, 3 * thickness) - Cylinder(bore / 2, 3 * thickness))


def distance(p):
    return p.module * (p.teeth_small + p.teeth_large) / 2 + p.backlash


def make_base(p):
    d = distance(p)
    width = p.post_diameter + 14
    plate = Pos(d / 2, 0, 0) * extrude(SlotOverall(d + width, width), p.base_thickness)
    for x in (0, d):
        plate += Pos(x, 0, p.base_thickness) * Cylinder(p.post_diameter / 2 + 2, LIFT, align=BOTTOM)
        plate += Pos(x, 0, p.base_thickness) * Cylinder(p.post_diameter / 2, LIFT + p.thickness + 1, align=BOTTOM)
    return plate


def build(p):
    bore = p.post_diameter + 2 * p.fit_clearance
    z = p.base_thickness + LIFT
    large = gear(p.module, p.teeth_large, p.thickness, bore)
    small = gear(p.module, p.teeth_small, p.thickness, bore)
    # A tooth of the large gear points along +X, so turn the small one until a gap faces it
    turn = 180 / p.teeth_small if p.teeth_small % 2 == 0 else 0
    return {
        "base": Body(make_base(p), color="#6C757D"),
        "gear_large": Body(Pos(0, 0, z) * large, color="#457B9D"),
        "gear_small": Body(Pos(distance(p), 0, z) * Rot(0, 0, turn) * small, color="#E76F51"),
    }
