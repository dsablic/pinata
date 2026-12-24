# Import Existing Art

Every character so far was drawn for Piñata, in its skin format. A user often has art already: a sprite someone drew,
in one pose per direction. This plan takes existing CC pixel-art characters through the tool (cut into parts, the
hidden areas drawn, rigged, animated with walk, idle, jump and a cape, exported) and judges the result. Hand-animated
sheets of the same art (LPC walks) make the cleanest motion comparison yet: the art is equal, only the motion differs.

## Design

- **`pinata import`.** Input: one image per available direction (a standing frame) and points marked on it (joints:
  hips, knees, ankles, toes, shoulders, elbows, wrists, neck, head; free names allowed, as in the
  [image-and-points](2026-10-30-image-points.md) model). Output: a character folder (rig fitted to the points,
  retarget, a five-view `skin.json` whose part sprites are cut from the image along the bones). The points can be
  proposed by an agent and corrected; the cut is deterministic given the points.
- **One view is enough.** The usual input is a single image (a front or side view, from a CC set or an image
  model). `import` fits the rig to it and renders a view guide for each of the five views: the fitted rig posed at
  rest in that view, each part's region at its projected place and size, filled with the source part's colours. The
  AI author paints each missing view over its guide instead of inventing it; the direction checks and `pinata
  review` catch views that do not read.
- **Hidden areas.** A cut leaves holes (the torso under the arm, the far leg behind the near one). `import` marks them
  and lists them; the author (an agent) draws them, guided by `check`. Views the source lacks (the three-quarter
  views of a four-direction set) are drawn by the author from the neighbouring views; `import` starts each from the
  nearer cardinal view and says so.
- **Art from people or from image models alike.** Image-model output is rarely clean pixel art: it is upscaled off
  the pixel grid, anti-aliased, noisy in colour, on an opaque or checkered background, and its views of one character
  disagree. `import` normalises every input the same way and reports what it did: the background removed, the pixel
  grid found and the image reduced to one pixel per art pixel, the palette reduced to the art's colours (a stated
  limit), stray pixels cleaned. Views that disagree (proportions, colours, details) are reported, not silently
  merged; the author redraws them over the view guides.
- **One scale and one palette per character.** The views of one character are normalised together: one character scale
  and one palette are found over all of them, so no view comes out a pixel taller or a shade off. The source images may
  have different grid sizes; what is shared is the character's height in art pixels. A view that does not fit the
  shared scale or palette is reported.
- **Not only sprites.** The input may be any character image: a high-resolution illustration, a painting, vector art,
  a 3D render. When `import` finds no pixel grid, it converts the image to pixel art at a chosen character height
  (48 px by default) with a palette budget and an outline, says so, and the author cleans the result up as part of
  the skin; a sprite input skips this step.
- **Detail the size cannot carry.** A conversion writes a comparison sheet of the character at 48 and 64 px and warns
  when small features of the source (the eyes, a buckle) are lost at the chosen height, naming them by place, so the
  author picks a larger height or redraws them. The warning does not fail the import.
- **The skins path, not a mesh warp.** Imported art becomes part sprites in the existing renderer, so the export,
  every gate, `check`, `review` and the MCP server work unchanged. The image-and-points mesh warp stays a separate
  plan.
- **Sources and licences.** LPC characters (CC-BY-SA/GPL) stay outside the repository, as the calibration control
  does, and are used for the motion comparison; one CC0 character (OpenGameArt CC0 or a CC0 tileset) may be committed
  as an import example with its licence noted.

## Gates (fixed before implementation)

| Gate | Threshold | Notes |
|---|---|---|
| Import round trip | the imported character's standing frame in each source direction, drawn by the renderer at rest, differs from the source frame in at most 2% of its opaque pixels | the cut and the rig lose nothing visible |
| Every export gate | each imported character exports with every author gate passing | as the examples |
| Directions | the facing-readability gates on the imported characters (idle 90%, each direction 2 of 3, walk 80%) | the views the source lacks are included |
| Motion against hand animation | a blind pairwise panel, same art: Piñata's walk strip against the LPC hand-animated walk strip, per character and direction, both orders, with controls; Piñata's walk is preferred or tied in at least 40% of answers | the first measure of motion alone; 40% means close to hand animation, not better |
| A fresh agent imports | a fresh agent with only the guide and the MCP server imports one LPC character to a passing export within 10 `check` runs | as the exit test |
| From one view | a fresh agent given only the front standing frame of an LPC character reaches a passing export and the direction gates (idle 90%) | the views drawn over the guides |
| Image-model input | an image-model character (CC0, upscaled off-grid, with a background) is normalised to its pixel grid and palette and imported to a passing export; on a clean sprite deliberately upscaled 3x with blur and a background, normalisation recovers the original exactly or within 1% of its pixels | the same tool for both sources |
| Views agree | the views of one clean character, each degraded differently (upscale factor, blur, colour noise, background), come back at the original character height in every view and with one shared palette, no larger than the original's; control: normalising each view alone must fail on the same inputs | one scale and one palette per character |
| Not a sprite | a CC0 high-resolution character illustration imports to pixel art at 48 px and a passing export; a blind choice panel matches the pixel-art idle frame to its source illustration among four illustrations in at least 90% of answers | the character survives the conversion |
| Existing outputs | byte-identical | import adds a path |

## Batches

- **A. Import:** normalisation (all views together), the size comparison and its warning, points, the cut, the rig
  fit, the hidden-area list, the view guides, the round-trip and views-agree gates, on two LPC characters, one CC0
  character, one image-model character and one illustration. Review.
- **B. Animate:** hidden areas and missing views drawn, a cape, the export gates and the direction gates. Review.
- **C. Judged:** the pairwise panel against the LPC hand-animated walks; the fresh-agent import, from all views and
  from one view. Review.

Order: after the direction checks in `pinata check` (built), so imported characters meet them.

## Results

Batch A, normalisation of sprites (`src/import/`, `npm run normalise`), measured on the five resting views of the four
skinned examples (20 sprites):

| Gate | Result |
|---|---|
| Image-model input, the 3x recovery | met: every sprite within 1% on a plain and on a checkered background |
| Views agree | met on all four characters (views at 2x to 6x with different blur, noise and backgrounds); the control fails on the palette, while the heights of these views also come out right one by one |

- Strong noise merges colours of the art that lie closer together than the noise: with noise of 6 to 10 levels up to
  11% of the dwarf's pixels come back in a neighbouring colour. Shape and height are not affected.
- Blur wider than an art pixel (three pixels at 2x) is not recovered; those views are reported.
- An independent review confirmed ten defects, most of them wrong results with nothing reported (flat art at 2x taken
  for a native sprite, a doubled scale, white art hollowed out on white, specks counted in the height, noise in one
  view changing the others). Each is fixed or reported, and its case is a test. Known and left: at scales of 2.2 to
  2.5 with bilinear blur the scale is right but 7 to 16% of the pixels have a wrong colour.
- Real files: two LPC characters pass through unchanged (48 px, 22 colours); a CC0 hero sprite too (63 px, 14
  colours); a CC0 walk sheet is reported as 26 figures; the CC0 Flame Knight, 2664 by 3079, is found to have 8 px per
  art pixel and stands 374 art pixels tall, so it needs the conversion to a smaller height; a third Flame Knight image
  is reported as having no grid. No image-model file has been through it yet, and its grid may be uneven.

The cut and the rig fit (`pinata import`), on two LPC characters (a clothed one and an armoured one) from their front,
side and back standing frames, with the points marked by an agent:

| Gate | Result |
|---|---|
| Import round trip | met: no pixel differs in any of the six frames |
| Every export gate | met on both characters |

- The round trip cannot see where the parts were cut. Measured on own characters with known parts, 78% of the pixels go
  to the right part; this is a test.
- An independent review reproduced fourteen defects, among them parts shifted by a pixel in boxes of odd width, swapped
  sides accepted, limbs and detached pieces dropped, and packages written that do not load. They are fixed, and the
  main cases are tests.

- `check` fails on both for the three-quarter views, which are copies of the side view until batch B draws them, and on
  the clothed one for `maxThinFraction` (0.50 against 0.25), a gate on the fitted mannequin.
- From the side, the feet in the walk spread as wide as in the LPC hand animation: 24 px at most against 25 on both
  characters.

- Art with no grid or too tall is converted at a chosen body height, with the comparison sheet and the lost-detail
  lines. A CC0 vector character (Kenney's modular pack, front view, 588 px) converts at 48 px with its eyes, brows and
  mouth, imports with no pixel differing and walks; at 24 px both eyes and both brows are named as lost.
- An independent review of the conversion reproduced ten defects, among them a crash on art just under the wanted
  height, views left at two heights, thin outlines broken up and losses that went unnamed. They are fixed and tested.

- `import` writes a guide for each missing view and a points file for all five. From one front view the unpainted guides
  import with no pixel differing, on both LPC characters and the CC0 illustration.
- The illustration's four missing views were painted over its guides and imported with no pixel differing. Its side view
  showed that limbs drawn on top of each other were split between them, so the near one takes the pixels and the far one
  is a copy.

- Two CC0 sprites import with no pixel differing: a 31 px character from its front, side and back frames, and a 63 px
  caped hero from the front. `check` fails the small one on `kneeSpeedDegPerSec` (799 against 600), `idleFootMisses` (4)
  and the three-quarter copies, and its short legs make the walk hard to read beside its own hand animation.
- The small sprite's feet spread 11 px at most against 17 in its hand animation. Its legs are 6 px long, and a wider
  swing (`amplitude` up to 1.8, `stride` up to 1.7) adds 1 to 2 px: the hand animation stretches the legs, which the rig
  does not do.

- Three image-model characters import from their drawn views and pass `check`, as do both LPC characters and the CC0
  illustration of a duchess ([feet on the ground](2026-12-24-imported-feet.md)).

Open in batch A: the small sprite's failing gates.

Batches B and C, on the two LPC characters unless named, three judges, controls held:

| Gate | Result |
|---|---|
| Directions | not met: two panels of the LPC characters gave 40 and 36 of 48 idle (83% and 75% against 90%), and the same for walk against 80%, the later one with the wide arm swing |
| Motion against hand animation | not met: never preferred, tied in 7 of 36 answers (19% against 40%) |
| A fresh agent imports | a passing `check` on the 6th run and a passing export from the LPC knight's three views; open, since it used the command line and not the MCP server |
| From one view | a passing `check` on the 5th run and a passing export from the front alone; idle directions not met: 20 of 24 (83% against 90%) |

- Both agents lowered the arm swing by hand, because an idle hand came up to the face. The wide swing applies to
  walks, runs and turns only ([arm swing](2026-12-24-imported-arm-swing.md)).
- In side walks the two legs share their shades and merge as they pass, which hand animation avoids with a darker far
  leg. Built and [not in the tool](2026-12-24-far-limbs.md): the owner prefers the walks
  without it.
- A front three-quarter view built from the drawn ones is often read as the front. Pointing its feet the way it faces
  did not change that ([turned views](2026-12-23-turned-views.md)).
