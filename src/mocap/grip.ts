import { armsOf } from '../formats/rig.ts'
import type { Arm } from '../formats/limbs.ts'
import type { Rig } from '../formats/rig.ts'
import { apply, axisAngle, between, IDENTITY, multiply, toQuaternion, transpose } from '../math/matrix.ts'
import type { Matrix } from '../math/matrix.ts'
import { smoothstep } from '../math/ease.ts'
import { cross, dot, length, normalize, sub } from '../math/vec.ts'
import type { Vec3 } from '../math/vec.ts'
import { edgeOf, hasEdge, tipOf } from '../motion/held.ts'
import type { PerformanceTake } from './database.ts'
import { assemble, hierarchyOf } from './retarget.ts'
import type { BodyFrame, RetargetOptions } from './retarget.ts'
import { meanRotation } from './style.ts'

const EASE_SECONDS = 0.4
const LAG = -30
const LANDED = -10
const LEAST_LANDED = -70
const LANDED_STEP = 5
const SNAP_LEAD = 2
const SPREAD = 1
const ACROSS: Vec3 = [1, 0, 0]
const LEAST_ACROSS = 0.2

type Quaternion = [number, number, number, number]

function pitchOf ([, y, z]: Vec3): number {
  return Math.atan2(y, z)
}

function alongForearm (item: Vec3, forearm: Vec3): Matrix {
  const pitched = axisAngle([1, 0, 0], pitchOf(item) - pitchOf(forearm))
  return multiply(between(normalize(apply(pitched, item)), forearm), pitched)
}

function tilt (degrees: number): Matrix {
  return axisAngle(ACROSS, degrees * Math.PI / 180)
}

function tiltAt ({ strike }: PerformanceTake, i: number, landing: number): Matrix {
  const from = (strike?.from ?? 0) - SNAP_LEAD
  const landed = strike === undefined ? 0 : smoothstep((i - from) / (strike.to - from))
  return tilt(LAG + (landing - LAG) * landed)
}

function landingOf ({ frames, strike }: PerformanceTake, swinging: Swinging, options: RetargetOptions): number {
  if (strike === undefined) return LAG
  const hierarchy = hierarchyOf(options.rig, options.map)
  const { wrist, carried } = swinging
  const isClear = (degrees: number): boolean => frames.slice(strike.to, strike.settled + 1).every(frame => {
    const held = aimed(frame, tilt(degrees), swinging)
    const { pose } = assemble({ ...frame, rotations: { ...frame.rotations, [wrist]: held } }, options, hierarchy)
    return carried.every(joint => pose[joint][1] >= 0)
  })
  let landing = LANDED
  while (landing > LEAST_LANDED && !isClear(landing)) landing -= LANDED_STEP
  return landing
}

function aimed ({ rotations }: BodyFrame, tilted: Matrix, { elbow, grip, item, edge }: Swinging): Matrix {
  const held = multiply(tilted, multiply(rotations[elbow], grip))
  return edge === undefined ? held : edgeAhead(held, item, edge)
}

type Swinging = {
  elbow: string, wrist: string, carried: string[], grip: Matrix, item: Vec3, edge: Vec3 | undefined
}

function edgeAhead (held: Matrix, item: Vec3, edge: Vec3): Matrix {
  const haft = apply(held, item)
  const ahead = cross(ACROSS, haft)
  if (length(ahead) < LEAST_ACROSS) return held
  const at = apply(held, edge)
  return multiply(axisAngle(haft, Math.atan2(dot(cross(at, ahead), haft), dot(at, ahead))), held)
}

export function swingingArm (rig: Rig): Arm | undefined {
  const holding = armsOf(rig).filter(({ carried = [] }) => carried.length > 0)
  return holding.find(({ side }) => side === 'right') ?? holding[0]
}

function swingingOf ({ frames: [first] }: PerformanceTake, options: RetargetOptions): Swinging | undefined {
  const { rig, rest, mannequin } = options
  const arm = swingingArm(rig)
  if (arm === undefined) return undefined
  const [elbow, wrist] = arm.joints.filter(joint => first.rotations[joint] !== undefined).slice(-2)
  if (wrist === undefined) return undefined
  const hand = arm.joints[arm.joints.indexOf(wrist) + 1] ?? wrist
  const carried = arm.carried ?? []
  const tip = tipOf({ joints: rest, parts: mannequin.parts }, hand, carried)
  if (tip === undefined) return undefined
  const item = normalize(sub(rest[tip], rest[hand]))
  const edge = hasEdge(rest, hand, tip, carried) ? normalize(edgeOf(rest, hand, tip, carried)) : undefined
  return { elbow, wrist, carried, grip: alongForearm(item, normalize(sub(rest[hand], rest[elbow]))), item, edge }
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
  const { wrist } = swinging
  const landing = landingOf(take, swinging, options)
  const last = take.frames.length - 1
  const ease = Math.min(EASE_SECONDS * take.fps, last / 2)
  const held = take.frames.map((frame, i) => aimed(frame, tiltAt(take, i, landing), swinging))
  const toHeld = held.map((_, i) => {
    const near = meanRotation(held.slice(Math.max(0, i - SPREAD), i + SPREAD + 1))
    return multiply(near, transpose(take.frames[i].rotations[wrist]))
  })
  const middle = Math.ceil(last / 2)
  const turns = [...steadily(toHeld.slice(0, middle)), ...steadily(toHeld.slice(middle).reverse()).reverse()]
  const frames = take.frames.map((frame, i) => {
    const turn = partOf(turns[i], smoothstep(Math.min(i, last - i) / ease))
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
