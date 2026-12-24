# Uneven Backdrops And Floor Shadows

Image models put characters on a backdrop that fades from light to dark, with a soft shadow on the floor. The cutter
expects one or two flat tones, so on such a picture the shadow is kept as part of the body, and clothes near the
backdrop's colour get holes. Part of [importing existing art](2026-11-05-import-existing-art.md).

## Design

- A plain backdrop whose border colours differ among themselves is uneven. It is followed from the border inwards: a
  pixel belongs to it when it is close to the backdrop beside it, so slow fades and soft shadows are followed and a
  sharp edge stops it, however near the two colours are.
- What is followed keeps the backdrop's hue and is not much darker than it, so it cannot run into a smoothly shaded
  figure of another colour.
- Gaps enclosed by the figure are compared with the backdrop around them, not with one tone.
- Flat, checkered and transparent backdrops are cut as before.

## Gates (fixed before implementation)

| Gate | Threshold |
|---|---|
| Known figures | the four example characters, smoothed, on a fading backdrop with a soft floor shadow: at most 1% of the figure's area wrong, not counting a 2 px rim |
| Like colours | the same with a figure part 12 levels from the backdrop: no hole in it |
| Real picture | the image-model man: no shadow beside the shoes and no hole in the trousers, in three views |
| Existing outputs | byte-identical for every flat, checkered or transparent picture tried so far |

## Results

| Gate | Result |
|---|---|
| Known figures | met: at most 0.15% wrong |
| Like colours | partly met: no hole up to 2 px of blur. Clothes of the backdrop's own hue, 12 levels lighter or darker, are lost at 3 px |
| Real picture | met at 48 px: no floor slab, no hole in the trousers. At full size thin slivers stay beside the shoes |
| Existing outputs | met: flat, checkered and noisy pictures are cut as before, also when they crop the figure |

Known limits: a shadow or glow that does not reach the border, strong fades and strong vignettes.
