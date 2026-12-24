# Imported Feet Stand on the Ground

`check` fails five of eight imported characters on `idleFootMisses`. An imported foot hangs from its ankle. The
captured idle stands with one heel raised and the toes down, so the ankle rises by a pixel, the foot rises with it as
one piece, and its toes float. Drawn skins have had their soles put on the ground from the start; imported ones have
not.

## Design

- An imported foot is placed by its sole: the lowest row of the foot as turned moves up and down with the lowest point
  of the rig's foot, from where the artist put it at rest.
- The ankle moves with it and the shin is aimed at it, so the leg stays joined.
- Rows are held with the same slack as other joints, so a foot between two rows does not flicker.
- The ankle moves by at most 2 px: a short foot at push-off cannot reach the toe's ground, and the shin would stretch.
- The resting frame is the art, as before.
- The fitted rig's parts may be thin (`allowThin`): they are never drawn.

## Gates (fixed before building)

| Gate | Threshold |
|---|---|
| Idle | `idleFootMisses` is 0 on the four characters whose feet float (duchess, hero, the image-model man and ogre) and stays 0 where it is 0 |
| Walk and run | over all characters and directions, the share of planted foot-frames more than 1 px off their ground point falls, and rises on no character |
| Slide | the drawn sole's sideways slide in walks and runs (`feet`) is not worse on any character than before by more than one flicker in a hundred pairs |
| Round trip | no character's resting frame changes |
| Existing outputs | byte-identical for skins that are not imported |

The 31 px sprite's miss is another one: its feet are 1 px high and the shins cover them.

## Results

| Gate | Result |
|---|---|
| Idle | met: 0 on all four, and 0 where it was 0 |
| Walk and run | met: walks fall from 7 to 41% of planted foot-frames to 0 to 8%, runs from 8 to 24% to 0 to 1.4%; the small sprite had none |
| Slide | not a test as written: the flicker count it names reads the planted flags, not the drawing, and is the same before and after. The drawn sole's mean sideways slide per frame is within 0.01 px on seven characters and 0.04 px more on the ogre's walk (0.62 against 0.58 px) |
| Round trip | met for the drawn views, 0.0% each. Built three-quarter views change at rest on five of eight characters: a foot whose toe is nearer to the viewer than its ankle stands 1 px lower |
| Existing outputs | met |

- Feet that jump more than a pixel up or down between two planted frames fall from up to 7.3% of a walk's frames to at
  most 1.2%.
- `check` passes on six of eight imported characters, two before. On the LPC clothed character that is due to
  `allowThin` alone, on the image-model man to both changes. Left: the hero has only a front drawing, so its
  three-quarter views are unpainted copies; the 31 px sprite has feet 1 px high and legs of 6 px, whose knees fold at
  799 degrees a second.
- Not tried: stairs and slopes.
