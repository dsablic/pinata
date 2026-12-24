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

- `import` writes `style.swing` for shoulders and elbows to `retarget.json`, so the author sees and can change it.
  Walks, runs and turns take it. Idles, attacks and jumps play as captured: widened, an idle hand reaches the face.
- The amount is one default for every import, chosen by the owner on a page that shows the candidates beside the hand
  animation. A side that carries something keeps the captured swing.
- The points file names the hands that carry something (`carrying`). Without it the import guesses from how far the
  forearm's pixels reach in the front and back views, and names the arm in a `note` line.
- The 31 px sprite does not respond because its arm is 6 px long and its torso 6 px wide: the hand stays over the body
  at any amplitude. Nothing is built for it; only longer arms in the swing would show.

## Gates (fixed before implementation)

| Gate | Threshold |
|---|---|
| Swing | at least 75% of the hand animation's on both LPC characters |
| No harm | `check` on the imported characters fails nothing it passes without the change |
| Whole | no loose pieces in walk, run or idle in any of the eight directions that the captured swing does not have |
| Existing outputs | byte-identical for everything not imported |
| Look | the owner prefers it to the captured swing on walk, and does not find run or idle worse |

## Results

Shoulders 2.5 and elbows 1.5, on the two LPC characters unless named.

| Gate | Result |
|---|---|
| Swing | met: 8 of 9 px and 7 of 9 px |
| No harm | met: the same gates pass as with the captured swing |
| Whole | met: no loose piece in walk, run or idle in eight directions, the 31 px sprite included |
| Existing outputs | met: the examples and baselines are unchanged |
| Look | met: the owner chose it over the captured swing and a smaller one |

Known limits of the guess, which `carrying` overrules: an upright weapon, a small one, or one only the side view shows
is missed, and a cloak reaching 4 px or more past the shoulders counts as something carried.
