import type { MotionStyle } from '../mocap/style.ts'
import { distanceToSegment } from './samples.ts'
import type { Point } from './points.ts'

export type Arm = 'L' | 'R'

const SWING = { shoulder: 2.5, elbow: 1.5 }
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

export function swingStyle (free: Arm[]): Styled {
  if (free.length === 0) return {}
  const scales = Object.entries(SWING).flatMap(([joint, scale]) => free.map(arm => [`${joint}${arm}`, scale]))
  return { style: { amplitude: Object.fromEntries(scales) } }
}
