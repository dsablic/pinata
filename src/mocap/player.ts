import { legsOf } from '../formats/rig.ts'
import type { Leg } from '../formats/rig.ts'
import { apply, axisAngle, between, IDENTITY, interpolate, multiply, transpose, yawMatrix } from '../math/matrix.ts'
import type { Matrix } from '../math/matrix.ts'
import { add, cross, length, normalize, scale, sub } from '../math/vec.ts'
import type { Vec3 } from '../math/vec.ts'
import { chainIk, MAX_FLEXION_DEGREES } from '../motion/ik.ts'
import { chainLength, footRadii } from '../motion/pose.ts'
import type { Pose } from '../motion/pose.ts'
import type { RootState } from '../motion/script.ts'
import { transformTo } from '../motion/skeleton.ts'
import type { Transforms } from '../motion/skeleton.ts'
import { turnBetween, turnToLocal, turnToWorld } from '../world/yaw.ts'
import type { JumpReach } from './jump.ts'
import { arcOver, heightAt, jumpHeightOf, legLengthOf, MOST_JUMP_SPEED } from './jump.ts'
import type { Arc } from './jump.ts'
import { ankleVelocity, featureOf, featureWeights, HORIZONS, lapOf, rootAt } from './database.ts'
import type { Intent, JumpTake, MotionDatabase, PerformanceTake } from './database.ts'
import type { PerformanceKind } from './clip.ts'
import { sampleFrame } from './cycle.ts'
import { idleLayerOf, livenOf } from './idle.ts'
import { assemble, raise } from './retarget.ts'
import type { BodyFrame } from './retarget.ts'

export type JumpTarget = { x: number, height: number }
type Flight = { arc: Arc, from: number, elapsed: number, drop: number }
type Taking = { take: JumpTake, t: number, phase: 'crouch' | 'flight' | 'landing' }
type Performing = { take: PerformanceTake, t: number, lap: number }
type Jump = { target: JumpTarget, crouched: number, flight?: Flight }
export type Command = { speed: number, heading: number }
export type BodyTuning = {
  speedGain: number
  maxAcceleration: number
  turnGain: number
  drag: number
}
export type PlayerOptions = {
  database: MotionDatabase
  fps: number
  ground: (x: number, z: number, from?: number) => number
  tuning?: Partial<BodyTuning>
  jump?: JumpReach
  idleLayer?: boolean
}
export type PlayerFrame = {
  root: RootState
  pose: Pose
  transforms: Transforms
  planted: boolean[]
  switched: boolean
  clamped: number
  clip: string
  frame: number
}
export type Player = {
  command: (command: Command) => void
  push: (impulse: Vec3) => void
  wind: Vec3
  step: () => PlayerFrame
  height: () => number
  falling: () => boolean
  jump: (target: JumpTarget) => boolean
  jumping: () => boolean
  cancelJump: () => void
  perform: (kind: PerformanceKind) => boolean
  performing: () => boolean
  cancelPerformance: () => void
}

const DEFAULT_TUNING: BodyTuning = { speedGain: 3, maxAcceleration: 3, turnGain: 4, drag: 0.03 }
const WIND_SHARE = 0.8
const STAND_GAIN = 3
const SEARCH_EVERY = 5
const SAME_FRAME = 3
const STAY_BONUS = 0.15
const BLEND_SECONDS = 0.2
const IDLE_IN_SECONDS = 0.7
const RATE_RANGE: [number, number] = [0.8, 1.25]
const SYNC = 0.12
const SLOWING_SPEED = 0.1
const TURNING_RADIANS = 0.2
const HOLD_HEIGHT = 0.025
const SET_DOWN_SHARE = 0.3
const SWING_CLEARANCE = 0.03
const CLEARANCE_SPEED = 0.4
const PIN_HEIGHT = 0.021
const RELEASE_SECONDS = 0.25
const STEP_SECONDS = 0.25
const RELEASE_SHARE = 0.15
const LONE_RELEASE_SHARE = 0.35
const STEP_HEIGHT_SHARE = 0.15
const LOOKAHEAD_SECONDS = 0.2
const SINK_SPEED = 1.2
const RISE_SPEED = 1.5
const BASE_SECONDS = 0.12
const LOWER_SECONDS = 0.06
const FOLD_DEGREES = 140
const TUCK_DEGREES = 148
const REACH_INSIDE = 0.97
const REACH_SHARE = 0.985
const TILT_HEIGHT = 0.12
const FALL_START_HEIGHT = 0.5
const BELOW_SUPPORT = 0.2
const GRAVITY = 9.81
const DIP_SPEED = 8
const DIP_LEG_SHARE = 0.24
const DIP_RISE_SECONDS = 0.07
const DIP_RISE_PER_SPEED = 0.008
const DIP_LASTS = 6
export const LANDING_RECOVERY_SECONDS = 1
const CROUCH_SECONDS = 0.18
const CROUCH_MOST_SECONDS = 0.5
const CROUCH_LEG_SHARE = 0.16
const CROUCH_RISEN_SHARE = 1 / 1.05
const UNCROUCH_SECONDS = 0.12
const TAKE_LANDING_WEIGHT = 2.6
const LAUNCH_EASE_SECONDS = 0.2
const SURFACE_TOLERANCE = 0.02
const INSIDE_TOLERANCE = 0.05
const REACH_DOWN_SHARE = 0.93
const REACH_DOWN_SECONDS = 0.15
const MAX_GRADE = Math.tan(60 * Math.PI / 180)
const FORWARD: Vec3 = [0, 0, 1]
const UP: Vec3 = [0, 1, 0]
const ENDS = ['heel', 'toe'] as const

type Placed = { ankle: Vec3, rotation: Matrix }
type Soles = { heel: Vec3, toe: Vec3 }
type Release = { offset: Vec3, turn: Matrix, start: number, step: boolean, from: number }
type Foot = {
  heel?: Vec3
  toe?: Vec3
  frozen?: Matrix
  reference: number
  clearance: number
  release?: Release
  animated?: Vec3
  target?: Placed
  prior?: Placed
  last?: Placed
}
type Blend = {
  rotations: Record<string, Matrix>
  turning: Record<string, Matrix>
  clearance: { left: number, right: number }
  rising: { left: number, right: number }
  start: number
}
type Bounds = { floor: number, ceiling: number, out: boolean }

function clamp (v: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, v))
}

function stepLift (u: number): number {
  const s = Math.sin(Math.PI * clamp(u, 0, 1))
  return u < 0.5 ? Math.sqrt(s) : s * s
}

function isHeld (foot: Foot): boolean {
  return foot.heel !== undefined || foot.toe !== undefined
}

function blendFrom (last: BodyFrame, from: BodyFrame, start: number): Blend {
  const turning: Record<string, Matrix> = {}
  for (const joint of Object.keys(last.rotations)) {
    turning[joint] = multiply(last.rotations[joint], transpose(from.rotations[joint]))
  }
  return {
    rotations: last.rotations,
    turning,
    clearance: last.clearance,
    rising: {
      left: last.clearance.left - from.clearance.left,
      right: last.clearance.right - from.clearance.right
    },
    start
  }
}

function blended (frame: BodyFrame, blend: Blend, n: number, span: number): BodyFrame {
  const carried = n - n * n / (2 * span)
  const u = n / span
  const w = u * u * (3 - 2 * u)
  const rotations: Record<string, Matrix> = {}
  for (const [joint, rotation] of Object.entries(frame.rotations)) {
    const old = multiply(interpolate(IDENTITY, blend.turning[joint], carried), blend.rotations[joint])
    rotations[joint] = interpolate(old, rotation, w)
  }
  const side = (key: 'left' | 'right'): number => {
    const old = blend.clearance[key] + blend.rising[key] * carried
    return old + (frame.clearance[key] - old) * w
  }
  return { ...frame, rotations, clearance: { left: side('left'), right: side('right') } }
}

function legFolded (leg: Leg, rest: Pose, reach: number, degrees: number): number {
  if (leg.chain.length !== 3) return reach / 4
  const a = length(sub(rest[leg.chain[1]], rest[leg.chain[0]]))
  const b = length(sub(rest[leg.chain[2]], rest[leg.chain[1]]))
  const inner = (180 - degrees) * Math.PI / 180
  return Math.sqrt(a * a + b * b - 2 * a * b * Math.cos(inner))
}

export function createPlayer (options: PlayerOptions, start: { position: Vec3, yaw: number, height?: number }): Player {
  const { database, fps, ground } = options
  const { entries, candidates, scales, hierarchy } = database
  const { rig, rest, mannequin } = database.options
  const tuning = { ...DEFAULT_TUNING, ...options.tuning }
  const rate = database.options.style?.rate ?? 1
  const { pace } = database
  const idle = database.performances.find(take => take.kind === 'idle')
  const layer = idle === undefined ? undefined : idleLayerOf(idle, rate)
  const liven = layer === undefined || options.idleLayer === false
    ? undefined
    : { layer, apply: livenOf(database.options, hierarchy, layer), from: 0, phase: 0, weight: 0 }
  const dt = 1 / fps
  const legs = legsOf(rig)
  const mostRise = options.jump?.height ?? jumpHeightOf(legLengthOf(rig, rest))
  const legIndices = legs.map((_, k) => k)
  const weights = featureWeights(legs.length)
  const reach = legs.map(leg => chainLength(leg.chain, rest))
  const radii = legs.map(leg => footRadii(leg, mannequin))
  const folded = legs.map((leg, k) => legFolded(leg, rest, reach[k], FOLD_DEGREES))
  const tucked = legs.map((leg, k) => legFolded(leg, rest, reach[k], TUCK_DEGREES))
  const toeOffset = legs.map(leg => sub(rest[leg.toe], rest[leg.ankle]))
  const wind: Vec3 = [0, 0, 0]

  const body = {
    position: [start.position[0], 0, start.position[2]] as Vec3,
    velocity: [0, 0, 0] as Vec3,
    yaw: start.yaw
  }
  const root = { position: [...body.position] as Vec3, yaw: start.yaw }
  let command: Command = { speed: 0, heading: start.yaw }
  const restEntry = Math.max(0, entries.findIndex(e => e.endsAtRest))
  let entry = restEntry
  let t = entries[restEntry].frames.length - 1
  let frameCount = 0
  let blend: Blend | undefined
  let lastFrame: BodyFrame | undefined
  let previousFrame: BodyFrame | undefined
  let switched = false
  const startGround = start.height ?? ground(body.position[0], body.position[2])
  let base = startGround
  let settle = 0
  let crouchDepth = 0
  let givenBack = 0
  let landing: { depth: number, rise: number, elapsed: number } | undefined
  let airborne = 0
  let fallSpeed: number | undefined
  let standingDrop = 0
  let jump: Jump | undefined
  let taking: Taking | undefined
  let performing: Performing | undefined
  const feet: Foot[] = legs.map(() => ({ reference: startGround, clearance: 0 }))

  const groundUnder = (p: Vec3): number => ground(p[0], p[2], p[1])
  const heldLevel = (): number | undefined => {
    const held = feet.filter(isHeld).map(foot => foot.reference)
    return held.length === 0 ? undefined : Math.max(...held)
  }
  const groundAcross = (p: Vec3): number => {
    return jump?.flight === undefined ? ground(p[0], p[2], heldLevel()) : ground(p[0], p[2], jump.target.height)
  }
  const heightAboveGround = (p: Vec3): number => p[1] - groundAcross(p)
  const groundRoot = (): Vec3 => [root.position[0], 0, root.position[2]]
  const toWorldPoint = (local: Vec3): Vec3 => add(groundRoot(), turnToWorld(local, root.yaw))
  const wantedVelocity = (): Vec3 => {
    return [Math.sin(command.heading) * command.speed, 0, Math.cos(command.heading) * command.speed]
  }

  const inFlight = (): boolean => jump?.flight !== undefined

  const stepBody = (): void => {
    if (inFlight()) {
      body.position = add(body.position, scale(body.velocity, dt))
      return
    }
    const want = taking === undefined && performing === undefined ? wantedVelocity() : [0, 0, 0] as Vec3
    const relative = sub(wind, body.velocity)
    let drag = scale([relative[0], 0, relative[2]], tuning.drag * length([relative[0], 0, relative[2]]))
    const most = command.speed > 0 ? WIND_SHARE * tuning.maxAcceleration : 0
    if (length(drag) > most) drag = most === 0 ? [0, 0, 0] : scale(drag, most / length(drag))
    const gain = command.speed > 0 ? tuning.speedGain : STAND_GAIN * tuning.speedGain
    let push = scale(sub(want, body.velocity), gain)
    if (length(push) > tuning.maxAcceleration) push = scale(push, tuning.maxAcceleration / length(push))
    body.velocity = add(body.velocity, scale(add(push, drag), dt))
    body.velocity[1] = 0
    body.position = add(body.position, scale(body.velocity, dt))
    const facing = command.speed > 0.05 && length(body.velocity) > 0.05
      ? Math.atan2(body.velocity[0], body.velocity[2])
      : command.heading
    body.yaw += turnBetween(body.yaw, facing) * (1 - Math.exp(-tuning.turnGain * dt))
  }

  const query = (): number[] => {
    const want = wantedVelocity()
    const facing = command.speed > 0.05 ? Math.atan2(want[0], want[2]) : command.heading
    const k = tuning.speedGain
    const path = [0, ...HORIZONS].map(h => {
      const tau = h / (fps * pace)
      const drift = scale(sub(body.velocity, want), (1 - Math.exp(-k * tau)) / k)
      const position = add(add(body.position, scale(want, tau)), drift)
      const yaw = facing + turnBetween(facing, body.yaw) * Math.exp(-tuning.turnGain * tau)
      return h === 0 ? { position: root.position, yaw: root.yaw } : { position, yaw }
    })
    const playing = entries[entry]
    const i = clamp(Math.round(t), 0, playing.frames.length - 1)
    const velocities = legs.map((_, leg) => ankleVelocity(playing, i, leg))
    return featureOf(path, scale(body.velocity, 1 / pace), playing.ankles[i], velocities)
  }

  const isPlaying = (candidate: { entry: number, frame: number }): boolean => {
    if (candidate.entry !== entry) return false
    const apart = Math.abs(candidate.frame - t)
    const lap = entries[entry].frames.length - 1
    return (entries[entry].travel === undefined ? apart : Math.min(apart, lap - apart)) < SAME_FRAME
  }

  const intents = (): Set<Intent> => {
    const wanted = new Set<Intent>()
    if (command.speed < length(body.velocity) - SLOWING_SPEED) wanted.add('brake')
    if (command.speed > length(body.velocity) + SLOWING_SPEED) wanted.add('start')
    if (Math.abs(turnBetween(body.yaw, command.heading)) > TURNING_RADIANS) wanted.add('turn')
    return wanted
  }

  const bestCandidate = (wanted: number[], forced: boolean, meant: Set<Intent>): number => {
    let best = -1
    let bestCost = Infinity
    candidates.forEach((candidate, c) => {
      if (candidate.intent !== undefined && !meant.has(candidate.intent) && candidate.entry !== entry) return
      let cost = 0
      for (let d = 0; d < wanted.length; d++) {
        const e = (wanted[d] - candidate.feature[d]) / scales[d]
        cost += weights[d] * e * e
        if (cost >= bestCost + STAY_BONUS) return
      }
      const playing = isPlaying(candidate)
      if (playing && forced) return
      if (playing) cost -= STAY_BONUS
      if (cost < bestCost) {
        bestCost = cost
        best = c
      }
    })
    return best
  }

  const search = (forced: boolean): void => {
    const wanted = query()
    const meant = bestCandidate(wanted, forced, intents())
    const best = meant < 0 ? bestCandidate(wanted, forced, new Set(['brake', 'start', 'turn'])) : meant
    if (best < 0) return
    const chosen = candidates[best]
    if (isPlaying(chosen)) return
    startBlend()
    entry = chosen.entry
    t = chosen.frame
    switched = true
  }

  const playing = (): BodyFrame => {
    const frame = performing !== undefined
      ? sampleFrame(performing.take.frames, performing.t)
      : taking === undefined ? sampleFrame(entries[entry].frames, t) : sampleFrame(taking.take.frames, taking.t)
    if (blend === undefined) return frame
    const span = BLEND_SECONDS * fps
    const n = frameCount - blend.start + 1
    if (n >= span) {
      blend = undefined
      return frame
    }
    return blended(frame, blend, n, span)
  }

  const startBlend = (): void => {
    if (lastFrame !== undefined) blend = blendFrom(lastFrame, previousFrame ?? lastFrame, frameCount)
  }

  const followBody = (): void => {
    root.position = add(root.position, scale(sub(body.position, root.position), SYNC))
    root.yaw += turnBetween(root.yaw, body.yaw) * SYNC
  }

  const placeAt = (time: number): BodyFrame['root'] => {
    const playing = entries[entry]
    const { frame, lap } = lapOf(playing, time)
    const sampled = sampleFrame(playing.frames, frame).root
    const start = rootAt(playing, lap * (playing.frames.length - 1))
    return { ...sampled, position: add(sampled.position, sub(start.position, playing.frames[0].root.position)) }
  }

  const advance = (): void => {
    const playing = entries[entry]
    const frames = playing.frames
    const clipSpeed = length(sampleFrame(frames, t).root.velocity)
    const bodySpeed = length(body.velocity)
    const stretch = clipSpeed > 0.3 && bodySpeed > 0.1 ? clamp(bodySpeed / (clipSpeed * pace), ...RATE_RANGE) : 1
    const step = rate * pace * stretch
    const from = placeAt(t)
    const next = playing.travel === undefined ? Math.min(frames.length - 1, t + step) : t + step
    const to = placeAt(next)
    const delta = turnToLocal(sub(to.position, from.position), from.yaw)
    root.position = add(root.position, turnToWorld(delta, root.yaw))
    root.yaw += turnBetween(from.yaw, to.yaw)
    followBody()
    t = lapOf(playing, next).frame
  }

  const soles = (ankle: Vec3, rotation: Matrix, k: number): Soles => {
    const toe = add(ankle, apply(rotation, toeOffset[k]))
    return {
      heel: [ankle[0], ankle[1] - radii[k].ankle, ankle[2]],
      toe: [toe[0], toe[1] - radii[k].toe, toe[2]]
    }
  }

  const liftAboveGround = (ends: Soles, clearance: number): number => {
    const needed = (p: Vec3): number => clearance + groundAcross(p) - p[1]
    return Math.max(0, needed(ends.heel), needed(ends.toe))
  }

  const tilted = (ankle: Vec3, rotation: Matrix, k: number, weight: number): Matrix => {
    if (weight <= 0) return rotation
    const { heel, toe } = soles(ankle, rotation, k)
    const run = Math.hypot(toe[0] - heel[0], toe[2] - heel[2])
    if (run < 1e-6) return rotation
    const rise = groundAcross(toe) - groundAcross(heel)
    if (Math.abs(rise) > MAX_GRADE * run) return rotation
    const along = normalize([toe[0] - heel[0], 0, toe[2] - heel[2]])
    const axis = cross(along, UP)
    return multiply(axisAngle(normalize(axis), -Math.atan2(rise, run) * weight), rotation)
  }

  const releaseFrom = (last: Placed, target: Placed, step: boolean): Release => ({
    offset: sub(last.ankle, target.ankle),
    turn: multiply(last.rotation, transpose(target.rotation)),
    start: frameCount,
    step,
    from: last.ankle[1]
  })

  const followGround = (foot: Foot, world: Vec3, rotation: Matrix, k: number): void => {
    const velocity = foot.animated === undefined ? [0, 0, 0] : scale(sub(world, foot.animated), fps)
    foot.animated = world
    const ahead = add(world, scale([velocity[0], 0, velocity[2]], LOOKAHEAD_SECONDS))
    const ends = soles(world, rotation, k)
    const aheadEnds = soles(ahead, rotation, k)
    const placed = foot.last === undefined ? [] : Object.values(soles(foot.last.ankle, foot.last.rotation, k))
    const highest = Math.max(
      ...[ends.heel, ends.toe, aheadEnds.heel, aheadEnds.toe].map(groundAcross), ...placed.map(groundUnder))
    if (isHeld(foot)) {
      const end = foot.heel ?? foot.toe as Vec3
      foot.reference = groundAcross(end)
    } else {
      const rising = Math.min(highest, foot.reference + RISE_SPEED * dt)
      const sinking = Math.max(highest, foot.reference - SINK_SPEED * dt)
      foot.reference = highest >= foot.reference ? rising : sinking
    }
  }

  const easeRelease = (foot: Foot, target: Placed, k: number): Placed & { stepping: boolean } => {
    if (foot.release === undefined) return { ...target, stepping: false }
    const { offset, turn, start, step, from } = foot.release
    const u = clamp((frameCount - start) * dt / (step ? STEP_SECONDS : RELEASE_SECONDS), 0, 1)
    if (u >= 1) foot.release = undefined
    const w = 1 - u * u * (3 - 2 * u)
    const bump = step ? STEP_HEIGHT_SHARE * reach[k] * stepLift(u) : 0
    let ankle = add(target.ankle, [offset[0] * w, offset[1] * w + bump, offset[2] * w])
    if (step) ankle = [ankle[0], Math.max(ankle[1], from * w + target.ankle[1] * (1 - w) + bump), ankle[2]]
    return { ankle, rotation: multiply(interpolate(IDENTITY, turn, w), target.rotation), stepping: step && u < 1 }
  }

  const holdEnds = (
    foot: Foot,
    target: Placed,
    released: Placed & { stepping: boolean },
    contact: boolean,
    lastSoles: Soles | undefined,
    k: number
  ): Placed => {
    let ankle = released.ankle
    const free = soles(ankle, released.rotation, k)
    const drift = (end: Vec3 | undefined, now: Vec3): number => {
      return end === undefined ? 0 : Math.hypot(end[0] - now[0], end[2] - now[2])
    }
    const otherDown = legIndices.some(j => j !== k && isHeld(feet[j]))
    const drifted = Math.max(drift(foot.heel, free.heel), drift(foot.toe, free.toe)) / reach[k]
    const pulled = drifted > (otherDown ? RELEASE_SHARE : LONE_RELEASE_SHARE)
    const touching = contact && !released.stepping && !pulled
    const heelDown = touching && heightAboveGround(free.heel) <= HOLD_HEIGHT
    const toeDown = touching && heightAboveGround(free.toe) <= HOLD_HEIGHT
    const wasHeld = isHeld(foot)
    const grounded = (before: Vec3 | undefined, now: Vec3): Vec3 => {
      return before !== undefined && heightAboveGround(before) <= HOLD_HEIGHT ? before : now
    }
    if (!heelDown) foot.heel = undefined
    else if (foot.heel === undefined) foot.heel = grounded(lastSoles?.heel, free.heel)
    if (!toeDown) foot.toe = undefined
    else if (foot.toe === undefined) foot.toe = grounded(lastSoles?.toe, free.toe)
    if (foot.heel === undefined || foot.toe === undefined) foot.frozen = undefined
    else foot.frozen ??= foot.last?.rotation ?? released.rotation
    let rotation = foot.frozen ?? released.rotation
    if (foot.heel !== undefined) ankle = [foot.heel[0], ankle[1], foot.heel[2]]
    else if (foot.toe !== undefined) {
      const along = apply(rotation, toeOffset[k])
      ankle = [foot.toe[0] - along[0], ankle[1], foot.toe[2] - along[2]]
    } else if (wasHeld && foot.last !== undefined) {
      foot.release = releaseFrom(foot.last, target, pulled)
      ankle = foot.last.ankle
      rotation = foot.last.rotation
    }
    return { ankle, rotation }
  }

  const standClear = (foot: Foot, placed: Placed, contact: boolean, k: number): Vec3 => {
    const wanted = !contact && !isHeld(foot) ? SWING_CLEARANCE : 0
    const step = CLEARANCE_SPEED * dt
    foot.clearance = Math.min(foot.clearance + step, Math.max(foot.clearance - step, wanted))
    const lift = liftAboveGround(soles(placed.ankle, placed.rotation, k), foot.clearance)
    return [placed.ankle[0], placed.ankle[1] + lift, placed.ankle[2]]
  }

  const pinEnds = (foot: Foot, lastSoles: Soles | undefined, placed: Placed, k: number): Placed => {
    let { ankle, rotation } = placed
    if (lastSoles === undefined || foot.last === undefined) return { ankle, rotation }
    const now = soles(ankle, rotation, k)
    const pinned = ENDS.filter(end => {
      return heightAboveGround(lastSoles[end]) <= PIN_HEIGHT && heightAboveGround(now[end]) <= PIN_HEIGHT
    })
    const otherHeld = pinned.length === 1 && (pinned[0] === 'heel' ? foot.toe : foot.heel) !== undefined
    if (pinned.length === 2 || otherHeld) {
      rotation = foot.last.rotation
      ankle = [foot.last.ankle[0], ankle[1], foot.last.ankle[2]]
    } else if (pinned.length === 1) {
      const shift = sub(lastSoles[pinned[0]], now[pinned[0]])
      ankle = [ankle[0] + shift[0], ankle[1], ankle[2] + shift[2]]
    }
    if (pinned.length > 0) {
      const moved = soles(ankle, rotation, k)
      const [heel, toe] = [heightAboveGround(moved.heel), heightAboveGround(moved.toe)]
      const flat = pinned.length === 2 || otherHeld
      const shift = Math.max(0, -heel, -toe) - (flat ? Math.max(0, Math.min(heel, toe)) : 0)
      ankle = [ankle[0], ankle[1] + shift, ankle[2]]
    }
    return { ankle, rotation }
  }

  const pressDown = (foot: Foot, placed: Placed, k: number): Placed => {
    const ends = soles(placed.ankle, placed.rotation, k)
    const held = ENDS.filter(end => foot[end] !== undefined).map(end => heightAboveGround(ends[end]))
    if (held.length === 0) return placed
    const gap = Math.max(0, Math.min(...held))
    return { ankle: [placed.ankle[0], placed.ankle[1] - gap, placed.ankle[2]], rotation: placed.rotation }
  }

  const setDown = (foot: Foot, placed: Placed, k: number): Placed => {
    const ends = soles(placed.ankle, placed.rotation, k)
    const [heelUp, toeUp] = [ends.heel, ends.toe].map(heightAboveGround)
    if (Math.max(heelUp, toeUp) <= HOLD_HEIGHT) return placed
    const along = apply(placed.rotation, toeOffset[k])
    const yaw = Math.atan2(along[0], along[2]) - Math.atan2(toeOffset[k][0], toeOffset[k][2])
    const flat = tilted(placed.ankle, yawMatrix(yaw), k, 1)
    const rotation = interpolate(placed.rotation, flat, SET_DOWN_SHARE)
    const ankle = heelUp > toeUp ? sub(add(placed.ankle, along), apply(rotation, toeOffset[k])) : placed.ankle
    const set = soles(ankle, rotation, k)
    foot.heel = set.heel
    foot.toe = set.toe
    foot.frozen = rotation
    return { ankle, rotation }
  }

  const placeFoot = (k: number, animated: Vec3, local: Matrix, contact: boolean): Placed => {
    const foot = feet[k]
    foot.prior = foot.last
    const turn = multiply(yawMatrix(root.yaw), local)
    const height = animated[1]
    const world = toWorldPoint(animated)
    const near = height < TILT_HEIGHT ? 1 - height / TILT_HEIGHT : 0
    const rotation = tilted(world, turn, k, near)
    if (fallSpeed === undefined) followGround(foot, world, rotation, k)
    const target: Placed = { ankle: [world[0], foot.reference + height, world[2]], rotation }
    foot.target = target
    if (performing?.take.holdsFeet === true && foot.last !== undefined && isHeld(foot)) {
      foot.last = setDown(foot, foot.last, k)
      return foot.last
    }
    const released = easeRelease(foot, target, k)
    const lastSoles = foot.last === undefined ? undefined : soles(foot.last.ankle, foot.last.rotation, k)
    const held = holdEnds(foot, target, released, contact, lastSoles, k)
    const clear = { ankle: standClear(foot, held, contact, k), rotation: held.rotation }
    const placed = pinEnds(foot, lastSoles, pressDown(foot, clear, k), k)
    foot.last = placed
    return placed
  }

  const solveLegs = (pose: Pose, transforms: Transforms, targets: Placed[]): number => {
    const unturn = transpose(yawMatrix(root.yaw))
    let clamped = 0
    legs.forEach((leg: Leg, k) => {
      const target = turnToLocal(sub(targets[k].ankle, groundRoot()), root.yaw)
      const result = chainIk({
        joints: leg.chain.map(name => rest[name]),
        root: pose[leg.hip],
        target,
        pole: leg.bends.includes('up') ? UP : FORWARD,
        bends: leg.bends.map(bend => bend === 'backward' ? -1 : 1),
        limits: leg.limits ?? (leg.chain.length > 3 ? { min: 0, max: MAX_FLEXION_DEGREES } : undefined)
      })
      if (result.clamped || result.missed > 1e-4) clamped++
      leg.chain.forEach((name, i) => { pose[name] = result.joints[i] })
      leg.chain.slice(0, -1).forEach((name, i) => {
        const next = leg.chain[i + 1]
        const rotation = between(normalize(sub(rest[next], rest[name])), normalize(sub(pose[next], pose[name])))
        transforms[name] = transformTo(rotation, rest[name], pose[name])
      })
      const foot = multiply(unturn, targets[k].rotation)
      transforms[leg.ankle] = transformTo(foot, rest[leg.ankle], pose[leg.ankle])
      pose[leg.toe] = add(pose[leg.ankle], apply(foot, toeOffset[k]))
      transforms[leg.toe] = transforms[leg.ankle]
    })
    return clamped
  }

  const stepOff = (k: number): void => {
    const foot = feet[k]
    if (foot.last === undefined || foot.target === undefined) return
    foot.heel = undefined
    foot.toe = undefined
    foot.frozen = undefined
    foot.release = releaseFrom(foot.last, foot.target, true)
  }

  const heightBounds = (hip: Vec3, ankle: Vec3, k: number): Bounds => {
    const flat = Math.hypot(ankle[0] - hip[0], ankle[2] - hip[2])
    const gap = hip[1] - ankle[1]
    const span = REACH_SHARE * reach[k]
    return {
      ceiling: flat < span ? Math.sqrt(span * span - flat * flat) - gap : Infinity,
      floor: flat < folded[k] ? Math.sqrt(folded[k] ** 2 - flat * flat) - gap : -Infinity,
      out: flat >= span
    }
  }

  const overTheDrop = (k: number): boolean => base - feet[k].reference > FALL_START_HEIGHT

  const settleBody = (hips: Vec3[], targets: Placed[]): number => {
    const bounds = (k: number): Bounds => heightBounds(hips[k], targets[k].ankle, k)
    const heldLegs = (): number[] => legIndices.filter(k => isHeld(feet[k]))
    for (const k of heldLegs().filter(k => bounds(k).out || overTheDrop(k))) stepOff(k)
    let floor = -Infinity
    let ceiling = Infinity
    for (let pass = 0; pass < legs.length; pass++) {
      const held = heldLegs()
      floor = Math.max(-Infinity, ...held.map(k => bounds(k).floor))
      ceiling = Math.min(Infinity, ...held.map(k => bounds(k).ceiling))
      if (floor <= ceiling || held.length === 0) break
      const limiting = held.reduce((a, b) => bounds(b).ceiling < bounds(a).ceiling ? b : a)
      stepOff(limiting)
    }
    const air = legIndices.filter(k => !isHeld(feet[k]) && !overTheDrop(k)).map(bounds)
    const airFloor = Math.max(-Infinity, ...air.map(b => b.floor))
    const airCeiling = Math.min(Infinity, ...air.map(b => b.ceiling))
    const free = Math.min(airCeiling, Math.max(airFloor, 0))
    const wanted = clamp(Number.isFinite(free) ? free : 0, Number.isFinite(floor) ? floor : -Infinity, ceiling)
    const ease = wanted < settle ? LOWER_SECONDS : BASE_SECONDS
    settle += (wanted - settle) * (1 - Math.exp(-dt / ease))
    if (!Number.isFinite(settle)) settle = 0
    return Math.min(ceiling, Math.max(floor, settle - landingDip() - crouchDip()))
  }

  const supportUnderBody = (): number => ground(root.position[0], root.position[2])

  const feetOverTheDrop = (): boolean => legIndices.every(k => {
    const last = feet[k].last
    if (last === undefined) return true
    const ends = soles(last.ankle, last.rotation, k)
    return ENDS.every(end => base - groundUnder(ends[end]) > FALL_START_HEIGHT)
  })

  const letGoOfTheGround = (): void => {
    for (const foot of feet) {
      foot.heel = undefined
      foot.toe = undefined
      foot.frozen = undefined
      foot.release = undefined
    }
  }

  const fall = (): void => {
    fallSpeed = (fallSpeed ?? 0) + GRAVITY * dt
    let next = base - fallSpeed * dt
    if (jump?.flight !== undefined) {
      jump.flight.elapsed += dt
      next = jump.flight.from + heightAt(jump.flight.arc, jump.flight.elapsed)
    }
    if (fallSpeed < 0) {
      base = next
      for (const foot of feet) foot.reference = base
      return
    }
    const support = supportUnderBody()
    base = Math.max(support, next)
    for (const foot of feet) foot.reference = base
    if (base > support) return
    const landed = taking !== undefined && jump !== undefined
    landing = landingFrom(landed ? TAKE_LANDING_WEIGHT * fallSpeed : fallSpeed)
    fallSpeed = undefined
    settle = 0
    if (jump === undefined) return
    if (taking !== undefined) taking = { ...taking, t: taking.take.land, phase: 'landing' }
    jump = undefined
    body.velocity = [0, 0, 0]
  }

  const landsOn = (target: JumpTarget, arc: Arc): boolean => {
    const onTop = (x: number): boolean => {
      return Math.abs(ground(x, body.position[2], target.height) - target.height) <= SURFACE_TOLERANCE
    }
    const inside = (seconds: number): boolean => {
      const x = body.position[0] + arc.speed * seconds
      return base + heightAt(arc, seconds) < target.height - INSIDE_TOLERANCE && onTop(x)
    }
    const times = Array.from({ length: Math.floor(arc.seconds / dt) }, (_, i) => i * dt)
    return onTop(target.x) && !times.some(inside)
  }

  const arcTo = (target: JumpTarget): Arc | undefined => {
    const rise = target.height - base
    if (rise > mostRise + SURFACE_TOLERANCE) return undefined
    const arc = arcOver(rise, target.x - body.position[0], options.jump?.clearance)
    return Math.abs(arc.speed) <= MOST_JUMP_SPEED && landsOn(target, arc) ? arc : undefined
  }

  const launch = (started: Jump): void => {
    const arc = arcTo(started.target)
    if (arc === undefined) {
      jump = undefined
      return
    }
    started.flight = { arc, from: base, elapsed: 0, drop: standingDrop }
    landing = undefined
    fallSpeed = -arc.launch
    body.velocity = [arc.speed, 0, 0]
    letGoOfTheGround()
  }

  const launchDrop = (): number => {
    if (jump?.flight === undefined) return 0
    const u = clamp(jump.flight.elapsed / LAUNCH_EASE_SECONDS, 0, 1)
    return jump.flight.drop * (1 - u * u * (3 - 2 * u))
  }

  const livenIdle = (own: NonNullable<typeof liven>, pose: Pose, transforms: Transforms): void => {
    if (performing?.take.kind === 'idle') {
      const last = performing.take.frames.length - 1
      const played = ((performing.lap % own.layer.laps) + performing.t / last) / own.layer.laps
      own.phase = (own.from + played) % 1
      own.weight = Math.min(1, own.weight + 1 / (IDLE_IN_SECONDS * fps))
    } else {
      own.weight = Math.max(0, own.weight - 1 / (BLEND_SECONDS * fps))
      own.from = own.weight > 0 ? own.phase : 0
    }
    if (own.weight > 0) own.apply(pose, transforms, own.phase, own.weight)
  }

  const resume = (): void => {
    startBlend()
    taking = undefined
    performing = undefined
    entry = restEntry
    t = entries[entry].frames.length - 1
    switched = true
    search(false)
  }

  const cancelJump = (): void => {
    if (jump?.flight !== undefined) return
    if (jump !== undefined && taking !== undefined) {
      givenBack += crouchDepth
      crouchDepth = 0
      resume()
    }
    jump = undefined
  }

  const takeStep = (take: { fps: number }): number => rate * take.fps / fps

  const advancePerformance = (): void => {
    if (performing === undefined) return
    const last = performing.take.frames.length - 1
    performing.t += takeStep(performing.take)
    if (performing.t < last) return
    if (performing.take.kind !== 'idle') resume()
    else {
      performing.t -= last
      performing.lap++
    }
  }

  const cancelPerformance = (): void => {
    if (performing !== undefined) resume()
  }

  const perform = (kind: PerformanceKind): boolean => {
    const take = database.performances.find(own => own.kind === kind)
    if (take === undefined || performing !== undefined || jump !== undefined || fallSpeed !== undefined) return false
    command = { speed: 0, heading: take.holdsFeet === true ? body.yaw : command.heading }
    startBlend()
    performing = { take, t: 0, lap: 0 }
    return true
  }

  const takeFor = (target: JumpTarget, arc: Arc): JumpTake => {
    const run = Math.abs(target.x - body.position[0])
    const apex = Math.max(target.height - base, 0) + arc.clearance
    const leg = Math.min(...reach)
    const miss = (take: JumpTake): number => ((take.run - run) / leg) ** 2 + ((take.apex - apex) / leg) ** 2
    return database.jumpTakes.reduce((best, take) => miss(take) < miss(best) ? take : best)
  }

  const crouchStep = (take: JumpTake): number => {
    const seconds = (take.launch - take.start) / (take.fps * rate)
    return takeStep(take) * Math.max(1, seconds / CROUCH_MOST_SECONDS)
  }

  const crouchTake = (started: Jump, current: Taking): void => {
    current.t += crouchStep(current.take)
    if (current.t < current.take.launch) return
    launch(started)
    if (started.flight === undefined) resume()
    else {
      current.phase = 'flight'
      crouchDepth = 0
    }
  }

  const advanceTake = (): void => {
    if (taking === undefined) return
    const { take } = taking
    if (taking.phase === 'flight') {
      const flight = jump?.flight
      const done = flight === undefined ? 1 : clamp(flight.elapsed / flight.arc.seconds, 0, 1)
      taking.t = take.launch + done * (take.land - take.launch)
    } else if (taking.phase === 'landing') {
      taking.t += takeStep(take)
      if (taking.t >= take.settle) resume()
    }
  }

  const crouch = (): void => {
    if (jump === undefined || fallSpeed !== undefined) return
    if (taking !== undefined) {
      crouchTake(jump, taking)
      return
    }
    jump.crouched += dt
    if (jump.crouched >= CROUCH_SECONDS) launch(jump)
  }

  const reachingDown = (placed: Placed, hip: Vec3, k: number): Placed => {
    const under: Vec3 = [hip[0], hip[1] - REACH_DOWN_SHARE * reach[k], hip[2]]
    const w = taking === undefined ? 1 - Math.exp(-airborne / REACH_DOWN_SECONDS) : 0
    const ankle = placed.ankle.map((v, i) => v + (under[i] - v) * w) as Vec3
    const lift = liftAboveGround(soles(ankle, placed.rotation, k), 0)
    const lifted: Vec3 = [ankle[0], ankle[1] + lift, ankle[2]]
    feet[k].last = { ankle: lifted, rotation: placed.rotation }
    return { ...placed, ankle: lifted }
  }

  const landingFrom = (speed: number): { depth: number, rise: number, elapsed: number } => ({
    depth: DIP_LEG_SHARE * Math.min(...reach) * (1 - Math.exp(-speed / DIP_SPEED)),
    rise: DIP_RISE_SECONDS + DIP_RISE_PER_SPEED * speed,
    elapsed: 0
  })

  const crouchDip = (): number => {
    givenBack *= Math.exp(-dt / UNCROUCH_SECONDS)
    if (taking?.phase !== 'crouch') return givenBack
    const { take, t } = taking
    const crouched = clamp((t - take.start) / (take.launch - take.start) / CROUCH_RISEN_SHARE, 0, 1)
    crouchDepth = CROUCH_LEG_SHARE * Math.min(...reach) * Math.sin(Math.PI * crouched) ** 2
    return crouchDepth + givenBack
  }

  const landingDip = (): number => {
    if (landing === undefined) return 0
    const x = landing.elapsed / landing.rise
    if (x > DIP_LASTS) {
      landing = undefined
      return 0
    }
    return landing.depth * x * Math.exp(1 - x)
  }

  const standOnFeet = (pose: Pose, targets: Placed[]): number => {
    const near = feet.map(f => f.reference).filter(reference => base - reference <= FALL_START_HEIGHT)
    const lowest = Math.max(supportUnderBody() - BELOW_SUPPORT, near.length === 0 ? base : Math.min(...near))
    base += (lowest - base) * (1 - Math.exp(-dt / BASE_SECONDS))
    const hips = legs.map(leg => toWorldPoint(add(pose[leg.hip], [0, base, 0])))
    const drop = settleBody(hips, targets)
    keepAirFeetInRange(hips, targets, drop)
    return drop
  }

  const keepAirFeetInRange = (hips: Vec3[], targets: Placed[], drop: number): void => {
    legIndices.forEach(k => {
      if (isHeld(feet[k])) return
      const hip = add(hips[k], [0, drop, 0])
      let ankle = targets[k].ankle
      let flat = Math.hypot(ankle[0] - hip[0], ankle[2] - hip[2])
      const span = REACH_SHARE * reach[k]
      const low = (p: Vec3): boolean => heightAboveGround(p) <= PIN_HEIGHT
      const now = soles(ankle, targets[k].rotation, k)
      const prior = feet[k].prior
      const before = prior === undefined ? undefined : soles(prior.ankle, prior.rotation, k)
      const clear = before === undefined || !ENDS.some(end => low(now[end]) && low(before[end]))
      if (flat >= REACH_INSIDE * span && clear) {
        const inside = REACH_INSIDE * span / flat
        ankle = [hip[0] + (ankle[0] - hip[0]) * inside, ankle[1], hip[2] + (ankle[2] - hip[2]) * inside]
        flat = REACH_INSIDE * span
      }
      let y = ankle[1]
      if (flat < span) y = Math.max(y, hip[1] - Math.sqrt(span * span - flat * flat))
      if (flat < tucked[k]) y = Math.min(y, hip[1] - Math.sqrt(tucked[k] ** 2 - flat * flat))
      const under = liftAboveGround(soles([ankle[0], y, ankle[2]], targets[k].rotation, k), 0)
      if (y + under !== targets[k].ankle[1] || ankle !== targets[k].ankle) {
        targets[k] = { ...targets[k], ankle: [ankle[0], y + under, ankle[2]] }
        feet[k].last = { ankle: targets[k].ankle, rotation: targets[k].rotation }
      }
    })
  }

  return {
    wind,
    command: next => {
      command = next
      if (next.speed > 0) cancelPerformance()
    },
    height: () => base,
    falling: () => fallSpeed !== undefined,
    jumping: () => jump !== undefined,
    cancelJump,
    perform,
    performing: () => performing !== undefined,
    cancelPerformance,
    jump: target => {
      const arc = jump === undefined && fallSpeed === undefined ? arcTo(target) : undefined
      if (arc === undefined) return false
      jump = { target, crouched: 0 }
      body.velocity = [0, 0, 0]
      if (database.jumpTakes.length === 0) {
        landing = { ...landingFrom(arc.launch), rise: CROUCH_SECONDS }
        return true
      }
      startBlend()
      const take = takeFor(target, arc)
      taking = { take, t: take.start, phase: 'crouch' }
      return true
    },
    push: impulse => {
      cancelPerformance()
      if (taking?.phase === 'crouch') cancelJump()
      body.velocity = add(body.velocity, [impulse[0], 0, impulse[2]])
    },
    step: () => {
      switched = false
      stepBody()
      crouch()
      if (fallSpeed === undefined && base - supportUnderBody() > FALL_START_HEIGHT && feetOverTheDrop()) {
        cancelPerformance()
        fallSpeed = 0
        landing = undefined
        letGoOfTheGround()
      }
      advanceTake()
      advancePerformance()
      const own = entries[entry]
      const runsOut = t + rate * pace * RATE_RANGE[1] >= own.frames.length - 1
      const ending = !own.endsAtRest && own.travel === undefined && runsOut
      if (taking !== undefined || performing !== undefined) followBody()
      else {
        if (frameCount === 0 || frameCount % SEARCH_EVERY === 0 || ending) search(ending)
        if (frameCount > 0) advance()
      }
      if (inFlight()) root.position = [body.position[0], root.position[1], body.position[2]]
      const frame = playing()
      previousFrame = lastFrame
      lastFrame = frame
      const { pose, transforms } = assemble(frame, database.options, hierarchy)
      if (liven !== undefined) livenIdle(liven, pose, transforms)
      if (fallSpeed !== undefined) fall()
      airborne = fallSpeed === undefined || fallSpeed < 0 ? 0 : airborne + dt
      const rising = fallSpeed !== undefined && fallSpeed < 0
      const targets = legs.map((leg, k) => {
        const contact = fallSpeed === undefined && (frame.contact[k] ?? true)
        const placed = placeFoot(k, pose[leg.ankle], transforms[leg.ankle].rotation ?? IDENTITY, contact)
        if (fallSpeed === undefined) return placed
        if (rising) return placed
        return reachingDown(placed, toWorldPoint(add(pose[leg.hip], [0, base, 0])), k)
      })
      const drop = fallSpeed === undefined ? standOnFeet(pose, targets) : launchDrop()
      if (fallSpeed === undefined) standingDrop = drop
      if (landing !== undefined && fallSpeed === undefined) landing.elapsed += dt
      raise(pose, transforms, Object.keys(pose), base + drop)
      const clamped = solveLegs(pose, transforms, targets)
      frameCount++
      return {
        root: { position: [...root.position], yaw: root.yaw, velocity: [...body.velocity], angularVelocity: 0 },
        pose,
        transforms,
        planted: feet.map(isHeld),
        switched,
        clamped,
        clip: performing?.take.name ?? taking?.take.name ?? entries[entry].name,
        frame: Math.round(performing?.t ?? taking?.t ?? t)
      }
    }
  }
}
