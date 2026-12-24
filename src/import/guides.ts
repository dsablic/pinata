import { TRANSPARENT_CHAR } from '../formats/skin.ts'
import type { SkinPart, ViewName } from '../formats/skin.ts'
import { bodyOf } from './cape.ts'
import { isItem, ITEM_JOINTS } from './item.ts'
import { createImage, setPixel } from '../image.ts'
import type { Image } from '../image.ts'
import { counterpart } from '../style/views.ts'
import { bonesOf, layerOf } from './cut.ts'
import type { Bone } from './cut.ts'
import { facingOf, yawOf } from './fit.ts'
import { besideOf, keyOf, lineOf, pointOf } from './hidden.ts'
import type { Point } from './points.ts'

export type GuideSource = {
  view: ViewName
  parts: Record<string, SkinPart>
  joints: Record<string, Point>
  colours: Map<string, number>
}
export type GuideBody = {
  joints: Record<string, Point>
  widths: Record<string, number>
  source: GuideSource
  outline?: number
}
export type Guide = { image: Image, points: Record<string, Point> }

type Pixel = { at: Point, rgb: number }
type Shape = Map<string, number>

const TORSO_DEPTH = 0.65
const MARGIN = 6
const TOE_SHARE = 0.09
const NECK_SHARE = 0.4
const FLAT: ViewName[] = ['front', 'back']
const LIMBS = [['torso'], ['head'], ...['L', 'R'].flatMap(side => {
  return [['foot', 'shin', 'thigh'], ['upperArm', 'forearm']].map(names => names.map(name => `${name}${side}`))
})]

function breadthIn (view: ViewName): number {
  return Math.hypot(Math.cos(yawOf(view)), TORSO_DEPTH * Math.sin(yawOf(view)))
}

function pixelsOf ({ rows = [], pivotA = [0, 0] }: SkinPart, colours: Map<string, number>): Pixel[] {
  return rows.flatMap((row, y) => [...row].flatMap((key, x): Pixel[] => {
    const rgb = colours.get(key)
    return key === TRANSPARENT_CHAR || rgb === undefined ? [] : [{ at: [x - pivotA[0], y - pivotA[1]], rgb }]
  }))
}

function commonest (values: number[]): number {
  const counts = new Map<number, number>()
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
  return [...counts].reduce((best, one) => one[1] > best[1] ? one : best)[0]
}

type Bands = (step: number) => number

function bandsOf (pixels: Pixel[], outline: number | undefined, stepOf: (at: Point) => number): Bands {
  const isLine = outline === undefined ? () => false : lineOf(outline)
  const plain = pixels.filter(({ rgb }) => !isLine(rgb))
  const steps = new Map<number, number[]>()
  for (const { at, rgb } of plain.length > 0 ? plain : pixels) {
    const step = Math.round(stepOf(at))
    steps.set(step, [...steps.get(step) ?? [], rgb])
  }
  const bands = [...steps.keys()].map(step => {
    return { step, rgb: commonest([step, step - 1, step + 1].flatMap(near => steps.get(near) ?? [])) }
  })
  return step => bands.reduce((best, one) => Math.abs(one.step - step) < Math.abs(best.step - step) ? one : best).rgb
}

function wholeShape (pixels: Pixel[], [cx, cy]: Point, stretch: number, outline?: number): Shape {
  const rows = new Map<number, [number, number]>()
  for (const { at: [x, y] } of pixels) {
    const [from, to] = rows.get(y) ?? [x, x]
    rows.set(y, [Math.min(from, x), Math.max(to, x)])
  }
  const colourAt = bandsOf(pixels, outline, ([, y]) => y)
  const ends = (from: number, to: number): [number, number] => {
    const [a, b] = [Math.round(from * stretch), Math.round(to * stretch)]
    return [Math.min(a, b), Math.max(a, b)]
  }
  return new Map([...rows].flatMap(([y, [from, to]]) => {
    const [left, right] = ends(from, to)
    const columns = Array.from({ length: right - left + 1 }, (_, i) => cx + left + i)
    return columns.map((x): [string, number] => [keyOf(x, cy + y), colourAt(y)])
  }))
}

function limbShape ({ name, a, b, width }: Bone, part: SkinPart, pixels: Pixel[], outline?: number): Shape {
  const [pa, pb] = [part.pivotA ?? [0, 0], part.pivotB ?? part.pivotA ?? [0, 0]]
  const alongOf = ([dx, dy]: Point, [x, y]: Point): number => (x * dx + y * dy) / Math.max(1, dx * dx + dy * dy)
  const drawn: Point = [pb[0] - pa[0], pb[1] - pa[1]]
  const wanted: Point = [b[0] - a[0], b[1] - a[1]]
  const length = Math.max(1, Math.hypot(...drawn))
  const colourAt = bandsOf(pixels, outline, at => length * alongOf(drawn, at))
  const reach = Math.ceil(width / 2)
  const [left, right] = [Math.min(a[0], b[0]) - reach, Math.max(a[0], b[0]) + reach]
  const [top, bottom] = [Math.min(a[1], b[1]) - reach, Math.max(a[1], b[1]) + reach]
  const shape: Shape = new Map()
  for (let y = top; y <= bottom; y++) {
    for (let x = left; x <= right; x++) {
      const along = alongOf(wanted, [x - a[0], y - a[1]])
      const on = Math.min(1, Math.max(0, along))
      const away = Math.hypot(x - a[0] - on * wanted[0], y - a[1] - on * wanted[1])
      if (away <= width / 2 && y < 0) shape.set(keyOf(x, y), colourAt(length * along))
    }
  }
  if (name.startsWith('foot')) {
    for (const [key, rgb] of [...shape]) {
      const [x, y] = pointOf(key)
      for (let below = y; below < 0; below++) if (!shape.has(keyOf(x, below))) shape.set(keyOf(x, below), rgb)
    }
  }
  return shape
}

function edged (shape: Shape, outline?: number): Shape {
  if (outline === undefined) return shape
  return new Map([...shape].map(([key, rgb]) => [key, besideOf(key).every(next => shape.has(next)) ? rgb : outline]))
}

function mirrored (joints: Record<string, Point>): Record<string, Point> {
  return Object.fromEntries(Object.entries(joints).map(([joint, [x, y]]) => [joint, [-x, y]]))
}

function besideShown (name: string, shown: Record<string, Pixel[]>): string {
  const limb = LIMBS.find(names => names.includes(name)) ?? []
  const near = [counterpart(name), ...limb, ...limb.map(counterpart), 'torso', 'head']
  return [name, ...near].find(other => (shown[other] ?? []).length > 0) ?? name
}

function neckShape (from: Point, to: Point, head: Pixel[], width: number, outline?: number): Shape {
  const rgb = bandsOf(head, outline, ([, y]) => y)(0)
  const bone = { name: 'neck', a: from, b: to, width: NECK_SHARE * width }
  return limbShape(bone, {}, [{ at: [0, 0], rgb }])
}

export function onDrawn (painted: Point[], at: Point): Point {
  const away = ([x, y]: Point): number => Math.max(Math.abs(x - at[0]), Math.abs(y - at[1]))
  const near = painted.reduce((best, one) => away(one) < away(best) ? one : best)
  return away(near) <= 1 ? at : near
}

export function guideOf (view: ViewName, { joints, widths, source, outline }: GuideBody): Guide {
  const opposite = [source.view, view].sort().join() === 'back,front'
  const across = facingOf(source.view) * facingOf(view) === -1 && [source.view, view].some(name => FLAT.includes(name))
  const stretch = (across ? -1 : 1) * breadthIn(view) / breadthIn(source.view)
  const highestToe = -1 - Math.floor(TOE_SHARE * -joints.headTop[1])
  const standing = (joint: string, [x, y]: Point): Point => {
    return [x, Math.min(-1, joint.startsWith('toe') ? Math.max(y, highestToe) : y)]
  }
  const flip = opposite || across ? -1 : 1
  const placed = Object.fromEntries(Object.entries(opposite ? mirrored(source.joints) : joints).map(([joint, at]) => {
    return [joint, standing(joint, at)]
  }))
  for (const joint of ITEM_JOINTS.filter(joint => source.joints[joint] !== undefined)) {
    const hand = `hand${joint.slice(-1)}`
    const [dx, dy] = [0, 1].map(k => source.joints[joint][k] - source.joints[hand][k])
    placed[joint] = [placed[hand][0] + flip * dx, placed[hand][1] + dy]
  }
  const bones = bonesOf(bodyOf(placed).parts, placed, widths)
  const shown = Object.fromEntries(Object.entries(source.parts).map(([name, part]) => {
    return [name, pixelsOf(part, source.colours)]
  }))
  const kept = (name: string): boolean => opposite && name !== 'head' && shown[name].length > 0
  const shapeOf = (name: string): Shape => {
    const bone = bones.find(own => own.name === name) as Bone
    const from = besideShown(name, shown)
    const [pixels, [cx, cy]] = [shown[from], bone.a]
    if (isItem(name) && from !== name) return new Map()
    if (isItem(name)) return new Map(pixels.map(({ at: [x, y], rgb }) => [keyOf(cx + flip * x, cy + y), rgb]))
    if (kept(name)) return new Map(pixels.map(({ at: [x, y], rgb }) => [keyOf(cx - x, cy + y), rgb]))
    if (name === 'torso' && from === name) return wholeShape(pixels, bone.a, stretch, outline)
    if (name === 'head' && from === name) {
      const rise = source.joints.head[1] - source.joints.headTop[1]
      return wholeShape(pixels, [cx, placed.headTop[1] + rise], Math.sign(stretch), outline)
    }
    return limbShape(bone, source.parts[from], pixels, outline)
  }
  const nearest = (names: string[]): number => Math.max(...names.map(name => layerOf(name, view)))
  const neck = neckShape(placed.chest, placed.head, shown[besideShown('head', shown)], widths.head, outline)
  const items = bones.map(({ name }) => name).filter(isItem).map(name => [name])
  const painted: Shape = new Map([
    ...edged(neck, outline),
    ...[...LIMBS, ...items].sort((a, b) => nearest(a) - nearest(b)).flatMap(names => {
      const shape: Shape = new Map(names.flatMap(name => [...shapeOf(name)]))
      return [...kept(names[0]) || isItem(names[0]) ? shape : edged(shape, outline)]
    })
  ])
  const at = [...painted.keys()].map(pointOf)
  const [left, top] = [0, 1].map(k => Math.min(...at.map(p => p[k])) - MARGIN)
  const [right, bottom] = [0, 1].map(k => Math.max(...at.map(p => p[k])) + MARGIN)
  const image = createImage(right - left + 1, bottom - top + 1)
  for (const [key, rgb] of painted) {
    const [x, y] = pointOf(key)
    setPixel(image, x - left, y - top, rgb)
  }
  const shape = [...painted.keys()].map(pointOf)
  const points = Object.fromEntries(Object.entries(placed).map(([joint, joined]): [string, Point] => {
    const [x, y] = onDrawn(shape, joined)
    return [joint, [x - left, y - top]]
  }))
  return { image, points }
}
