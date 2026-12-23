# Three-quarter Views Turned From The Drawn Ones

Imported art often has a front, a side and a back, and rarely a three-quarter view. `pinata import` starts a missing
three-quarter view as a copy of the side view, so every such character fails `threeQuarterViewFindings`, and its guide
is flat bands of the side view's colours: the face and the detail are gone although the drawn views hold them. This
plan builds those views from both neighbours. It is part of batch B of
[importing existing art](2026-11-05-import-existing-art.md).

## Design

- **When.** `frontSide` is turned from the front and the side, `backSide` from the back and the side. With only one
  neighbour drawn, the copy and the guide stay as they are.
- **Head and torso** are elliptical cylinders, row by row: as broad as the flat view's row and as deep as the side
  view's. Turned 45 degrees, each column takes its pixel from the view that shows that part of the surface. In
  `frontSide` the side view supplies only what lies behind the ear, or its eye appears beside the front view's two.
- **Limbs** are the flat view's own pixels, moved to the turned joints; feet are the side view's.
- **Joints** are turned from where the two drawings show them, not from the rig, so parts meet as the art has them.
- **Outline.** Edge lines of the source are not carried inside the shape, and the new shape gets its own closed edge.
- **Use.** The turned view is the skin's view and also the guide, to be painted over where it needs it. The import says
  which views were turned.

## Gates (fixed before implementation)

| Gate | Threshold | Notes |
|---|---|---|
| Three-quarter check | `threeQuarterViewFindings` is 0 with nothing painted, on both LPC characters, the CC0 31 px sprite and the CC0 model sheet | all four fail with 4 |
| Closer to drawn art | on the four skinned examples imported from front, side and back alone, the turned views differ from the drawn three-quarter views in fewer pixels than the side copies do: lower on average in each view, and on no character higher by more than 2 points | control: the side copies |
| Holds together | no turned resting view has a detached piece or a hole that neither source has | torn edges fail |
| Round trip | 0% more than before in every drawn view | drawn views are not touched |
| Existing outputs | byte-identical, and imports with one neighbour or with drawn three-quarter views unchanged | a new path only |
| Directions | the parent plan's direction gates (idle 90%, each direction 2 of 3, walk 80%) | judged with the parent's batch B |

The owner judges the look on the viewing page. Independent review after the batch.

## Results

| Gate | Result |
|---|---|
| Three-quarter check | met: no findings on the two LPC characters, the 31 px sprite and the model sheet |
| Closer to drawn art | **missed**: lower on average in each view, but higher by more than 2 points on two characters |
| Holds together | met at 48 px and on the four imported characters; **missed** at 64 px on two examples |
| Round trip | met: 0.0% in every drawn view |
| Existing outputs | met: byte-identical; imports with one neighbour or drawn three-quarter views unchanged |
| Directions | not judged yet |

Pixels that differ from the drawn three-quarter views, turned view against side copy, in percent:

| Character | `frontSide` | `backSide` |
|---|---|---|
| knight | 73.0 against 77.0 | 77.0 against 71.6 |
| dwarf | 73.7 against 79.3 | 65.1 against 84.6 |
| rogue | 62.3 against 76.3 | 66.8 against 76.9 |
| wizard | 56.3 against 54.0 | 61.4 against 56.7 |

- The wizard's drawn three-quarter views are nearly its side view, so the copy scores well. The knight's turned cape is
  narrower than the drawn one, and its sword keeps the direction of the back view.
- At 64 px the rogue's `frontSide` has a hole of 46 px and the dwarf's `backSide` one of 28 px, where the space between
  arm and body closes. They are left open.
- In motion no frame of a walk or attack has loose pieces on the four characters measured. On average 1 to 4% of the
  turned views' edge is without outline then, more than the 0 to 3% of side copies.
- The face of the 31 px sprite is muddled: its features are one or two pixels wide.
