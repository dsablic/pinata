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
  views, costs four times as much. Colour alone cannot decide: a blade is the steel of the armour. The body is also
  cut as if there were no item, and keeps what it reaches much more cheaply, so an item before it does not wall off
  what lies behind.
- **Carried.** The tip and the end move rigidly with the arm (`carried` in `rig.json`), so the item keeps its length.
- **Behind and in front.** The item lies under the forearm and the fist that holds it, and with that arm behind or
  before the body.
- **Steady.** The shoulder and elbow that hold it move at about a third of the capture in walks, runs and turns, and
  the wrist is held near its drawn turn in everything but attacks (`steady`).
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

## Results

All three batches are built. The characters are the example knight with its sword and the example dwarf with its axe,
imported from their front, side and back views.

| Gate | Result |
|---|---|
| The cut | front met: knight 90% of the item and 1.1% of the body, dwarf 95% and 2.8%. Back met on the knight (100%, 2.3%), **missed** on the dwarf (100%, 5.4%). Side **missed**: knight 88% and 2.0%, dwarf 82% and 12.7%, whose haft is two pixels wide there and lies over the beard and the coat |
| Round trip | met: at most 0.1% in every drawn view |
| One item | **not measurable** as written: the sword has no colour the armour lacks. The second blade was on the far shin, not the far arm. In its place a test holds that no shin reaches further than 7 px from its bone; without the points one reaches more than 10 px |
| Stays in the hand | met: the item is placed on the pixel of the hand's joint, and over idle, walk, run and attack in eight directions it is drawn within 1 px of the forearm that holds it, in every frame. Its length is constant |
| Checks | knight met. Dwarf **missed**: `check` and `export` fail on back feet that the art hides, and they fail the same without the points |
| Judged | met without margin: the marked item in 48 of 72 answers (67%), the unmarked in 9, 15 cannot tell; controls held. Knight 26 of 36 with 3 against, dwarf 22 of 36 with 6 against. Three panels on earlier cuts missed it, with 36, 37 and 40 |
| Existing outputs | met on nine imported characters, byte-identical |

- The dwarf's walk gains least (8 for, 3 against, 7 cannot tell): its axe was already cut into the arm that holds it.
- Open: a staff that crosses the body in the side view still takes part of it. With staffs one and two pixels wide, up
  to 4 px either side of the middle of the knight and the dwarf, the torso or the head loses more than 40 px in 13 of
  36 cases at 48 px (at most 118) and in 16 of 36 at 31 px (at most 84), against the same art unmarked. The round trip
  does not show it. Taking only colours found on the item's line halves this and costs the knight's sword its shaded
  edge (73% of it found, not 88%).
- The item stays within 25° of its drawn angle in idles, walks and runs. A fixed wrist turn, tried first, was right in
  the walk and 86° off in the run.
