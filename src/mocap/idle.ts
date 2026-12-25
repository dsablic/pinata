import { armsOf, legsOf } from '../formats/rig.ts'
import { axisAngle, IDENTITY } from '../math/matrix.ts'
import type { Matrix } from '../math/matrix.ts'
import type { Pose } from '../motion/pose.ts'
import type { Transforms } from '../motion/skeleton.ts'
import type { PerformanceTake } from './database.ts'
import { assemble, hierarchyOf, moveJoints } from './retarget.ts'
import type { BodyFrame, Hierarchy, RetargetOptions } from './retarget.ts'
import { applyStyle } from './style.ts'

export type IdleLayer = { laps: number, breaths: number }
export type Liven = (pose: Pose, transforms: Transforms, phase: number, weight: number) => void

type Breath = { share: number, lag: number }

const SINK = { share: 0.018, lag: 0 }
const CHEST = { share: 0.015, lag: 0.06 }
const HEAD = { share: 0.012, lag: 0.18 }
const ARMS = { share: 0.012, lag: 0.3 }
const STAGGER = 8 * Math.PI / 180
export const STRAIGHT_STAGGER = 2.5 * Math.PI / 180
const STILL: BodyFrame = {
  rotations: {},
  root: { position: [0, 0, 0], yaw: 0, velocity: [0, 0, 0], angularVelocity: 0 },
  clearance: { left: 0, right: 0 },
  contact: [true, true]
}
const SHIFT_SHARE = 0.18
const STRAIGHT_SHIFT_SHARE = 0.09
const SHIFT_SECONDS = 7
const BREATH_SECONDS = 2.1

export function idleLayerOf (take: PerformanceTake, rate: number): IdleLayer {
  const lap = (take.frames.length - 1) / (take.fps * rate)
  const laps = Math.max(1, Math.round(SHIFT_SECONDS / lap))
  return { laps, breaths: Math.max(1, Math.round(laps * lap / BREATH_SECONDS)) }
}

function stanceOf (joints: string[], options: RetargetOptions): Record<string, Matrix> {
  const stagger = options.style?.straightLegs === true ? STRAIGHT_STAGGER : STAGGER
  const legs = legsOf(options.rig).flatMap(({ joints, ankle, side }) => {
    const step = axisAngle([1, 0, 0], side === 'left' ? -stagger : stagger)
    return joints.map((joint, i): [string, Matrix] => [joint, i < joints.indexOf(ankle) ? step : IDENTITY])
  })
  const drawn = new Map([[options.rig.pelvis, IDENTITY] as const, ...legs])
  const rotations = Object.fromEntries(joints.map(joint => [joint, drawn.get(joint) ?? IDENTITY]))
  if (options.style !== undefined) applyStyle([{ ...STILL, rotations }], options.style)
  return Object.fromEntries(Object.entries(rotations).filter(([joint]) => drawn.has(joint)))
}

export function standing (take: PerformanceTake, options: RetargetOptions): PerformanceTake {
  const stance = stanceOf(Object.keys(take.frames[0].rotations), options)
  const frames = take.frames.map(frame => {
    return { ...frame, rotations: { ...frame.rotations, ...stance }, clearance: STILL.clearance }
  })
  return { ...take, frames }
}

export function restingIdle (take: PerformanceTake, options: RetargetOptions): PerformanceTake {
  const hierarchy = hierarchyOf(options.rig, options.map)
  const hands = armsOf(options.rig).map(({ joints }) => joints[joints.length - 1])
  const planted = take.frames.filter(({ contact }) => contact.every(Boolean))
  const frames = planted.length > 0 ? planted : take.frames
  const highest = frames.map(frame => {
    const { pose } = assemble(frame, options, hierarchy)
    return Math.max(...hands.map(hand => pose[hand][1] - pose[options.rig.pelvis][1]))
  })
  const resting = { ...frames[0], rotations: frames[highest.indexOf(Math.min(...highest))].rotations }
  return standing({ ...take, frames: take.frames.map(() => resting) }, options)
}

function below (hierarchy: Hierarchy, roots: string[]): string[] {
  const inside = new Set(roots)
  for (const joint of hierarchy.order) {
    const parent = hierarchy.parents[joint]
    if (parent !== undefined && inside.has(parent)) inside.add(joint)
  }
  return hierarchy.order.filter(joint => inside.has(joint))
}

export function livenOf (options: RetargetOptions, hierarchy: Hierarchy, layer: IdleLayer): Liven {
  const { rig, rest, mannequin, style } = options
  const isStraight = style?.straightLegs === true
  const sink = { ...SINK, share: isStraight ? 0 : SINK.share }
  const shift = isStraight ? STRAIGHT_SHIFT_SHARE : SHIFT_SHARE
  const shoulders = armsOf(rig).map(arm => arm.shoulder)
  const chests = [...new Set(shoulders.map(joint => hierarchy.parents[joint] ?? rig.pelvis))]
    .filter(joint => joint !== rig.pelvis)
  const chest = below(hierarchy, chests.length > 0 ? chests : shoulders)
  const arms = below(hierarchy, shoulders)
  const legs = legsOf(rig)
  const feet = new Set(legs.flatMap(leg => leg.joints.slice(1)))
  const body = hierarchy.order.filter(joint => !feet.has(joint))
  const xs = legs.map(leg => rest[leg.ankle][0])
  const span = Math.max(...xs) - Math.min(...xs)
  const heads = below(hierarchy, chest.filter(joint => {
    return hierarchy.parents[joint] === chests[0] && !shoulders.includes(joint)
  }))
  return (pose, transforms, phase, weight) => {
    const breathed = ({ share, lag }: Breath): number => {
      return weight * share * mannequin.height * (1 - Math.cos(2 * Math.PI * (phase * layer.breaths - lag))) / 2
    }
    const across = weight * shift * span * Math.sin(2 * Math.PI * phase)
    moveJoints(pose, transforms, chest, [0, breathed(CHEST), 0])
    moveJoints(pose, transforms, heads, [0, breathed(HEAD), 0])
    moveJoints(pose, transforms, arms, [0, breathed(ARMS), 0])
    moveJoints(pose, transforms, body, [across, breathed(sink) - weight * sink.share * mannequin.height, 0])
  }
}
