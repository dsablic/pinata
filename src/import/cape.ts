import type { Part } from '../formats/mannequin.ts'
import type { ViewName } from '../formats/skin.ts'
import { biped } from '../formats/starter.ts'
import type { Body, StarterFiles } from '../formats/starter.ts'
import { getPixel, TRANSPARENT } from '../image.ts'
import type { Image } from '../image.ts'
import type { Vec3 } from '../math/vec.ts'
import { length, sub } from '../math/vec.ts'
import { bonesOf, line } from './cut.ts'
import type { Bone } from './cut.ts'
import { lineOf } from './hidden.ts'
import { okLab } from './palette.ts'
import type { Point } from './points.ts'

export const CAPE_JOINTS = ['capeTopL', 'capeTopR', 'capeHemL', 'capeHemR']
export const CAPE = 'cape'

const START: Record<string, Vec3> = {
  capeTopL: [0.14, 0.95, -0.15],
  capeTopR: [-0.14, 0.95, -0.15],
  capeHemL: [0.17, 0.25, -0.2],
  capeHemR: [-0.17, 0.25, -0.2]
}
export type CapeLook = { colours: number[], body: number[], outline: number }

const LEAST_SHARE = 0.08
const LEAST_WORN = 0.01
const LIGHT_WEIGHT = 0.3
const MOST_HUE_GAP = 0.05
const MOST_LIGHT_GAP = 0.25
const MARGIN_SHARE = 0.12
const SPREAD_PX = 2
const RADIUS = 0.03
const CLEARANCE = 0.04
const DRAG = 0.002
const THIN = { shape: 'capsule', radiusA: 0, radiusB: 0, material: '' } as const
const HANDS = ['L', 'R'].map((side): Part => ({ ...THIN, name: `hand${side}`, a: `wrist${side}`, b: `hand${side}` }))
const GRID = { columns: 5, rows: 7 }

type Points = Record<string, Point>

export function hasCape (points: Record<string, unknown>[]): boolean {
  return points.some(marked => CAPE_JOINTS.some(joint => marked[joint] !== undefined))
}

export function bodyOf (joints: Record<string, unknown>): Body {
  const body = biped()
  if (!hasCape([joints])) return body
  const sized = { radiusA: RADIUS, radiusB: RADIUS, material: 'body', allowThin: true }
  const cape: Part = { name: CAPE, shape: 'capsule', a: 'capeTop', b: 'capeHem', ...sized }
  return {
    ...body,
    joints: { ...body.joints, ...START },
    parts: [...body.parts, cape],
    upperBody: [...body.upperBody, ...CAPE_JOINTS, 'capeTop', 'capeHem']
  }
}

function middleOf ([ax, ay]: Point, [bx, by]: Point): Point {
  return [Math.round((ax + bx) / 2), Math.round((ay + by) / 2)]
}

export function capeColours (image: Image, points: Points, view: ViewName, outline: number): number[] {
  const isLine = lineOf(outline)
  const colourAt = ([x, y]: Point): number[] => {
    const rgb = getPixel(image, x, y)
    return rgb === TRANSPARENT || isLine(rgb) ? [] : [rgb]
  }
  const [topL, topR, hemL, hemR] = CAPE_JOINTS.map(joint => points[joint])
  const atHem = [hemL, hemR].filter(at => at !== undefined).flatMap(colourAt)
  if (view !== 'back' || [topL, topR, hemL, hemR].includes(undefined as never)) return atHem
  const ways: [Point, Point][] = [[topL, hemL], [topR, hemR], [middleOf(topL, topR), middleOf(hemL, hemR)]]
  const seen = ways.flatMap(([a, b]) => line(a, b).flatMap(colourAt))
  return commonIn(seen)
}

function commonIn (seen: number[], share = LEAST_SHARE): number[] {
  return [...new Set(seen)].filter(rgb => seen.filter(one => one === rgb).length >= share * seen.length)
}

export function bodyColours (image: Image, points: Points, outline: number): number[] {
  const isLine = lineOf(outline)
  const bones = bonesOf([...biped().parts, ...HANDS], points, {})
  return bones.flatMap(({ a, b }) => line(a, b)).flatMap(([x, y]) => {
    const rgb = getPixel(image, x, y)
    return rgb === TRANSPARENT || isLine(rgb) ? [] : [rgb]
  })
}

function isLike (rgb: number, colours: number[]): boolean {
  const [l, a, b] = okLab(rgb)
  return colours.some(colour => {
    const [light, green, blue] = okLab(colour)
    return Math.hypot(a - green, b - blue) <= MOST_HUE_GAP && Math.abs(l - light) <= MOST_LIGHT_GAP
  })
}

function gapTo (rgb: number, colours: number[]): number {
  const [l, a, b] = okLab(rgb)
  return Math.min(...colours.map(colour => {
    const [light, green, blue] = okLab(colour)
    return Math.hypot(LIGHT_WEIGHT * (light - l), green - a, blue - b)
  }))
}

function areaOf (points: Points, margin: number): Point[] {
  const [topL, topR, hemL, hemR] = CAPE_JOINTS.map(joint => points[joint])
  const [top, bottom] = [Math.min(topL[1], topR[1]), Math.max(hemL[1], hemR[1])]
  return Array.from({ length: bottom - top + 1 + margin }, (_, i) => top + i).flatMap(y => {
    const xs = [[topL, hemL], [topR, hemR]].map(([a, b]) => {
      const along = Math.max(0, Math.min(1, (y - a[1]) / Math.max(1, b[1] - a[1])))
      return a[0] + along * (b[0] - a[0])
    })
    const [from, to] = [Math.round(Math.min(...xs)) - margin, Math.round(Math.max(...xs)) + margin]
    return Array.from({ length: to - from + 1 }, (_, k): Point => [from + k, y])
  })
}

export function withCape (
  bones: Bone[], image: Image, points: Points, view: ViewName, { colours, body: own, outline }: CapeLook, tall: number
): Bone[] {
  const isLine = lineOf(outline)
  const cape = bones.find(({ name }) => name === CAPE)
  if (cape === undefined) return bones
  const common = commonIn(own)
  const worn = commonIn(own, LEAST_WORN)
  const isBehind = view === 'back' || view === 'backSide'
  const seeds = areaOf(points, Math.round(MARGIN_SHARE * tall)).filter(([x, y]) => {
    const rgb = getPixel(image, x, y)
    if (rgb === TRANSPARENT || isLine(rgb) || (!isBehind && common.includes(rgb))) return false
    return colours.includes(rgb) || (isLike(rgb, colours) && gapTo(rgb, colours) < gapTo(rgb, worn))
  })
  const drawn = { ...cape, width: SPREAD_PX, seeds, area: areaOf(points, 0) }
  const body = bones.filter(bone => bone !== cape)
  return isBehind ? [...body, drawn] : [drawn, ...body]
}

export function capeFiles (files: StarterFiles, joints: Record<string, Vec3>): StarterFiles {
  const materials = files['materials.json'] as object[]
  return {
    ...files,
    'materials.json': materials.map(material => ({ ...material, drag: DRAG })),
    'motion.json': { ...files['motion.json'] as object, ...capeMotion(joints) }
  }
}

function capeMotion (joints: Record<string, Vec3>): Record<string, unknown> {
  return {
    bind: ['capeHem'],
    exclude: [CAPE],
    cape: {
      anchorLeft: 'capeTopL',
      anchorRight: 'capeTopR',
      ...GRID,
      length: Math.round(1000 * length(sub(joints.capeHem, joints.capeTop))) / 1000,
      material: 'cloth'
    }
  }
}

export function withMiddles<T extends number[]> (
  joints: Record<string, T>, rounded = (v: number): number => v
): Record<string, T> {
  const middles = ['capeTop', 'capeHem'].flatMap((name): [string, T][] => {
    const [left, right] = [joints[`${name}L`], joints[`${name}R`]]
    if (left === undefined || right === undefined) return []
    return [[name, left.map((v, k) => rounded((v + right[k]) / 2)) as T]]
  })
  return { ...joints, ...Object.fromEntries(middles) }
}

export function behindBody (joints: Record<string, Vec3>, torso: number): Record<string, Vec3> {
  const furthest = joints.chest[2] - torso - CLEARANCE
  return Object.fromEntries(Object.entries(joints).map(([joint, [x, y, z]]): [string, Vec3] => {
    return [joint, joint.startsWith(CAPE) ? [x, y, Math.min(z, furthest)] : [x, y, z]]
  }))
}
