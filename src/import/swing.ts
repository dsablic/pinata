import type { MotionStyle } from '../mocap/style.ts'
import { distanceToSegment } from './samples.ts'
import type { Point } from './points.ts'

export type Arm = 'L' | 'R'

const SWING = { shoulder: 2.5, elbow: 1.5 }
const HELD = { shoulder: 0.35, elbow: 0.4 }
const STEADY = { wrist: 0.8 }
const CARRIED_SHARE = 0.45
const CARRIED_PX = 5
const LEAST_BEYOND = 3

export function carries (forearm: Point[], joints: Record<string, Point>, arm: Arm): boolean {
  const [shoulder, elbow, hand] = ['shoulder', 'elbow', 'hand'].map(joint => joints[`${joint}${arm}`])
  const length = Math.hypot(elbow[0] - shoulder[0], elbow[1] - shoulder[1]) +
    Math.hypot(hand[0] - elbow[0], hand[1] - elbow[1])
  const most = Math.max(CARRIED_PX, CARRIED_SHARE * length)
  const beyond = forearm.filter(([x, y]) => distanceToSegment([x, y, 0], [...elbow, 0], [...hand, 0]) > most)
  return beyond.length >= LEAST_BEYOND
}

export type Styled = { style?: MotionStyle }

function scaled (scales: Record<string, number>, arms: Arm[]): Record<string, number> {
  return Object.fromEntries(Object.entries(scales).flatMap(([joint, scale]) => {
    return arms.map(arm => [`${joint}${arm}`, scale])
  }))
}

export function swingStyle (free: Arm[], holding: Arm[] = []): Styled {
  if (free.length + holding.length === 0) return {}
  if (holding.length === 0) return { style: { swing: scaled(SWING, free) } }
  return { style: { swing: { ...scaled(SWING, free), ...scaled(HELD, holding) }, steady: scaled(STEADY, holding) } }
}
