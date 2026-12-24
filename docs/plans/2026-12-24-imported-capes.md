# Capes on Imported Characters

A cape in imported art is cut into the torso and legs, so it stretches with them and never swings. Adding one means
editing the mannequin, the rig, the motion and the skin by hand. Four points on the picture should be enough.

## Design

- **Points.** `capeTopL`, `capeTopR`, `capeHemL` and `capeHemR`: the corners at the shoulders and at the hem. All four
  are marked or none, each in at least one view, like every other joint. `L` is the character's own left.
- **The cut.** One part, `cape`, from the middle of the top corners to the middle of the hem. Where the body is in
  front of the cape, the line between its points runs over body pixels, so the cape starts only from pixels in its own
  colours. These are read from the back view, or from the hem where there is none.
- **Behind and in front.** Seen from the front the cape is under every part, from the back over the torso and legs and
  under the head and arms, from the side behind the torso. The cape is filled in where the body covers it. A part the
  cape hides whole takes the front view's pixels, or a swinging cape would show a hole.
- **Cloth.** The import writes the cape into `motion.json`, sized from the four points, bound to its hem joints, with
  the top corners behind the shoulders.
- **Drawing.** An `asDrawn` sprite on a bound joint follows the cloth row by row: each row moves by as much as the
  cloth has moved there from its rest. Rows are never turned, so the pixels stay those of the art.
- **Built three-quarter views.** The cape is the flat view's, narrowed and moved to the turned corners.

## Gates (fixed before building)

| Gate | Threshold |
|---|---|
| The cut | on the example knight, whose parts are known, in the front, side and back views: at least 90% of the cape's pixels go to the cape, and at most 5% of the body's do. Control: the cut without the cape's own colours fails |
| Round trip | at most 2% in every drawn view, as for every import |
| It swings | in the walk and the run, in the side view, the hem moves at least 2 px against the pelvis over a cycle. Control: the same package without `bind` moves less than 1 px |
| Nothing behind is missing | over idle, walk, run and jump in eight directions, no frame has a hole inside the figure that the standing frame lacks, over 4 px |
| Checks | a caped LPC character, imported from its front, side and back, passes `check` and `export`, cloth gates included |
| Judged | caped walks and runs with the cape as cloth against the same art imported without cape points, blind, both orders, three judges, with controls: the cloth is picked in at least two thirds of all answers, can't-tell included |
| Existing outputs | byte-identical for every character without the four points |

## Batches

- **A. Cut and cloth:** the points, the cut, the filled-in parts, the package. The first two gates.
- **B. Drawing:** rows that follow the cloth, built three-quarter views, the swing and hole gates. Review.
- **C. Judged:** the caped LPC character, the panel, the guide. Review.

Held items are planned after this: they need no cloth, but the same points and the same cut from a part's own colours.

## Results

Batches A and B are built, and the panel of batch C is run. The LPC character is the knight with the LPC project's cape,
once in red and once in its pale original, which shares its colours with the armour.

| Gate | Result |
|---|---|
| The cut | side met (97% of the cape, 0.8% of the body), back met (96%, 2.7%), front **missed** (84%, 1.0%): 6 of the 37 cape pixels there are outline that touches no cloth. Control: seeded from every colour, the cut fails its test |
| Round trip | met: 0.0% in every drawn view |
| It swings | met on the example knight: 4.5 px across in the walk, 8.5 px in the run; without `bind` 0.8 px and 0.7 px. The LPC knight **misses** the walk with 1.9 px and meets the run with 5.7 px |
| Nothing behind is missing | **missed** as written: up to 41 px in the side walk, where cape, back and leg enclose open space. The same art without a cape has up to 13 px. The body behind the cape is whole in the back view |
| Checks | met: the red LPC knight passes `check` and `export`; the pale one passes `check` |
| Judged | **missed**: the cloth in 60 of 108 answers (56%), the cut without a cape in 6, 42 cannot tell; controls held. On the red LPC knight alone 24 of 36 |
| Existing outputs | met on two imported characters, byte-identical |

- The hole gate counted open space as holes. It was measured with an air drag of 0.015, which held the cape further out.
- The example knight's own cape has the 0.015 drag and swings 0.9 px in the walk. It is unchanged.
- The importer copies a near forearm to the far one with what it holds, so a sword shows twice from the side. Held
  items take this up.
