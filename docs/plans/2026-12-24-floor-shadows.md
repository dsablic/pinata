# Floor Shadows On Flat Backdrops

A flat backdrop with a soft shadow under the feet is a common picture from an image model. The border is one tone, so
the picture is cut as a plain one and the shadow stays on the figure. Follows
[uneven backdrops](2026-12-24-uneven-backdrops.md).

## Design

- After the flat cut, the backdrop is followed on into the picture as on an uneven one: by small steps, in the
  backdrop's hue, never brighter than it.
- Only the lowest part of the figure is followed. Shading higher up belongs to the figure, above all light clothes on a
  light backdrop.
- Shadows with a sharp edge stay on drawings of ordinary size: nothing tells them from grey shoes.
- The import reports a likely shadow and cuts it only when the points file says `clearShadow`: a pale hem or shoe can
  look the same in the pixels.
- A patch that covers a marked foot is kept and reported, since a shadow leaks into shoes of its own shade.

## Gates (fixed before implementation)

| Gate | Threshold |
|---|---|
| Known figures | the four example characters, smoothed, on grey, white and green with soft shadows 15%, 30% and 50% deep: at most 1% of the figure's area wrong, not counting a 2 px rim |
| Shoes | grey shoes on white in a shadow keep their pixels, at most 1% wrong |
| Light clothes | a white figure softly shaded on white loses nothing that the flat cut keeps, above its feet |
| Existing outputs | byte-identical for flat, checkered, noisy and cropped pictures without a shadow, and for every picture tried so far |

## Results

| Gate | Result |
|---|---|
| Known figures | met when asked for: at most 0.6% wrong in 360 pictures of 150 to 400 px tall figures, front and side |
| Shoes | met when the marked ankle and toe lie on the shoe: it stays, and with it a shadow of its shade. Marked above the shoe or on a dark lace, a shoe of the shadow's shade is lost, with a note |
| Light clothes | met: nothing is cut unless asked for, and then only in the lowest fifth |
| Existing outputs | met: 300 made pictures and 30 real ones are cut as before |

A note about a shadow that is not there appears on 1 of 80 pictures. A shadow under 4% of the figure gives no note. No
real picture with such a shadow has been tried.
