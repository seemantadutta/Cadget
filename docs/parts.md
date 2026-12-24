# Parts library

`parts/` holds the sizes of things people buy and design around: boards, motors, fans, batteries, inserts, magnets. A model gets them with `part("<id>")` (see [the CLI reference](cadkit-cli.md#cadkit-parts-id---path-dir)), so neither you nor your agent has to guess where a mounting hole goes. In the app, **Parts** in the top bar shows them all.

Each part is one TOML file. The file name is its id.

```toml
name = "Raspberry Pi Pico"
category = "Boards"
source = "https://datasheets.raspberrypi.com/pico/pico-datasheet.pdf"
kind = "board"
size = [21.0, 51.0, 1.0]
hole_diameter = 2.1
holes = [[4.8, 2.0], [16.2, 2.0], [4.8, 49.0], [16.2, 49.0]]
screw = "M2"
notes = "The micro USB socket is 8 mm wide and stands 1.3 mm past the top edge."

[[ports]]
name = "Micro USB"
side = "top"
at = 10.5
```

| Field | Required | Meaning |
|---|---|---|
| `name`, `category` | yes | Shown in lists. |
| `source` | yes | Where the numbers come from: the maker's drawing or datasheet. For a part you measured yourself, in your own project, write "measured". |
| `kind` | yes | `board` (a plate with holes), `box`, `cylinder`, or `motor` (a box with a round boss and a shaft on top). |
| `size` | not for cylinders | `[x, y, z]` in mm, without connectors that stand out. |
| `diameter`, `length`, `bore` | cylinders | `bore` is optional. |
| `corner_radius` | no | Rounds the vertical edges. |
| `holes`, `hole_diameter` | no | Hole centres, **from the bottom left corner**, as drawings give them. |
| `screw` | no | `M2.5` and so on. Gives `screw_hole`, the medium clearance hole of ISO 273. |
| `ports` | no | Connectors: `name`, `side` (`left`, `right`, `top`, `bottom`, seen from above) and `at`, the middle of the connector from the bottom left corner. |
| `values` | motors | `pilot_diameter`, `pilot_height`, `shaft_diameter`, `shaft_length`. Other parts can have any named numbers here. |
| `notes` | no | Anything that could catch someone out. |

In Python, holes and ports are measured from the **centre** of the part instead, because `part(...).shape()` and most models are centred.

## Adding a part

1. Find the maker's drawing. Shop listings and forum posts are often wrong.
2. Add `parts/<id>.toml`. Say in `notes` which numbers the drawing doesn't give.
3. Run `cadkit parts <id>` and `pytest cadkit/tests/test_parts.py`.

A project can carry its own parts in `<project>/parts/<id>.toml`. They win over a bundled part with the same id. A function marked `@cached` doesn't notice when such a file changes, so call `part()` outside it and pass in the numbers.
