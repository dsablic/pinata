import { armsOf } from '../formats/rig.ts'
import type { Arm } from '../formats/limbs.ts'
import { axisAngle, between, interpolate, multiply } from '../math/matrix.ts'
import type { Matrix } from '../math/matrix.ts'
import { smoothstep } from '../math/ease.ts'
import { normalize, sub } from '../math/vec.ts'
import type { Vec3 } from '../math/vec.ts'
import { tipOf } from '../motion/held.ts'
import type { AttackKind } from './clip.ts'
import type { PerformanceTake } from './database.ts'
import { spanKey } from './span.ts'
import type { BodyFrame, RetargetOptions } from './retarget.ts'

type Reach = { upper: Vec3, fore: Vec3 }
type Key = { at: number, lean: number, arms: 'base' | 'draw' | 'strike' }
type Gesture = { draw: Reach, strike: Reach }
type Plan = { lead: Gesture, other?: Gesture, point?: Vec3 }

const DEGREES = Math.PI / 180
const KEYS: Key[] = [
  { at: 0, lean: 0, arms: 'base' },
  { at: 0.5, lean: -8, arms: 'draw' },
  { at: 0.6, lean: -8, arms: 'draw' },
  { at: 0.725, lean: 10, arms: 'strike' },
  { at: 1, lean: 10, arms: 'strike' },
  { at: 1.45, lean: 0, arms: 'base' }
]
const STRIKE: Reach = { upper: [-0.12, 0.15, 1], fore: [-0.12, 0.2, 1] }
const PLANS: Partial<Record<AttackKind, Plan>> = {
  cast: {
    lead: { draw: { upper: [0.6, 0.35, -0.5], fore: [-0.15, 1, 0.1] }, strike: STRIKE },
    other: {
      draw: { upper: [0.5, -0.7, 0.4], fore: [0.3, -0.1, 1] },
      strike: { upper: [0.6, -0.7, -0.4], fore: [0.6, -0.75, 0.1] }
    }
  },
  thrust: { lead: { draw: { upper: [0.2, -0.6, -0.75], fore: [0, 0.1, 1] }, strike: STRIKE }, point: [0, 0.05, 1] }
}

function weaponArm (arms: Arm[]): Arm {
  return arms.find(arm => (arm.carried?.length ?? 0) > 0) ?? arms.find(arm => arm.side === 'right') ?? arms[0]
}

function sided (v: Vec3, arm: Arm): Vec3 {
  return normalize([arm.side === 'right' ? -v[0] : v[0], v[1], v[2]])
}

function armTurns (arm: Arm, reach: Reach, options: RetargetOptions): Record<string, Matrix> {
  const { rest, map } = options
  const turns: Record<string, Matrix> = {}
  arm.joints.slice(0, -1).forEach((joint, i) => {
    if (map.aim[joint] === undefined) return
    const next = arm.joints[i + 1]
    turns[joint] = between(normalize(sub(rest[next], rest[joint])), sided(i === 0 ? reach.upper : reach.fore, arm))
  })
  return turns
}

function pointed (arm: Arm, point: Vec3 | undefined, { rest, mannequin }: RetargetOptions): Record<string, Matrix> {
  const [wrist, hand] = arm.joints.slice(-2)
  const tip = tipOf({ joints: rest, parts: mannequin.parts }, hand, arm.carried ?? [])
  if (point === undefined || tip === undefined) return {}
  return { [wrist]: between(normalize(sub(rest[tip], rest[hand])), normalize(point)) }
}

function posed (base: BodyFrame, key: Key, turns: Record<string, Matrix>): Record<string, Matrix> {
  const rotations = { ...base.rotations }
  if (key.arms !== 'base') Object.assign(rotations, turns)
  return rotations
}

function leaned (rotations: Record<string, Matrix>, joints: string[], degrees: number): Record<string, Matrix> {
  const tilt = axisAngle([1, 0, 0], degrees * DEGREES)
  const out = { ...rotations }
  for (const joint of joints) if (out[joint] !== undefined) out[joint] = multiply(tilt, out[joint])
  return out
}

function frameAt (seconds: number, base: BodyFrame, keys: Array<Key & { turns: Record<string, Matrix> }>,
  torso: string[]): BodyFrame {
  const after = keys.findIndex(key => key.at > seconds)
  const next = after < 0 ? keys.length - 1 : Math.max(1, after)
  const [a, b] = [keys[next - 1], keys[next]]
  const u = smoothstep((seconds - a.at) / (b.at - a.at))
  const from = leaned(posed(base, a, a.turns), torso, a.lean)
  const to = leaned(posed(base, b, b.turns), torso, b.lean)
  const rotations = Object.fromEntries(Object.keys(base.rotations).map(joint => {
    return [joint, interpolate(from[joint], to[joint], u)]
  }))
  return { ...base, rotations }
}

export function composedAttack (
  takes: PerformanceTake[], options: RetargetOptions, attack: AttackKind
): PerformanceTake | undefined {
  const plan = PLANS[attack]
  const idle = takes.find(take => take.kind === 'idle')
  if (plan === undefined || idle === undefined) return undefined
  const all = armsOf(options.rig)
  if (all.length === 0) return undefined
  const lead = weaponArm(all)
  const turnsOf = (pose: 'draw' | 'strike'): Record<string, Matrix> => {
    return Object.assign({}, ...all.map(arm => {
      const gesture = arm === lead ? plan.lead : plan.other
      return gesture === undefined ? {} : armTurns(arm, gesture[pose], options)
    }), pointed(lead, plan.point, options))
  }
  const keys = KEYS.map(key => ({ ...key, turns: turnsOf(key.arms === 'draw' ? 'draw' : 'strike') }))
  const chest = Object.entries(options.map.turn).find(([joint]) => options.map.span?.[joint] !== undefined)?.[0]
  const torso = chest === undefined ? [] : [chest, spanKey(chest)]
  const count = Math.round(KEYS[KEYS.length - 1].at * idle.fps) + 1
  const loop = idle.frames.length - 1
  const frames = Array.from({ length: count }, (_, k) => frameAt(k / idle.fps, idle.frames[k % loop], keys, torso))
  const [from, to, settled] = [2, 3, 4].map(k => Math.round(KEYS[k].at * idle.fps))
  return { name: `attack-${attack}`, kind: 'attack', fps: idle.fps, frames, attack, strike: { from, to, settled } }
}
