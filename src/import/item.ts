import type { Part } from '../formats/mannequin.ts'
import type { Body } from '../formats/starter.ts'
import { getPixel } from '../image.ts'
import type { Image } from '../image.ts'
import { TRANSPARENT_CHAR } from '../formats/skin.ts'
import type { SkinPart } from '../formats/skin.ts'
import { add, cross, normalize, scale, sub } from '../math/vec.ts'
import type { Vec3 } from '../math/vec.ts'
import type { Camera } from '../raster/camera.ts'
import { turnToLocal } from '../world/yaw.ts'
import { cutParts, line } from './cut.ts'
import type { Bone } from './cut.ts'
import type { Point } from './points.ts'
import type { Arm } from './swing.ts'

const ARMS: Arm[] = ['L', 'R']
export const ITEM_JOINTS = ['itemTip', 'itemEnd'].flatMap(joint => ARMS.map(arm => `${joint}${arm}`))

const REACH: Vec3 = [0, 0, 0.4]
const RADIUS = 0.03
const GRIP_SHARE = 0.04
const WIDTH_SHARE = 0.12
const LEAST_RATIO = 1

export const EDGE_JOINT = 'itemEdge'
const LEAST_LEAN = 0.5
const LEAST_EDGE_SHARE = 0.15

export const isItem = (part: string): boolean => /^item[LR]$/.test(part)

export function holdingArms (points: Record<string, unknown>[]): Arm[] {
  return ARMS.filter(arm => points.some(marked => marked[`itemTip${arm}`] !== undefined))
}

export function withItems (body: Body, joints: Record<string, unknown>): Body {
  return holdingArms([joints]).reduce((held, arm) => {
    const [hand, tip, end, edge] = ['hand', 'itemTip', 'itemEnd', EDGE_JOINT].map(joint => `${joint}${arm}`)
    const carried = [tip, ...[end, edge].filter(joint => joints[joint] !== undefined)]
    const at = (sign: number): Vec3 => held.joints[hand].map((v, k) => v + sign * REACH[k]) as Vec3
    const sized = { radiusA: RADIUS, radiusB: RADIUS, material: 'body', allowThin: true }
    const item: Part = { name: `item${arm}`, shape: 'capsule', a: hand, b: tip, ...sized }
    return {
      ...held,
      joints: { ...held.joints, [tip]: at(1), ...(joints[end] === undefined ? {} : { [end]: at(-1) }) },
      parts: [...held.parts, item],
      arms: held.arms.map(one => one.tag === arm ? { ...one, carried } : one)
    }
  }, body)
}

type Seen = { yaw: number, parts: Record<string, SkinPart> }
type Lean = { along: number, left: number }

function leanOf ({ rows = [], pivotA, pivotB }: SkinPart): Lean | undefined {
  if (pivotA === undefined || pivotB === undefined) return undefined
  const [dx, dy] = [pivotB[0] - pivotA[0], pivotB[1] - pivotA[1]]
  const span = Math.hypot(dx, dy)
  if (span < 1) return undefined
  const cells = rows.flatMap((row, y) => [...row].flatMap((key, x) => {
    if (key === TRANSPARENT_CHAR) return []
    const [right, down] = [x - pivotA[0], y - pivotA[1]]
    return [{ along: (right * dx + down * dy) / span / span, left: (right * dy - down * dx) / span }]
  }))
  const [most, least] = [Math.max(0, ...cells.map(c => c.left)), Math.min(0, ...cells.map(c => c.left))]
  const [far, near] = most > -least ? [most, -least] : [least, most]
  const lean = Math.abs(far) - near
  if (lean < LEAST_LEAN * Math.abs(far) || lean < LEAST_EDGE_SHARE * span) return undefined
  const beyond = cells.filter(({ left }) => left * Math.sign(far) > Math.abs(far) / 2)
  return { along: beyond.reduce((sum, c) => sum + c.along, 0) / beyond.length, left: far }
}

export function withEdges (joints: Record<string, Vec3>, cuts: Seen[], camera: Camera): Record<string, Vec3> {
  const edges = holdingArms([joints]).flatMap((arm): [string, Vec3][] => {
    const leans = cuts.flatMap(({ yaw, parts }) => {
      const lean = parts[`item${arm}`] === undefined ? undefined : leanOf(parts[`item${arm}`])
      return lean === undefined ? [] : [{ ...lean, yaw }]
    })
    if (leans.length === 0) return []
    const { along, left, yaw } = leans.reduce((most, one) => Math.abs(one.left) > Math.abs(most.left) ? one : most)
    const hand = joints[`hand${arm}`]
    const haft = sub(joints[`itemTip${arm}`], hand)
    const toLeft = normalize(cross(turnToLocal(scale(camera.forward, -1), yaw), haft))
    return [[`${EDGE_JOINT}${arm}`, add(hand, add(scale(haft, along), scale(toLeft, left / camera.pixelsPerUnit)))]]
  })
  return { ...joints, ...Object.fromEntries(edges) }
}

export type ItemColours = Record<string, number[]>
type Shown = { image: Image, bones: Bone[] }

function shareIn (seen: number[]): (rgb: number) => number {
  const counts = new Map<number, number>()
  for (const rgb of seen) counts.set(rgb, (counts.get(rgb) ?? 0) + 1)
  return rgb => (counts.get(rgb) ?? 0) / Math.max(1, seen.length)
}

export function itemColours (shown: Shown[], arms: Arm[]): ItemColours {
  const cuts = shown.map(({ image, bones }) => ({ image, owned: [...cutParts(image, bones)] }))
  const coloursOf = (isWanted: (name: string) => boolean): number[] => cuts.flatMap(({ image, owned }) => {
    const pixels = owned.filter(([name]) => isWanted(name)).flatMap(([, cut]) => [...cut])
    return pixels.map(at => getPixel(image, at % image.width, Math.floor(at / image.width)))
  })
  const onBody = shareIn(coloursOf(name => !isItem(name)))
  return Object.fromEntries(arms.map(arm => {
    const seen = coloursOf(name => name === `item${arm}`)
    const onItem = shareIn(seen)
    return [`item${arm}`, [...new Set(seen)].filter(rgb => onItem(rgb) > LEAST_RATIO * onBody(rgb))]
  }))
}

export function withItemSeeds (
  bones: Bone[], points: Record<string, Point>, tall: number, colours: ItemColours = {}
): Bone[] {
  const holding = holdingArms([points])
  return bones.map(bone => {
    const arm = holding.find(arm => bone.name === `forearm${arm}`)
    if (arm !== undefined) return { ...bone, seeds: [...line(bone.a, bone.b), ...line(bone.b, points[`hand${arm}`])] }
    if (!isItem(bone.name)) return bone
    const end = points[`itemEnd${bone.name.slice(-1)}`]
    const beyond = [bone.b, ...(end === undefined ? [] : [end])].flatMap(tip => line(bone.a, tip))
    const isHeld = ([x, y]: Point): boolean => Math.hypot(x - bone.a[0], y - bone.a[1]) <= GRIP_SHARE * tall
    const [seeds, grip] = [beyond.filter(at => !isHeld(at)), beyond.filter(isHeld)]
    return { ...bone, width: WIDTH_SHARE * tall, seeds, colours: colours[bone.name], area: grip, over: true }
  })
}
