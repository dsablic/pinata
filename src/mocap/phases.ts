import { armsOf } from '../formats/limbs.ts'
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

const SECONDS = { windUp: 0.54, top: 0.13, strike: 0.167, impact: 0.25, recover: 0.38 }
const TOP_SHARE = 0.93
const GATHERING = 1.5
const SETTLE_FRAMES = 3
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

export function leadingWrist (rig: Rig, rotated: BodyFrame['rotations']): string | undefined {
  const arm = swingingArm(rig) ?? armsOf(rig).find(({ side }) => side === 'right')
  return arm?.joints.filter(joint => rotated[joint] !== undefined).at(-1)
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

export function phasedSwing (take: PerformanceTake, options: RetargetOptions): PerformanceTake {
  const { frames, fps } = take
  const joint = leadingWrist(options.rig, frames[0].rotations)
  if (joint === undefined) return take
  const hierarchy = hierarchyOf(options.rig, options.map)
  const path = frames.map(frame => assemble(frame, options, hierarchy).pose[joint])
  const phases = swingPhases(path, fps)
  if (phases === undefined) return take
  const { load, top, impact } = phases
  const [raised, struck] = [alongPath(path, load, top), alongPath(path, top, impact)]
  const settled = sampleFrame(frames, impact + SETTLE_FRAMES)
  const last = frames[frames.length - 1]
  const timed = [
    frames[load],
    ...spread(SECONDS.windUp, fps, u => sampleFrame(frames, raised(TOP_SHARE * u))),
    ...spread(SECONDS.top, fps, u => sampleFrame(frames, raised(TOP_SHARE + (1 - TOP_SHARE) * u))),
    ...spread(SECONDS.strike, fps, u => sampleFrame(frames, struck(u ** GATHERING))),
    ...spread(SECONDS.impact, fps, u => sampleFrame(frames, impact + SETTLE_FRAMES * easedOut(u))),
    ...spread(SECONDS.recover, fps, u => sampleFrame([settled, last], smoothstep(u)))
  ]
  const from = [SECONDS.windUp, SECONDS.top].reduce((sum, seconds) => sum + Math.round(seconds * fps), 0)
  const to = from + Math.round(SECONDS.strike * fps)
  const strike = { from, to, settled: to + Math.round(SECONDS.impact * fps) }
  return { ...take, frames: timed, strike }
}
