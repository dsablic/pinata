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
