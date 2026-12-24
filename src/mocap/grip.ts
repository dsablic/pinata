import { armsOf } from '../formats/rig.ts'
import type { Arm } from '../formats/limbs.ts'
import { apply, axisAngle, between, interpolate, multiply } from '../math/matrix.ts'
import type { Matrix } from '../math/matrix.ts'
import { length, normalize, sub } from '../math/vec.ts'
import type { Vec3 } from '../math/vec.ts'
import type { PerformanceTake } from './database.ts'
import type { RetargetOptions } from './retarget.ts'
import { meanRotation } from './style.ts'

const EASE_SECONDS = 0.4
const TILT = axisAngle([1, 0, 0], -30 * Math.PI / 180)
const SPREAD = 1

function smooth (u: number): number {
  const at = Math.min(1, Math.max(0, u))
  return at * at * (3 - 2 * at)
}

function pitchOf ([, y, z]: Vec3): number {
  return Math.atan2(y, z)
}

function alongForearm (item: Vec3, forearm: Vec3): Matrix {
  const pitched = axisAngle([1, 0, 0], pitchOf(item) - pitchOf(forearm))
  return multiply(between(normalize(apply(pitched, item)), forearm), pitched)
}

function gripOf ({ joints, carried = [] }: Arm, { rest }: RetargetOptions): Matrix | undefined {
  const [elbow, , hand] = joints.slice(-3)
  const reaches = carried.map(joint => sub(rest[joint], rest[hand]))
  if (reaches.length === 0) return undefined
  const item = reaches.reduce((far, one) => length(one) > length(far) ? one : far)
  return alongForearm(normalize(item), normalize(sub(rest[hand], rest[elbow])))
}

export function swungGrip (take: PerformanceTake, options: RetargetOptions): PerformanceTake {
  const last = take.frames.length - 1
  const ease = EASE_SECONDS * take.fps
  const grips = armsOf(options.rig).flatMap(arm => {
    const grip = gripOf(arm, options)
    const [elbow, wrist] = arm.joints.slice(-3)
    return grip === undefined ? [] : [{ elbow, wrist, grip }]
  })
  const swung = grips.map(({ elbow, wrist, grip }) => {
    const held = take.frames.map(({ rotations }) => multiply(TILT, multiply(rotations[elbow], grip)))
    const near = held.map((_, i) => held.slice(Math.max(0, i - SPREAD), i + SPREAD + 1))
    return { wrist, held: near.map(meanRotation) }
  })
  const frames = take.frames.map((frame, i) => {
    const share = smooth(Math.min(i, last - i) / ease)
    const turned = swung.map(({ wrist, held }) => [wrist, interpolate(frame.rotations[wrist], held[i], share)])
    return { ...frame, rotations: { ...frame.rotations, ...Object.fromEntries(turned) } }
  })
  return { ...take, frames }
}

export function withFreeArms (options: RetargetOptions): RetargetOptions {
  const { style, rig } = options
  if (style?.amplitude === undefined) return options
  const holding = new Set(armsOf(rig).flatMap(({ joints, carried = [] }) => carried.length === 0 ? [] : joints))
  const amplitude = Object.fromEntries(Object.entries(style.amplitude).map(([joint, scale]) => {
    return [joint, holding.has(joint) ? Math.max(1, scale) : scale]
  }))
  return { ...options, style: { ...style, amplitude } }
}
