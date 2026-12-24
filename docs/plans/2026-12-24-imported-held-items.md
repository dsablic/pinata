# Held Items on Imported Characters

A sword or an axe in imported art is cut into whatever it touches. In the side view of the example knight the blade
crosses the near leg: it is cut into the shin, copied to the far shin, and two blades swing with the legs. One point
on the picture should be enough.

## Design

- **Points.** `itemTipR` or `itemTipL`: the far end of what that hand holds. `itemEndR` or `itemEndL`, optional: the
  other end, where the item reaches past the hand, as a haft does. Each in at least one view. A marked tip also answers
  `carrying` for that hand.
- **One side only.** The item belongs to its hand. It is never fitted symmetrically, copied to the other arm, or
  swapped to the other hand in a copied view.
- **The cut.** One part, `itemR` or `itemL`, from the hand to the tip. It starts from the line between the end and the
  tip, outside the fist. Growing into a colour that makes up more of the body than of the item, counted over all drawn
  views, costs four times as much. Colour alone cannot decide: a blade is the steel of the armour.
- **Carried.** The tip and the end move rigidly with the arm (`carried` in `rig.json`), so the item keeps its length.
- **Behind and in front.** The item lies under the forearm and the fist that holds it, and with that arm behind or
  before the body.
- **Steady.** The arm that holds it moves at about a third of the capture, and its wrist is rolled 25° so the item
  hangs as drawn.
- **Built three-quarter views.** The item is the side view's where that shows it longer than the flat view does.
- **Without the points** nothing changes.

## Gates (fixed before building)

| Gate | Threshold |
|---|---|
| The cut | on the example knight's sword and the example dwarf's axe blade, whose parts are known, in the front, side and back views: at least 90% of the item's pixels go to the item, and at most 5% of the body's do. Control: the same art without the points has no item and fails |
| Round trip | at most 2% in every drawn view, as for every import |
| One item | in the side view of the imported knight, standing and over a walk, no pixel of the far arm has a colour that only the sword has. Control: the import without the points fails |
| Stays in the hand | over idle, walk, run and attack in eight directions, the item's drawn grip is within 1 px of the hand's joint, and its rest length changes by at most 1%. |
| Checks | the imported knight and dwarf pass `check` and `export` |
| Judged | walks and attacks with the item marked against the same art without, blind, both orders, three judges, with controls: the marked one is picked in at least two thirds of all answers, can't-tell included |
| Existing outputs | byte-identical for every character without the points |

## Batches

- **A. Cut and package:** the points, the one-sided fit, the cut, the carried joints. The first three gates.
- **B. Drawing:** built three-quarter views, copied views, the grip gate. Review.
- **C. Judged:** the panel, the guide. Review.
