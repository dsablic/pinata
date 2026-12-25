import { packageOf } from '../formats/starter.ts'
import type { Body, StarterFiles } from '../formats/starter.ts'
import { SPRITE_PER_METRE } from '../export/directions.ts'
import type { ViewName } from '../formats/skin.ts'
import { VIEWS } from '../formats/skin.ts'
import type { Vec3 } from '../math/vec.ts'
import { pageCamera } from '../page/sprite.ts'
import { project } from '../raster/camera.ts'
import { STRAIGHT_STAGGER } from '../mocap/idle.ts'
import { counterpart } from '../style/views.ts'
import { turnToWorld } from '../world/yaw.ts'
import { behindBody, bodyOf, CAPE, capeFiles, hasCape, withMiddles } from './cape.ts'
import { ITEM_JOINTS } from './item.ts'
import type { Point } from './points.ts'
import type { Styled } from './swing.ts'

export type Placed = { points: Record<string, Point>, centre: number, ground: number }
export type Views = Partial<Record<ViewName, Placed>>
export type Joints = Record<string, Vec3>

const SECTOR = Math.PI / 4
const LEAST_HEIGHT = 0.02
const LEAST_RADIUS = 0.03
const ROUNDS = 8
const PRECISION = 1e4
const NARROW_SHARE = 0.25
const LEAST_BEND = 8 * Math.PI / 180
const STANDING_BEND = 24 * Math.PI / 180
const LEAST_STEP_PX = 1

export const camera = pageCamera(SPRITE_PER_METRE)

export function facingOf (view: ViewName): number {
  return Math.sign(VIEWS.indexOf('side') - VIEWS.indexOf(view))
}

export function yawOf (view: ViewName): number {
  return VIEWS.indexOf(view) * SECTOR
}

export function restPixel (joints: Joints, joint: string, view: ViewName): Point {
  const at = project(camera, turnToWorld(joints[joint], yawOf(view)))
  return [Math.floor(at.x - camera.width / 2), Math.floor(at.y - camera.baseline)]
}

export function groundUnder (joints: Joints, joint: string, view: ViewName): number {
  const [x, , z] = joints[joint]
  return Math.round(project(camera, turnToWorld([x, 0, z], yawOf(view))).y - camera.baseline)
}

type Row = { row: Vec3, value: number }

function solved (rows: Row[], start: Vec3): Vec3 {
  const at: Vec3 = [...start]
  const pull = 1e-3
  for (let round = 0; round < ROUNDS * 8; round++) {
    for (const k of [0, 1, 2]) {
      let [top, bottom] = [pull * start[k], pull]
      for (const { row, value } of rows) {
        const rest = [0, 1, 2].reduce((sum, j) => j === k ? sum : sum + row[j] * at[j], 0)
        top += row[k] * (value - rest)
        bottom += row[k] * row[k]
      }
      at[k] = top / bottom
    }
  }
  return at
}

function rowsOf (view: ViewName, { points, centre, ground }: Placed, joint: string): Row[] {
  const point = points[joint]
  if (point === undefined) return []
  const k = camera.pixelsPerUnit
  const across = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map(axis => {
    const turned = turnToWorld(axis as Vec3, yawOf(view))
    return [camera.right, camera.up].map(base => base[0] * turned[0] + base[1] * turned[1] + base[2] * turned[2])
  })
  return [
    { row: across.map(a => a[0]) as Vec3, value: (point[0] + 0.5 - centre) / k },
    { row: across.map(a => a[1]) as Vec3, value: (ground - point[1] - 0.5) / k }
  ]
}

const SIDED = ['shoulder', 'hip', 'capeTop', 'capeHem']
const FACING: Partial<Record<ViewName, number>> = { front: 1, back: -1 }

export function swappedSides (view: ViewName, points: Record<string, Point>): string[] {
  const facing = FACING[view]
  if (facing === undefined) return []
  return SIDED.filter(joint => {
    const [left, right] = [points[`${joint}L`], points[`${joint}R`]]
    return left !== undefined && right !== undefined && (left[0] - right[0]) * facing <= 0
  })
}

function symmetric (joints: Joints): Joints {
  return Object.fromEntries(Object.entries(joints).map(([joint, at]) => {
    if (ITEM_JOINTS.includes(joint)) return [joint, at.map(v => Math.round(v * PRECISION) / PRECISION) as Vec3]
    const other = joints[counterpart(joint)]
    const across = joint === counterpart(joint) ? 0 : (at[0] - other[0]) / 2
    const mean = [across, (at[1] + other[1]) / 2, (at[2] + other[2]) / 2]
    return [joint, mean.map(v => Math.round(v * PRECISION) / PRECISION) as Vec3]
  }))
}

export function fitJoints (views: Views): Joints {
  const template = bodyOf(Object.assign({}, ...Object.values(views).map(({ points }) => points))).joints
  const top = (joints: Joints): number => Math.max(...Object.values(joints).map(at => at[1]))
  const marked = Object.values(views)
  const tall = Math.max(...marked.map(({ points, ground }) => ground - points.headTop[1])) / camera.pixelsPerUnit
  const size = tall / top(template)
  const fitted = Object.fromEntries(Object.entries(template).map(([joint, at]) => {
    const start = at.map(v => v * size) as Vec3
    const rows = Object.entries(views).flatMap(([view, placed]) => rowsOf(view as ViewName, placed, joint))
    const found = solved(rows, start)
    return [joint, [found[0], Math.max(LEAST_HEIGHT, found[1]), found[2]] as Vec3]
  }))
  return withForwardKnees(symmetric(fitted))
}

export function worstHeight (joints: Joints, views: Views): { joint: string, view: string, pixels: number } {
  const all = Object.entries(views).flatMap(([view, { points, ground }]) => {
    return Object.entries(points).map(([joint, [, y]]) => {
      return { joint, view, pixels: Math.abs(restPixel(joints, joint, view as ViewName)[1] - (y - ground)) }
    })
  })
  return all.reduce((worst, one) => one.pixels > worst.pixels ? one : worst)
}

function kneeBends (joints: Joints): number[] {
  const ahead = (from: Vec3, to: Vec3): number => Math.atan2(to[2] - from[2], from[1] - to[1])
  return ['L', 'R'].map(side => {
    const [hip, knee, ankle] = ['hip', 'knee', 'ankle'].map(joint => joints[`${joint}${side}`])
    return ahead(hip, knee) - ahead(knee, ankle)
  })
}

function withForwardKnees (joints: Joints): Joints {
  if (Math.min(...kneeBends(joints)) >= LEAST_BEND) return joints
  const moved = ['L', 'R'].map((side): [string, Vec3] => {
    const [hip, [x, y], ankle] = ['hip', 'knee', 'ankle'].map(joint => joints[`${joint}${side}`])
    const [above, below] = [hip[1] - y, y - ankle[1]]
    const straight = hip[2] + (ankle[2] - hip[2]) * above / (above + below)
    const forward = STANDING_BEND * above * below / (above + below)
    return [`knee${side}`, [x, y, Math.round((straight + forward) * PRECISION) / PRECISION]]
  })
  return { ...joints, ...Object.fromEntries(moved) }
}

function standsStraight (joints: Joints, legLength: number): boolean {
  const apart = Math.abs(joints.ankleL[0] - joints.ankleR[0])
  const step = 2 * legLength * Math.sin(STRAIGHT_STAGGER) * camera.pixelsPerUnit
  return apart < NARROW_SHARE * joints.headTop[1] && step >= LEAST_STEP_PX
}

export function fittedPackage (
  name: string, fitted: Joints, radii: Record<string, number>, motion: Styled
): StarterFiles {
  const own = bodyOf(fitted)
  const isCaped = hasCape([fitted])
  const metres = (part: string): number => Math.max(LEAST_RADIUS, (radii[part] ?? 2) / camera.pixelsPerUnit)
  const joints = isCaped ? behindBody(withMiddles(fitted), metres('torso')) : fitted
  const parts = own.parts.map(part => {
    if (part.shape !== 'capsule' || part.name === CAPE) return part
    const foot = part.name.startsWith('foot')
    const radius = Math.round(metres(part.name) * 1000) / 1000
    const above = (joint: string): number => foot
      ? Math.max(LEAST_RADIUS, joints[joint][1])
      : Math.max(LEAST_HEIGHT, Math.min(radius, joints[joint][1]))
    return { ...part, radiusA: above(part.a), radiusB: above(part.b), allowThin: true }
  })
  const legLength = (joints.hipL[1] + joints.hipR[1]) / 2 - (joints.ankleL[1] + joints.ankleR[1]) / 2
  const { tunedGait: _, ...rest } = own
  const body: Body = { ...rest, joints, parts, legLength }
  const plain = packageOf('biped', body, name, 'An imported')
  const files = isCaped ? capeFiles(plain, joints) : plain
  const tops = isCaped ? ['capeTopL', 'capeTopR', 'capeTop'] : []
  return {
    ...files,
    'retarget.json': {
      hang: { chest: ['shoulderL', 'shoulderR', 'head', ...tops], head: ['headTop'] },
      ...(standsStraight(joints, legLength) ? { style: { ...motion.style, straightLegs: true } } : motion)
    }
  }
}
