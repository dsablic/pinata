import { armsOf } from '../formats/limbs.ts'
import type { Limb } from '../formats/limbs.ts'
import type { Mannequin, Part } from '../formats/mannequin.ts'
import { add, cross, dot, length, normalize, scale, sub } from '../math/vec.ts'
import type { Vec3 } from '../math/vec.ts'

export type Held = { hand: string, tip: string, carried: string[], parts: string[], hasEdge: boolean }

const LEAST_EDGE = 0.1
const LEAST_REACH = 1e-3
const LEAST_SHAFT = 0.5

type Jointed = Pick<Mannequin, 'joints' | 'parts'>

export function tipOf ({ joints, parts }: Jointed, hand: string, carried: string[]): string | undefined {
  const reach = (joint: string): number => length(sub(joints[joint], joints[hand]))
  const farthest = (found: string[]): string => found.reduce((far, one) => reach(one) > reach(far) ? one : far)
  if (carried.length === 0) return undefined
  const most = reach(farthest(carried))
  if (most < LEAST_REACH) return undefined
  const isGripped = ({ a, b }: Part): boolean => {
    const along = sub(joints[b], joints[a])
    if (length(along) < LEAST_REACH) return false
    return length(cross(sub(joints[hand], joints[a]), normalize(along))) < LEAST_EDGE * most
  }
  const gripped = partsOf(parts, hand, carried).filter(isGripped).flatMap(({ a, b }) => [a, b])
  const shaft = farthest([hand, ...gripped])
  return reach(shaft) >= LEAST_SHAFT * most ? shaft : farthest(carried)
}

function partsOf (parts: Part[], hand: string, carried: string[]): Part[] {
  return parts.filter(({ a, b }) => a !== b && [a, b].every(joint => joint === hand || carried.includes(joint)))
}

export function edgeOf (joints: Record<string, Vec3>, hand: string, tip: string, carried: string[]): Vec3 {
  const haft = normalize(sub(joints[tip], joints[hand]))
  return carried.reduce<Vec3>((sum, joint) => {
    const reach = sub(joints[joint], joints[hand])
    return add(sum, sub(reach, scale(haft, dot(reach, haft))))
  }, [0, 0, 0])
}

export function hasEdge (joints: Record<string, Vec3>, hand: string, tip: string, carried: string[]): boolean {
  return length(edgeOf(joints, hand, tip, carried)) >= LEAST_EDGE * length(sub(joints[tip], joints[hand]))
}

export function heldItems ({ joints, parts }: Mannequin, rig: { limbs: readonly Limb[] }): Held[] {
  return armsOf(rig).flatMap(({ joints: arm, carried = [] }) => {
    const hand = arm[arm.length - 1]
    const tip = tipOf({ joints, parts }, hand, carried)
    if (tip === undefined) return []
    const own = partsOf(parts, hand, carried)
    return [{ hand, tip, carried, parts: own.map(({ name }) => name), hasEdge: hasEdge(joints, hand, tip, carried) }]
  })
}

export function edgeShown (joints: Record<string, Vec3>, { hand, tip, carried }: Held, toCamera: Vec3): number {
  const haft = normalize(sub(joints[tip], joints[hand]))
  const seen = sub(toCamera, scale(haft, dot(toCamera, haft)))
  if (length(seen) < LEAST_REACH) return 0
  return dot(normalize(cross(haft, edgeOf(joints, hand, tip, carried))), normalize(seen))
}
