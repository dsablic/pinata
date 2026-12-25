import type { Arm } from '../formats/limbs.ts'
import { armsOf, legsOf } from '../formats/rig.ts'
import { smoothstep } from '../math/ease.ts'
import { axisAngle, interpolate, multiply } from '../math/matrix.ts'
import type { Matrix } from '../math/matrix.ts'
import { armTurns, chestJoints, DEGREES } from './attack.ts'
import type { Reach } from './attack.ts'
import { REACTIONS } from './clip.ts'
import type { Reaction } from './clip.ts'
import type { PerformanceTake } from './database.ts'
import type { BodyFrame, RetargetOptions } from './retarget.ts'

type Posture = {
  chest: number, twist: number, head: number, arms: number, back: number, sink: number, left: number, right: number
}
type Key = Partial<Posture> & { at: number, steps?: boolean }
type Plan = { keys: Key[], reach: Reach, carrying?: Reach, holdsFeet: boolean }
type Turn = (joint: string, rotation: Matrix, posture: Posture) => Matrix

const REST: Posture = { chest: 0, twist: 0, head: 0, arms: 0, back: 0, sink: 0, left: 0, right: 0 }
const PLANS: Record<Reaction, Plan> = {
  flinch: {
    keys: [
      { at: 0 },
      { at: 0.085, chest: -16, twist: -14, head: -16, arms: 0.8, back: 0.05, sink: 0.02 },
      { at: 0.17, chest: -20, twist: -18, head: -18, arms: 1, back: 0.07, sink: 0.04 },
      { at: 0.27, chest: -16, twist: -14, head: -12, arms: 0.95, back: 0.06, sink: 0.04 },
      { at: 0.5 }
    ],
    reach: { upper: [0.35, -0.8, 0.5], fore: [-0.3, 1, 0.25] },
    holdsFeet: true
  },
  stagger: {
    keys: [
      { at: 0 },
      { at: 0.085, chest: -22, head: 6, arms: 0.6, back: 0.06, sink: 0.01, right: 10, steps: true },
      { at: 0.25, chest: -30, head: -26, arms: 1, back: 0.2, sink: 0.04, left: -14, right: 26, steps: true },
      { at: 0.42, chest: -14, head: -10, arms: 0.9, back: 0.24, sink: 0.07, left: -18, right: 22 },
      { at: 0.65, chest: 16, head: 12, arms: 0.35, back: 0.17, sink: 0.06, left: -10, right: 22 },
      { at: 0.8, chest: 8, head: 4, arms: 0.1, back: 0.09, sink: 0.03, left: -4, right: 14, steps: true },
      { at: 1, back: 0.01, steps: true },
      { at: 1.1 }
    ],
    reach: { upper: [1, 0.25, -0.1], fore: [0.8, 0.75, 0.3] },
    holdsFeet: false
  },
  fold: {
    keys: [
      { at: 0 },
      { at: 0.085, chest: 30, head: 10, arms: 0.7, back: 0.07, sink: 0.02 },
      { at: 0.21, chest: 62, head: 60, arms: 1, back: 0.13, sink: 0.1 },
      { at: 0.7, chest: 56, head: 62, arms: 1, back: 0.12, sink: 0.11 },
      { at: 1, chest: 22, head: 26, arms: 0.7, back: 0.05, sink: 0.04 },
      { at: 1.3 }
    ],
    reach: { upper: [0.25, -1, 0.05], fore: [-0.9, 0.1, -0.35] },
    carrying: { upper: [0.3, -1, 0.35], fore: [0.15, -0.8, 0.7] },
    holdsFeet: true
  }
}

function pitched (degrees: number): Matrix {
  return axisAngle([1, 0, 0], degrees * DEGREES)
}

function turnOf ({ reach, carrying }: Plan, options: RetargetOptions): Turn {
  const reachOf = (arm: Arm): Reach => (arm.carried?.length ?? 0) > 0 ? carrying ?? reach : reach
  const arms = armsOf(options.rig)
  const aimed: Record<string, Matrix> = Object.assign({}, ...arms.map(arm => armTurns(arm, reachOf(arm), options)))
  const inArm = new Set(arms.flatMap(arm => arm.joints))
  const legs = new Map(legsOf(options.rig).flatMap(({ joints, ankle, side }) => {
    return joints.map((joint, i) => [joint, i < joints.indexOf(ankle) ? side : undefined] as const)
  }))
  const chest = chestJoints(options)
  return (joint, rotation, posture) => {
    if (joint === options.rig.pelvis) return rotation
    if (legs.has(joint)) {
      const side = legs.get(joint)
      return side === undefined ? rotation : multiply(pitched(posture[side]), rotation)
    }
    const twist = axisAngle([0, 1, 0], posture.twist * DEGREES)
    if (inArm.has(joint)) {
      return aimed[joint] === undefined
        ? rotation
        : multiply(twist, interpolate(rotation, aimed[joint], posture.arms))
    }
    return multiply(multiply(pitched(chest.includes(joint) ? posture.chest : posture.head), twist), rotation)
  }
}

function postureAt (seconds: number, keys: Key[]): { posture: Posture, steps: boolean } {
  const after = keys.findIndex(key => key.at > seconds)
  const next = after < 0 ? keys.length - 1 : after
  const [a, b] = [keys[next - 1], keys[next]]
  const share = (seconds - a.at) / (b.at - a.at)
  const u = next === 1 ? 1 - (1 - share) ** 2 : smoothstep(share)
  const posture = Object.fromEntries(Object.keys(REST).map(name => {
    const [from, to] = [a, b].map(key => key[name as keyof Posture] ?? 0)
    return [name, from + (to - from) * u]
  })) as Posture
  return { posture, steps: b.steps === true }
}

function reactionOf (kind: Reaction, idle: PerformanceTake, options: RetargetOptions): PerformanceTake {
  const plan = PLANS[kind]
  const { keys, holdsFeet } = plan
  const turn = turnOf(plan, options)
  const { height } = options.mannequin
  const stepping = legsOf(options.rig).findIndex(leg => leg.side === 'right')
  const count = Math.round(keys[keys.length - 1].at * idle.fps) + 1
  const frames = Array.from({ length: count }, (_, k): BodyFrame => {
    const base = idle.frames[k % (idle.frames.length - 1)]
    const { posture, steps } = postureAt(k / idle.fps, keys)
    const [x, y, z] = base.root.position
    return {
      ...base,
      rotations: Object.fromEntries(Object.entries(base.rotations).map(([joint, rotation]) => {
        return [joint, turn(joint, rotation, posture)]
      })),
      contact: base.contact.map((_, leg) => !(steps && leg === stepping)),
      root: { ...base.root, position: [x, y - posture.sink * height, z - posture.back * height] }
    }
  })
  return { name: kind, kind, fps: idle.fps, frames, holdsFeet }
}

export function reactionsOf (takes: PerformanceTake[], options: RetargetOptions): PerformanceTake[] {
  const idle = takes.find(take => take.kind === 'idle')
  return idle === undefined ? [] : REACTIONS.map(kind => reactionOf(kind, idle, options))
}
