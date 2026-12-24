import { armsOf } from '../formats/limbs.ts'
import type { Arm } from '../formats/limbs.ts'
import type { Rig } from '../formats/rig.ts'
import { smoothstep } from '../math/ease.ts'
import { length, sub } from '../math/vec.ts'
import type { Vec3 } from '../math/vec.ts'
import { sampleFrame } from './cycle.ts'
import type { PerformanceTake } from './database.ts'
import { swingingArm } from './grip.ts'
import { assemble, hierarchyOf } from './retarget.ts'
import type { BodyFrame, RetargetOptions } from './retarget.ts'

export type SwingPhases = { load: number, top: number, impact: number }

const SWING_SECONDS = { windUp: 0.54, top: 0.13, strike: 0.167, impact: 0.25, recover: 0.38 }
const PUNCH_SECONDS = { windUp: 0.34, top: 0.09, strike: 0.125, impact: 0.21, recover: 0.34 }
const TOP_SHARE = 0.93
const GATHERING = 1.5
const SETTLE_FRAMES = 3
const GIVE = 0.06
const LOAD_SECONDS = 0.7
const STRUCK_SHARE = 0.2

function alongPath (path: Vec3[], from: number, to: number): (share: number) => number {
  const lengths = path.slice(from + 1, to + 1).map((at, i) => length(sub(at, path[from + i])))
  const whole = lengths.reduce((sum, step) => sum + step, 0)
  return share => {
    let left = Math.min(1, share) * whole
    const i = lengths.findIndex(step => {
      if (left <= step) return true
      left -= step
      return false
    })
    return i < 0 ? to : from + i + (lengths[i] === 0 ? 0 : left / lengths[i])
  }
}

function easedOut (u: number): number {
  return 1 - (1 - u) ** 2
}

function wristOf ({ joints }: Arm, rotated: BodyFrame['rotations']): string | undefined {
  return joints.filter(joint => rotated[joint] !== undefined).at(-1)
}

export function leadingWrist (rig: Rig, rotated: BodyFrame['rotations']): string | undefined {
  const arm = swingingArm(rig) ?? armsOf(rig).find(({ side }) => side === 'right')
  return arm === undefined ? undefined : wristOf(arm, rotated)
}

export function swingPhases (wrist: Vec3[], fps: number): SwingPhases | undefined {
  const heights = wrist.map(at => at[1])
  const speeds = wrist.slice(1).map((at, i) => length(sub(at, wrist[i])))
  const falls = speeds.map((speed, i) => heights[i + 1] < heights[i] ? speed : 0)
  const peak = falls.indexOf(Math.max(...falls))
  const window = Math.round(LOAD_SECONDS * fps)
  const highestFrom = Math.max(0, peak - window)
  const raised = heights.slice(highestFrom, peak + 1)
  const top = highestFrom + raised.lastIndexOf(Math.max(...raised))
  const isSlow = (i: number): boolean => (speeds[i] ?? 0) < STRUCK_SHARE * falls[peak]
  const impact = speeds.findIndex((_, i) => i > peak && isSlow(i) && isSlow(i + 1))
  const first = Math.max(0, top - window)
  const before = heights.slice(first, top)
  if (before.length === 0 || impact < 0) return undefined
  return { load: first + before.lastIndexOf(Math.min(...before)), top, impact }
}

function spread (seconds: number, fps: number, at: (u: number) => BodyFrame): BodyFrame[] {
  const count = Math.max(1, Math.round(seconds * fps))
  return Array.from({ length: count }, (_, i) => at((i + 1) / count))
}

type Seconds = { windUp: number, top: number, strike: number, impact: number, recover: number }
type Phase = (share: number) => BodyFrame

function phased (take: PerformanceTake, first: BodyFrame, seconds: Seconds, at: Record<keyof Seconds, Phase>):
PerformanceTake {
  const { fps } = take
  const phases = (['windUp', 'top', 'strike', 'impact', 'recover'] as const)
    .map(phase => spread(seconds[phase], fps, at[phase]))
  const [windUp, top, struck, held] = phases.map(({ length }) => length)
  const from = windUp + top
  const strike = { from, to: from + struck, settled: from + struck + held }
  return { ...take, frames: [first, ...phases.flat()], strike }
}

function pathOf ({ frames }: PerformanceTake, joint: string, options: RetargetOptions): Vec3[] {
  const hierarchy = hierarchyOf(options.rig, options.map)
  return frames.map(frame => assemble(frame, options, hierarchy).pose[joint])
}

export function phasedSwing (take: PerformanceTake, options: RetargetOptions): PerformanceTake {
  const { frames, fps } = take
  const joint = leadingWrist(options.rig, frames[0].rotations)
  if (joint === undefined) return take
  const path = pathOf(take, joint, options)
  const phases = swingPhases(path, fps)
  if (phases === undefined) return take
  const { load, top, impact } = phases
  const [raised, struck] = [alongPath(path, load, top), alongPath(path, top, impact)]
  const settled = sampleFrame(frames, impact + SETTLE_FRAMES)
  const last = frames[frames.length - 1]
  return phased(take, frames[load], SWING_SECONDS, {
    windUp: u => sampleFrame(frames, raised(TOP_SHARE * u)),
    top: u => sampleFrame(frames, raised(TOP_SHARE + (1 - TOP_SHARE) * u)),
    strike: u => sampleFrame(frames, struck(u ** GATHERING)),
    impact: u => sampleFrame(frames, impact + SETTLE_FRAMES * easedOut(u)),
    recover: u => sampleFrame([settled, last], smoothstep(u))
  })
}

type Jab = { drawn: number, reached: number, speed: number }

export function fastestJab (wrist: Vec3[]): Jab | undefined {
  const ahead = wrist.map(at => at[2])
  const jabs = ahead.flatMap((reach, i): Jab[] => {
    const isTurn = i > 0 && ahead[i + 1] > reach && ahead.slice(0, i).findLast(z => z !== reach)! > reach
    if (!isTurn) return []
    const back = ahead.findIndex((z, k) => k > i && z < ahead[k - 1])
    const run = ahead.slice(i, back < 0 ? undefined : back)
    const reached = i + run.indexOf(Math.max(...run))
    const steps = wrist.slice(i + 1, reached + 1).map((at, k) => length(sub(at, wrist[i + k])))
    return [{ drawn: i, reached, speed: Math.max(...steps) }]
  })
  const fastest = Math.max(...jabs.map(({ speed }) => speed))
  return jabs.find(({ speed }) => speed === fastest)
}

export function phasedPunch (take: PerformanceTake, options: RetargetOptions): PerformanceTake {
  const { frames } = take
  const jabs = armsOf(options.rig).flatMap(arm => {
    const wrist = wristOf(arm, frames[0].rotations)
    const path = wrist === undefined ? [] : pathOf(take, wrist, options)
    const jab = fastestJab(path)
    return jab === undefined ? [] : [{ ...jab, path }]
  })
  if (jabs.length === 0) return take
  const { drawn, reached, path } = jabs.reduce((best, jab) => jab.speed > best.speed ? jab : best)
  const [first] = frames
  const [draw, blow] = [frames[drawn], frames[reached]]
  const struck = alongPath(path, drawn, reached)
  return phased(take, first, PUNCH_SECONDS, {
    windUp: u => sampleFrame([first, draw], TOP_SHARE * smoothstep(u)),
    top: u => sampleFrame([first, draw], TOP_SHARE + (1 - TOP_SHARE) * u),
    strike: u => sampleFrame(frames, struck(u ** GATHERING)),
    impact: u => sampleFrame([blow, first], GIVE * easedOut(u)),
    recover: u => sampleFrame([blow, first], GIVE + (1 - GIVE) * smoothstep(u))
  })
}
