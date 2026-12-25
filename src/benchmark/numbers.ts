import { getPixel, TRANSPARENT } from '../image.ts'
import type { Image } from '../image.ts'
import { medianOf } from '../export/loops.ts'
import { changed, dropFrames, FEET_ROWS, removeWindUp, slideFeet } from './degrade.ts'
import type { Degraded } from './degrade.ts'
import { boxOf } from './frames.ts'
import type { Clip } from './frames.ts'
import { ANTICIPATION, ENVIRONMENT, FLUIDITY } from './library.ts'

export type Numbers = { posesPerSecond: number, held: number, pop: number, slip: number }
export type Reaction = { number: keyof Numbers, clip: string, reference: number, damaged: number, isSeen: boolean }

const MOST_SHIFT = 6
const LOOPING = /-(idle|walk|run|move)$/

export function isLooping ({ name }: Clip): boolean {
  return LOOPING.test(name)
}

function stepsOf (clip: Clip): [Image, Image][] {
  const { frames } = clip
  const pairs = frames.slice(1).map((frame, i): [Image, Image] => [frames[i], frame])
  return isLooping(clip) && frames.length > 1 ? [...pairs, [frames[frames.length - 1], frames[0]]] : pairs
}

function posesIn (frames: Image[]): number {
  const poses: Image[] = []
  for (const frame of frames) if (poses.every(pose => changed(pose, frame) > 0)) poses.push(frame)
  return poses.length
}

function mismatch (a: Image, b: Image, top: number, shift: number): number {
  let different = 0
  for (let y = top; y < top + FEET_ROWS; y++) {
    for (let x = -MOST_SHIFT; x < a.width + MOST_SHIFT; x++) {
      const at = x - shift
      const before = at >= 0 && at < a.width ? getPixel(a, at, y) : TRANSPARENT
      const after = x >= 0 && x < b.width ? getPixel(b, x, y) : TRANSPARENT
      if (before !== after) different++
    }
  }
  return different
}

function shiftBetween (a: Image, b: Image, top: number): number {
  const shifts = Array.from({ length: 2 * MOST_SHIFT + 1 }, (_, i) => Math.ceil(i / 2) * (i % 2 === 0 ? 1 : -1))
  const scored = shifts.map(shift => ({ shift, cost: mismatch(a, b, top, shift) }))
  return scored.reduce((best, one) => one.cost < best.cost ? one : best).shift
}

function meanOf (values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length)
}

export function numbersOf (clip: Clip): Numbers {
  const box = boxOf(clip.frames)
  if (box === undefined) throw new Error(`${clip.name}: every frame is empty`)
  const steps = stepsOf(clip)
  const changes = steps.map(([a, b]) => changed(a, b))
  const moving = changes.filter(change => change > 0)
  const shifts = steps.map(([a, b]) => shiftBetween(a, b, box.bottom - FEET_ROWS + 1))
  const usual = shifts.length === 0 ? 0 : medianOf(shifts)
  return {
    posesPerSecond: posesIn(clip.frames) * clip.fps / clip.frames.length,
    held: meanOf(changes.map(change => change === 0 ? 1 : 0)),
    pop: moving.length === 0 ? 1 : Math.max(...moving) / medianOf(moving),
    slip: meanOf(shifts.map(shift => Math.abs(shift - usual))) / (box.bottom - box.top + 1)
  }
}

type Damage = { number: keyof Numbers, clips: string[], damage: (clip: Clip) => Degraded, worse: 1 | -1 }

const DAMAGE: Damage[] = [
  { number: 'posesPerSecond', clips: FLUIDITY, damage: dropFrames, worse: -1 },
  { number: 'held', clips: FLUIDITY, damage: dropFrames, worse: 1 },
  { number: 'pop', clips: ANTICIPATION, damage: removeWindUp, worse: 1 },
  { number: 'slip', clips: ENVIRONMENT, damage: slideFeet, worse: 1 }
]

export function reactions (clips: Clip[]): Reaction[] {
  return DAMAGE.flatMap(({ number, clips: names, damage, worse }) => {
    return clips.filter(({ name }) => names.includes(name)).map(clip => {
      const [reference, damaged] = [clip, damage(clip).clip].map(one => numbersOf(one)[number])
      return { number, clip: clip.name, reference, damaged, isSeen: (damaged - reference) * worse > 0 }
    })
  })
}
