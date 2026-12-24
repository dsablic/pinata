import type { Part } from '../formats/mannequin.ts'
import type { Body } from '../formats/starter.ts'
import { getPixel } from '../image.ts'
import type { Image } from '../image.ts'
import type { Vec3 } from '../math/vec.ts'
import { cutParts, line } from './cut.ts'
import type { Bone } from './cut.ts'
import type { Point } from './points.ts'
import type { Arm } from './swing.ts'

const ARMS: Arm[] = ['L', 'R']
export const ITEM_JOINTS = ['itemTip', 'itemEnd'].flatMap(joint => ARMS.map(arm => `${joint}${arm}`))

const REACH: Vec3 = [0, 0, 0.4]
const RADIUS = 0.03
const GRIP_SHARE = 0.04
const CROSSED_SHARE = 0.3
const BESIDE_PX = 3
const WIDTH_SHARE = 0.12
const LEAST_RATIO = 1

export const isItem = (part: string): boolean => /^item[LR]$/.test(part)

export function holdingArms (points: Record<string, unknown>[]): Arm[] {
  return ARMS.filter(arm => points.some(marked => marked[`itemTip${arm}`] !== undefined))
}

export function withItems (body: Body, joints: Record<string, unknown>): Body {
  return holdingArms([joints]).reduce((held, arm) => {
    const [hand, tip, end] = ['hand', 'itemTip', 'itemEnd'].map(joint => `${joint}${arm}`)
    const carried = joints[end] === undefined ? [tip] : [tip, end]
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

function besideItem (bone: Bone, taken: Set<string>): Bone {
  const own = line(bone.a, bone.b)
  if (own.filter(at => taken.has(String(at))).length < CROSSED_SHARE * own.length) return bone
  const beside = [-BESIDE_PX, BESIDE_PX].flatMap(dx => own.map(([x, y]): Point => [x + dx, y]))
  return { ...bone, seeds: [...own, ...beside].filter(at => !taken.has(String(at))) }
}

export function withItemSeeds (
  bones: Bone[], points: Record<string, Point>, tall: number, colours: ItemColours = {}
): Bone[] {
  const holding = holdingArms([points])
  const held = bones.map(bone => {
    const arm = holding.find(arm => bone.name === `forearm${arm}`)
    if (arm !== undefined) return { ...bone, seeds: [...line(bone.a, bone.b), ...line(bone.b, points[`hand${arm}`])] }
    if (!isItem(bone.name)) return bone
    const end = points[`itemEnd${bone.name.slice(-1)}`]
    const beyond = [bone.b, ...(end === undefined ? [] : [end])].flatMap(tip => line(bone.a, tip))
    const isHeld = ([x, y]: Point): boolean => Math.hypot(x - bone.a[0], y - bone.a[1]) <= GRIP_SHARE * tall
    const [seeds, grip] = [beyond.filter(at => !isHeld(at)), beyond.filter(isHeld)]
    return { ...bone, width: WIDTH_SHARE * tall, seeds, colours: colours[bone.name], area: grip }
  })
  const taken = new Set(held.flatMap(({ name, seeds = [] }) => isItem(name) ? seeds.map(String) : []))
  return held.map(bone => bone.seeds === undefined ? besideItem(bone, taken) : bone)
}
