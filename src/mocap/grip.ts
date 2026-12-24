import { armsOf } from '../formats/rig.ts'
import type { Arm } from '../formats/limbs.ts'
import type { Rig } from '../formats/rig.ts'
import { apply, axisAngle, between, IDENTITY, multiply, toQuaternion, transpose } from '../math/matrix.ts'
import type { Matrix } from '../math/matrix.ts'
import { length, normalize, sub } from '../math/vec.ts'
import type { Vec3 } from '../math/vec.ts'
import type { PerformanceTake } from './database.ts'
import type { RetargetOptions } from './retarget.ts'
import { meanRotation } from './style.ts'

const EASE_SECONDS = 0.4
const TILT = axisAngle([1, 0, 0], -30 * Math.PI / 180)
const SPREAD = 1
const LEAST_REACH = 1e-3

type Quaternion = [number, number, number, number]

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

type Swinging = { elbow: string, wrist: string, grip: Matrix }

export function swingingArm (rig: Rig): Arm | undefined {
  const holding = armsOf(rig).filter(({ carried = [] }) => carried.length > 0)
  return holding.find(({ side }) => side === 'right') ?? holding[0]
}

function swingingOf ({ frames: [first] }: PerformanceTake, { rig, rest }: RetargetOptions): Swinging | undefined {
  const arm = swingingArm(rig)
  if (arm === undefined) return undefined
  const [elbow, wrist] = arm.joints.filter(joint => first.rotations[joint] !== undefined).slice(-2)
  if (wrist === undefined) return undefined
  const hand = arm.joints[arm.joints.indexOf(wrist) + 1] ?? wrist
  const reaches = (arm.carried ?? []).map(joint => sub(rest[joint], rest[hand]))
  const item = reaches.reduce((far, one) => length(one) > length(far) ? one : far)
  if (length(item) < LEAST_REACH) return undefined
  return { elbow, wrist, grip: alongForearm(normalize(item), normalize(sub(rest[hand], rest[elbow]))) }
}

function steadily (turns: Matrix[]): Quaternion[] {
  return turns.reduce<Quaternion[]>((done, turn) => {
    const [before, now] = [done.at(-1), toQuaternion(turn)]
    const isTurnedOver = before !== undefined && now.reduce((sum, v, k) => sum + v * before[k], 0) < 0
    return [...done, isTurnedOver ? now.map(v => -v) as Quaternion : now]
  }, [])
}

function partOf ([w, x, y, z]: Quaternion, share: number): Matrix {
  const sin = Math.hypot(x, y, z)
  return sin < 1e-9 ? IDENTITY : axisAngle([x / sin, y / sin, z / sin], 2 * Math.atan2(sin, w) * share)
}

export function swungGrip (take: PerformanceTake, options: RetargetOptions): PerformanceTake {
  const swinging = swingingOf(take, options)
  if (swinging === undefined) return take
  const { elbow, wrist, grip } = swinging
  const last = take.frames.length - 1
  const ease = Math.min(EASE_SECONDS * take.fps, last / 2)
  const held = take.frames.map(({ rotations }) => multiply(TILT, multiply(rotations[elbow], grip)))
  const toHeld = held.map((_, i) => {
    const near = meanRotation(held.slice(Math.max(0, i - SPREAD), i + SPREAD + 1))
    return multiply(near, transpose(take.frames[i].rotations[wrist]))
  })
  const middle = Math.ceil(last / 2)
  const turns = [...steadily(toHeld.slice(0, middle)), ...steadily(toHeld.slice(middle).reverse()).reverse()]
  const frames = take.frames.map((frame, i) => {
    const turn = partOf(turns[i], smooth(Math.min(i, last - i) / ease))
    return { ...frame, rotations: { ...frame.rotations, [wrist]: multiply(turn, frame.rotations[wrist]) } }
  })
  return { ...take, frames }
}

export function withFreeArm (options: RetargetOptions): RetargetOptions {
  const { style, rig } = options
  const swinging = swingingArm(rig)
  if (style?.amplitude === undefined || swinging === undefined) return options
  const amplitude = Object.fromEntries(Object.entries(style.amplitude).map(([joint, scale]) => {
    return [joint, swinging.joints.includes(joint) ? Math.max(1, scale) : scale]
  }))
  return { ...options, style: { ...style, amplitude } }
}
