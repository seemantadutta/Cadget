"""Weight estimates, overhangs, the fit clearance, and the maker templates."""

from __future__ import annotations

import pytest
from build123d import Box, Cylinder, Pos, chamfer

from cadkit.body import Body
from cadkit.fullcheck import overhang, thin_walls
from cadkit.project import load_project
from cadkit.weight import body_weight, density, printed_g

CUBE = "from build123d import Box\nfrom cadkit import Body\ndef build(p):\n    return {'cube': Body(Box(20, 20, 20), material='PLA')}\n"


@pytest.mark.parametrize(
    ("material", "expected"),
    [("PLA", 1.24), ("Clear PETG", 1.27), ("petg-cf", 1.25), ("PLA+", 1.24), ("Nylon", 1.12), ("PA6-CF", 1.09), ("TPU 95A", 1.22)],
)
def test_density_from_free_text(material, expected):
    assert density(material) == (expected, True)


def test_unknown_material_counts_as_pla():
    assert density("unobtainium") == (1.24, False)
    assert density(None) == (1.24, False)
    assert density("SPACER") == (1.24, False)  # "PA" inside a word is not nylon


def test_weight_between_skin_and_solid():
    w = body_weight(Body(Box(20, 20, 20), material="PLA"))
    assert w["solid_g"] == pytest.approx(9.92)
    assert printed_g(w, 100) == pytest.approx(9.92)
    assert w["skin_g"] < printed_g(w, 15) < 9.92
    thin = body_weight(Body(Box(50, 50, 1), material="PLA"))  # all skin: infill changes nothing
    assert printed_g(thin, 0) == pytest.approx(thin["solid_g"])


def test_weight_command(make_project, cli):
    root = make_project(CUBE)
    code, res = cli("weight", str(root), "--infill", "100", "--price", "20")
    assert code == 0, res
    assert res["weight"] == {"infill": 100.0, "total_g": 9.9, "cost": 0.2}
    assert res["bodies"][0]["printed_g"] == 9.9


def test_overhang():
    assert overhang(Body(Box(20, 20, 20))) is None  # flat on the plate
    table = Pos(0, 0, 10) * Box(30, 30, 4) + Box(6, 6, 20)
    found = overhang(Body(table))
    assert found["area_mm2"] == pytest.approx(30 * 30 - 36, rel=0.01)
    assert found["location"][2] == pytest.approx(8)
    assert overhang(Body(Pos(0, 0, 100) * Box(20, 20, 20))) is None  # each body prints on its own


def test_a_45_degree_chamfer_is_no_overhang():
    block = Box(20, 20, 20)
    assert overhang(Body(chamfer(block.faces().sort_by()[0].edges(), 5))) is None
    assert overhang(Body(chamfer(block.faces().sort_by()[0].edges(), 3, 6))) is not None or overhang(
        Body(chamfer(block.faces().sort_by()[0].edges(), 6, 3))
    )


def test_full_check_reports_overhangs(make_project, cli):
    root = make_project(
        "from build123d import Box, Pos\nfrom cadkit import Body\n"
        "def build(p):\n    return {'t': Body(Pos(0, 0, 10) * Box(30, 30, 4) + Box(6, 6, 20))}\n"
    )
    for _ in range(2):  # the second time from the cache
        code, res = cli("check", "--full", str(root))
        assert code == 0, res
        assert res["overhangs"][0]["body"] == "t" and res["problems"] == []
    code, res = cli("check", str(root))
    assert "overhangs" not in res


def test_gear_teeth_corners_are_not_thin_walls():
    from bd_warehouse.gear import SpurGear
    from build123d import Part

    gear = Part() + SpurGear(module=2.5, tooth_count=12, pressure_angle=20, thickness=6)
    assert thin_walls("gear", Body(gear), 0.6, 0.4) == []
    assert thin_walls("tube", Body(Cylinder(10, 10) - Cylinder(9.5, 10)), 1.2, 0.4)  # a real thin wall still is


# ------------------------------------------------------------------ fit clearance


def test_set_fit_changes_project_and_parameter(make_project, cli):
    root = make_project(CUBE, params="[fit_clearance]\nvalue = 0.2  # each side\nmax = 0.8\n")
    toml = root / "project.toml"
    toml.write_bytes(b'profile = "generic-256"  # mine\r\n[materials]\r\ndefault = "PLA"')
    assert load_project(root).fit_clearance_mm == 0.2  # the printer's usual one
    code, res = cli("set-fit", "0.25", "--path", str(root))
    assert code == 0 and res["parameter"] is True, res
    assert toml.read_bytes() == b'profile = "generic-256"  # mine\r\n[materials]\r\ndefault = "PLA"\r\n\r\n[fit]\r\nclearance_mm = 0.25\r\n'
    assert "value = 0.25  # each side" in (root / "params.toml").read_text(encoding="utf-8")
    code, res = cli("set-fit", "0.3", "--path", str(root))
    assert code == 0
    assert toml.read_bytes().count(b"[fit]") == 1 and load_project(root).fit_clearance_mm == 0.3
    assert cli("info", str(root))[1]["fit_clearance_mm"] == 0.3


def test_set_fit_keeps_other_keys_in_its_table(make_project, cli):
    root = make_project(CUBE)
    (root / "project.toml").write_text('[fit]\n# from the test print\n\n[materials]\ndefault = "PLA"\n', encoding="utf-8")
    assert cli("set-fit", "0.15", "--path", str(root))[0] == 0
    assert (root / "project.toml").read_text(encoding="utf-8") == (
        '[fit]\nclearance_mm = 0.15\n# from the test print\n\n[materials]\ndefault = "PLA"\n'
    )


@pytest.mark.parametrize("bad", ["-1", "9", "wide", "nan"])
def test_set_fit_refuses_nonsense(make_project, cli, bad):
    root = make_project(CUBE)
    before = (root / "project.toml").read_bytes()
    code, res = cli("set-fit", "--path", str(root), bad)
    assert code == 2 and "from 0 to 2" in res["errors"][0]
    assert (root / "project.toml").read_bytes() == before


def test_new_project_with_a_fit_clearance(tmp_path, cli):
    code, res = cli("new", str(tmp_path / "b"), "--template", "enclosure", "--fit-clearance", "0.3")
    assert code == 0, res
    info = cli("info", str(tmp_path / "b"))[1]
    assert info["fit_clearance_mm"] == 0.3
    assert {p["name"]: p["value"] for p in info["params"]}["fit_clearance"] == 0.3
    code, res = cli("new", str(tmp_path / "c"), "--fit-clearance", "5")
    assert code == 2 and not (tmp_path / "c").exists()


# ------------------------------------------------------------------ templates


@pytest.mark.parametrize(
    "template", ["snap-box", "wall-hook", "cable-clip", "drawer-divider", "gear-pair", "phone-stand", "fit-test"]
)
def test_template_passes_the_full_check(tmp_path, cli, template):
    root = tmp_path / template
    assert cli("new", str(root), "--template", template)[0] == 0
    code, res = cli("check", "--full", str(root), "--timeout", "120")
    assert code == 0, res
    assert res["problems"] == [] and res["bodies"]


def test_every_template_has_a_description(capsys):
    import json

    from cadkit.cli import main

    assert main(["templates", "--json"]) == 0
    items = json.loads(capsys.readouterr().out)
    assert items[0]["id"] == "empty" and all(t["description"] for t in items)
