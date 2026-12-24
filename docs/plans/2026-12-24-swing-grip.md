# The Grip in a Swing

The swing is a captured wood-chopping take, and its hands swing. What the hand holds keeps the angle to the fist it is
carried at. The dwarf carries its axe upright, back along the forearm: with the arm overhead the axe head hangs down,
and when the arm comes through, it points behind the dwarf. The owner saw no swing in it.

## Design

- In a `swing` attack the item leaves its carried angle and points out of the fist along the forearm, tilted back
  against the swing. It eases in before the arm is up and back out before the take ends.
- The rule is for whatever the swinging arm carries, imported or not: the right arm, or the left if only it carries
  something, with the take mirrored. The item's direction is from the hand to the carried joint farthest from it.
- Casts, thrusts, punches and all other takes keep the carried angle.

## Gates (fixed before building)

Measured in the character's own frame, on the example knight and dwarf and the imported knight and dwarf. The strike
runs from the frame in which the hand is highest to the frame, within half a second after it, in which it is farthest
forward.

| Gate | Threshold |
|---|---|
| Raised | in the frame in which the hand is highest, the tip is above the hand. Control: the example dwarf without the rule fails |
| Struck | at the end of the strike the tip is ahead of the hand by at least half the item's length. Control as above |
| Swept | during the strike the item turns by at least 60 degrees in the side plane |
| Smooth | the item turns by at most 60 degrees from one frame to the next at 24 frames a second |
| Carried | in the first and last frame of the take the item is where it is without the rule, within 1 degree |
| Other takes | every other take is identical |
| Checks | `check` gives the same verdict as before on the examples and the imported characters |
| Judged | attacks with the rule against without, blind, both orders, three judges, with controls: the new one is picked as the better weapon swing in at least two thirds of all answers, can't-tell included |

## Batches

- **A.** The rule, the measured gates, the panel. Review.

## Results

A style that damps the arm holding an item (the example knight's) leaves its swing undamped. Without this the knight's
sword swept 13 degrees.

| Gate | Result |
|---|---|
| Raised | met: the tip is 0.35 to 0.55 of the item's length above the hand. Without the rule the example dwarf's is 0.89 below it |
| Struck | met: 0.61 to 0.68 of the length ahead. Without the rule the dwarfs' axes point 0.63 and 0.77 behind |
| Swept | met: 91 to 119 degrees |
| Smooth | met: at most 43 degrees a frame |
| Carried | met: identical in the first and last frame |
| Other takes | met: idle, walk, run, turn, jump and crouch are identical, and so is every take of the wizard and the rogue |
| Checks | met: the same verdicts |
| Judged | **missed**: the new swing in 44 of 72 answers (61%), the old in 4, 24 cannot tell; controls held. One of the three judges answered can't tell to every question; the other two picked the new swing in 44 of 48 |

- The imported knight seen from the back right is the one pair in which the old attack was preferred.
- A weapon in the left hand meets the measured gates, and one carried at any angle in the side plane meets Smooth.
