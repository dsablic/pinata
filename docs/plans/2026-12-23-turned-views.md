# Three-quarter Views Turned From The Drawn Ones

Imported art often has a front, a side and a back, and rarely a three-quarter view. `pinata import` starts a missing
three-quarter view as a copy of the side view, so every such character fails `threeQuarterViewFindings`, and its guide
is flat bands of the side view's colours: the face and the detail are gone although the drawn views hold them. This
plan builds those views from both neighbours. It is part of batch B of
[importing existing art](2026-11-05-import-existing-art.md).

## Design

- **When.** `frontSide` is turned from the front and the side, `backSide` from the back and the side. With only one
  neighbour drawn, the copy and the guide stay as they are.
- **Head** is the flat view's, moved over in one piece inside its outline. In `frontSide` the side view supplies what
  lies behind the ear; in `backSide` the edge of the back view is mirrored.
- **Torso** is an elliptical cylinder, row by row: as broad as the flat view's row and as deep as the side view's.
  Turned 45 degrees, each column takes its pixel from the view that shows that part of the surface.
- **Limbs** are the flat view's own pixels, moved to the turned joints; feet are the flat view's too, as drawn.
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
| Closer to drawn art | **missed**: lower on average in each view, but the knight's `backSide` is higher by 4.4 points |
| Holds together | met at 48 px and on the four imported characters; **missed** at 64 px on two examples |
| Round trip | met: 0.0% in every drawn view |
| Existing outputs | met: byte-identical; imports with one neighbour or drawn three-quarter views unchanged |
| Directions | on the two LPC characters, an image-model character and the model sheet: idle 72 of 96 (75%) and walk 71 of 96 (74%), both **missed**; of 24 each, front-left 15, front-right 15 and back-left 15 (**missed**), back-right 16 (met) |

Pixels that differ from the drawn three-quarter views, turned view against side copy, in percent:

| Character | `frontSide` | `backSide` |
|---|---|---|
| knight | 75.1 against 77.0 | 76.0 against 71.6 |
| dwarf | 71.6 against 79.3 | 62.7 against 84.6 |
| rogue | 61.8 against 76.3 | 60.3 against 76.9 |
| wizard | 55.1 against 54.0 | 54.1 against 56.7 |

- Feet that point the way the character faces do not settle the directions. Three versions gave 73 to 79 idle and 73
  to 79 walk of 96, and the most finished one 73 and 73. Back views that did not change moved by up to 3 of 24 between
  panels, so a change has to gain more than that to count.
- One judge carries the direction misses. On the last panel opus and sonnet name 59 of 64 idles (92%) and 61 of 64
  walks (95%) right, haiku 13 and 10 of 32. Haiku also misses plain side views, which the other two name right in 63
  of 64 answers over all cardinal views; three earlier panels split the same way. The gates count every judge and stay
  missed. The views are not redrawn for them: the hand-drawn control reads at 81% with the same three.
- Pixels that differ do not show whether a face is whole: heads squeezed row by row scored about the same, and the owner
  saw torn eyes. A test holds the middle of the turned head to the drawn one.
- The wizard's drawn three-quarter views are nearly its side view, so the copy scores well. The knight's turned cape is
  narrower than the drawn one, and its sword keeps the direction of the back view.
- At 64 px the rogue's `frontSide` has a hole of 46 px and the dwarf's `backSide` one of 28 px, where the space between
  arm and body closes. They are left open.
- In motion no frame of a walk or attack has loose pieces on the four characters measured. On average 1 to 4% of the
  turned views' edge is without outline then, more than the 0 to 3% of side copies.
- Known limits of the turned head: an eye drawn one pixel from the outline is cut to one pixel; on a head much wider
  than usual the ear can be found too far back, which leaves a ledge behind the crown; at 32 px a scrap of shoulder can
  leave a spike of 2 to 3 px at the neck.
