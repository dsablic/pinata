import type { Mannequin } from '../formats/mannequin.ts'
import type { Rig } from '../formats/rig.ts'
import { heldItems } from '../motion/held.ts'
import type { Held } from '../motion/held.ts'
import { footNames } from './feet.ts'

export type Roles = { feet: string[], held: Held[] }

export function rolesOf (mannequin: Mannequin, rig: Rig): Roles {
  return { feet: footNames(mannequin, rig), held: heldItems(mannequin, rig) }
}
