"""The parts library: every bundled file is sound, and `part()` gives sizes measured from the centre."""

from __future__ import annotations

import pytest

from cadkit.parts import PartError, list_parts, load_part


def test_every_bundled_part_loads_and_has_a_source():
    parts = list_parts()
    assert len(parts) >= 20
    for p in parts:
        assert p.source.startswith("https://"), p.id
        if p.screw:
            assert p.screw_hole, f"{p.id}: no clearance hole known for {p.screw}"


def test_holes_and_ports_are_measured_from_the_centre():
    pi = load_part("raspberry-pi-5")
    assert pi.size == (85.0, 56.0, 1.6)
    assert set(pi.holes) == {(-39.0, -24.5), (19.0, -24.5), (-39.0, 24.5), (19.0, 24.5)}
    assert pi.ports["USB-C power"] == ("bottom", -31.3)
    assert pi.ports["USB B"] == ("right", 19.0)


@pytest.mark.parametrize("part_id", ["raspberry-pi-4", "nema-17", "battery-aa", "bearing-608", "battery-9v"])
def test_shapes_are_the_right_size_and_leave_room(part_id):
    p = load_part(part_id)
    tight, loose = p.shape(), p.shape(clearance=0.3)
    for shape, c in ((tight, 0.0), (loose, 0.3)):
        assert shape.is_valid
        bb = shape.bounding_box()
        assert bb.size.X == pytest.approx(p.size[0] + 2 * c, abs=1e-3)
        assert bb.size.Y == pytest.approx(p.size[1] + 2 * c, abs=1e-3)
        assert bb.min.Z == pytest.approx(-c, abs=1e-6)
    assert (tight - loose).volume == pytest.approx(0, abs=1e-6)  # the loose one covers the real one


def test_a_model_uses_the_library_and_the_projects_own_parts(make_project, cli):
    root = make_project(
        """
        from build123d import Box
        from cadkit import Body, part

        def build(p):
            board, mine = part("raspberry-pi-pico"), part("my-sensor")
            return {"tray": Body(Box(board.size[0] + mine.size[0], 60, 5))}
        """
    )
    (root / "parts").mkdir()
    mine = root / "parts" / "my-sensor.toml"
    mine.write_text('name = "Mine"\ncategory = "Boards"\nsource = "measured"\nkind = "box"\nsize = [10.0, 12.0, 3.0]\n', encoding="utf-8")
    code, res = cli("check", str(root))
    assert code == 0, res
    assert res["bodies"][0]["bbox"][0] == 31.0
    code, res = cli("parts", "my-sensor", "--path", str(root))
    assert code == 0 and res["parts"][0]["size"] == [10.0, 12.0, 3.0]

    mine.write_text('name = "Mine"\ncategory = "Boards"\nsource = "measured"\nkind = "box"\nsize = [10.0, 12.0]\n', encoding="utf-8")
    code, res = cli("check", str(root))
    assert code == 2 and "size needs 3 numbers" in res["errors"][0]


def test_unknown_part(cli, tmp_path):
    with pytest.raises(PartError, match="cadkit parts"):
        load_part("../profiles/generic-256")
    code, res = cli("parts", "nope", "--path", str(tmp_path))
    assert code == 2 and "nope" in res["errors"][0]


@pytest.mark.parametrize(
    ("text", "why"),
    [
        ('kind = "box"\nsize = [1, 2, 3]\n', "needs name"),
        ('name = "a"\ncategory = "b"\nsource = "c"\nkind = "blob"\nsize = [1, 2, 3]\n', "kind must be"),
        ('name = "a"\ncategory = "b"\nsource = "c"\nkind = "board"\nsize = [1, 2, 3]\nholes = [[5, 1]]\n', "outside the part"),
        ('name = "a"\ncategory = "b"\nsource = "c"\nkind = "cylinder"\nlength = 3\n', "needs diameter"),
        ('name = "a"\ncategory = "b"\nsource = "c"\nkind = "box"\nsize = [1, 2, 3]\nsizee = 1\n', "unknown keys"),
    ],
)
def test_bad_part_files_say_what_is_wrong(tmp_path, text, why):
    (tmp_path / "parts").mkdir()
    (tmp_path / "parts" / "x.toml").write_text(text, encoding="utf-8")
    with pytest.raises(PartError, match=why):
        load_part("x", tmp_path)
