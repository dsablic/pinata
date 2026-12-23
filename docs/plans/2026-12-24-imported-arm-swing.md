# A Wider Arm Swing For Imported Characters

Hand-animated walks of small sprites swing the arms well clear of the body. `pinata import` writes no motion style, so
an imported character walks with the captured swing, which at 48 px stays on the hips. The examples already set
`style.amplitude` by hand. Part of [importing existing art](2026-11-05-import-existing-art.md).

Swing is the widest less the narrowest silhouette between 55% and 75% of the height, side view, over a walk:

| Character | By hand | Imported | Shoulders 2.5, elbows 1.5 |
|---|---|---|---|
| LPC base | 9 px | 4 px | 8 px |
| LPC knight | 9 px | 3 px | 7 px |
| 31 px sprite | 8 px | 2 px | 2 px |

## Design

- `import` writes `style.amplitude` for shoulders and elbows to `retarget.json`, so the author sees and can change it.
  Attacks ignore the style already (`database.ts`); runs and idles take it.
- The amount is one default for every import, chosen by the owner on a page that shows the candidates beside the hand
  animation. A side that carries something keeps the captured swing.
- Why the 31 px sprite does not respond is found before anything is built for it.

## Gates (fixed before implementation)

| Gate | Threshold |
|---|---|
| Swing | at least 75% of the hand animation's on both LPC characters |
| No harm | `check` on the imported characters fails nothing it passes without the change |
| Whole | no loose pieces in walk, run or idle in any of the eight directions that the captured swing does not have |
| Existing outputs | byte-identical for everything not imported |
| Look | the owner prefers it to the captured swing on walk, and does not find run or idle worse |
