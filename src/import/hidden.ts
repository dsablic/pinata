import type { ViewName } from '../formats/skin.ts'
import { TRANSPARENT } from '../image.ts'
import { counterpart } from '../style/views.ts'
import { layerOf, line } from './cut.ts'
import type { Bone, Owned } from './cut.ts'
import { isItem } from './item.ts'
import { okLab } from './palette.ts'
import type { Point } from './points.ts'

export type Pixels = Map<string, number>
export type Filled = { name: string, own: Pixels, invented: Pixels }

type Filling = { donors: Record<string, Pixels>, fillsHollow: boolean }
type IsLine = (rgb: number | undefined) => boolean

const LINE_LIGHTNESS = 0.05
const LEAST_SEEN_SHARE = 0.5
const HOLLOW_SHARE = 0.25
const LEAST_COLOUR_SHARE = 0.15
const LIMB = /^(upperArm|forearm|thigh|shin)/
const WHOLE = ['torso', 'head']

export const keyOf = (x: number, y: number): string => `${x},${y}`
export const pointOf = (key: string): Point => key.split(',').map(Number) as Point

function disc ([cx, cy]: Point, radius: number): Point[] {
  const reach = Math.ceil(radius)
  const side = Array.from({ length: 2 * reach + 1 }, (_, i) => i - reach)
  return side.flatMap(dy => side.map((dx): Point => [Math.round(cx) + dx, Math.round(cy) + dy]))
    .filter(([x, y]) => Math.hypot(x - cx, y - cy) <= radius)
}

function spansOf (points: Point[]): Map<number, [number, number]> {
  const rows = new Map<number, [number, number]>()
  for (const [x, y] of points) {
    const [from, to] = rows.get(y) ?? [x, x]
    rows.set(y, [Math.min(from, x), Math.max(to, x)])
  }
  return rows
}

function rowSpans (points: Point[]): Point[] {
  return [...spansOf(points)].flatMap(([y, [from, to]]) => {
    return Array.from({ length: to - from + 1 }, (_, i): Point => [from + i, y])
  })
}

function isHollow (points: Point[], [a, b]: [Point, Point]): boolean {
  const spans = spansOf(points)
  const axis = line(a, b)
  const missed = axis.filter(([x, y]) => {
    const [from, to] = spans.get(y) ?? [Infinity, -Infinity]
    return x < from || x > to
  })
  return missed.length >= HOLLOW_SHARE * axis.length
}

function bulgeOf (points: Point[]): Point[] {
  const rows = [...spansOf(points)].sort(([a], [b]) => a - b)
  const reachAt = (y: number, side: 0 | 1): number => {
    const way = side === 0 ? -1 : 1
    const reaches = rows.flatMap(([above, spanAbove]) => above > y ? [] : rows.flatMap(([below, spanBelow]) => {
      if (below < y) return []
      const along = below === above ? 0 : (y - above) / (below - above)
      return [spanAbove[side] + along * (spanBelow[side] - spanAbove[side])]
    }))
    return Math.round(way * Math.max(...reaches.map(x => way * x)))
  }
  const [top, bottom] = [rows[0][0], rows[rows.length - 1][0]]
  return Array.from({ length: bottom - top + 1 }, (_, i) => top + i).flatMap(y => {
    const [from, to] = [reachAt(y, 0), reachAt(y, 1)]
    return Array.from({ length: to - from + 1 }, (_, i): Point => [from + i, y])
  })
}

function nearestColour (own: Pixels, inside: Point[], [x, y]: Point): number {
  let [best, least] = [0, Infinity]
  for (const [px, py] of inside) {
    const away = Math.hypot(px - x, py - y)
    if (away < least) [best, least] = [own.get(keyOf(px, py)) as number, away]
  }
  return best
}

export function besideOf (key: string): string[] {
  const [x, y] = pointOf(key)
  return [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dy]) => keyOf(x + dx, y + dy))
}

function insideOf (own: Pixels, isLine: IsLine): Point[] {
  const all = [...own.keys()].map(pointOf)
  const inner = all.filter(at => besideOf(keyOf(...at)).every(key => own.has(key)))
  const plain = all.filter(at => !isLine(own.get(keyOf(...at))))
  return [inner.filter(at => !isLine(own.get(keyOf(...at)))), plain, all].find(some => some.length > 0) ?? all
}

function mainlyOf (own: Pixels, inside: Point[]): Point[] {
  const colourOf = (at: Point): number => own.get(keyOf(...at)) as number
  const counts = new Map<number, number>()
  for (const at of inside) counts.set(colourOf(at), (counts.get(colourOf(at)) ?? 0) + 1)
  const main = inside.filter(at => counts.get(colourOf(at)) as number >= LEAST_COLOUR_SHARE * inside.length)
  return main.length > 0 ? main : inside
}

export function lineOf (outline: number): IsLine {
  const darkest = okLab(outline)[0] + LINE_LIGHTNESS
  return rgb => rgb !== undefined && okLab(rgb)[0] <= darkest
}

export function fillHidden (
  owned: Owned, colours: Pixels, bones: Bone[], view: ViewName, keys: string[], outline: number | undefined,
  { donors, fillsHollow }: Filling
): Filled[] {
  const isLine: IsLine = outline === undefined ? () => false : lineOf(outline)
  const above = new Map<string, number>()
  for (const [name, pixels] of owned) for (const at of pixels) above.set(keys[at], layerOf(name, view))
  const ownOf = (name: string): Pixels => {
    return new Map([...owned.get(name) ?? []].map(at => [keys[at], colours.get(keys[at]) as number]))
  }
  const fill = ({ name, a, b, width, area }: Bone, other?: Bone): Filled => {
    const own = ownOf(name)
    const layer = layerOf(name, view)
    const isEmpty = (key: string): boolean => (colours.get(key) ?? TRANSPARENT) === TRANSPARENT
    const isCovered = (key: string): boolean => !own.has(key) && (above.get(key) ?? -Infinity) > layer
    const invented: Pixels = new Map()
    const borrowed: Pixels = new Map()
    if (other !== undefined) {
      const whole = fill(other)
      for (const [key, rgb] of [...whole.own, ...whole.invented]) {
        const [x, y] = pointOf(key)
        const to = keyOf(x + Math.round(a[0] - other.a[0]), y + Math.round(a[1] - other.a[1]))
        if (isCovered(to)) invented.set(to, rgb)
      }
    }
    const closeEdge = (): void => {
      if (outline === undefined) return
      for (const key of invented.keys()) if (besideOf(key).some(isEmpty)) invented.set(key, outline)
    }
    const donor = donors[name]
    if (donor !== undefined && own.size < LEAST_SEEN_SHARE * donor.size) {
      for (const [key, rgb] of donor) if (isCovered(key)) invented.set(key, rgb)
    }
    if (own.size === 0) {
      closeEdge()
      return { name, own, invented }
    }
    const inside = LIMB.test(name) ? mainlyOf(own, insideOf(own, isLine)) : insideOf(own, isLine)
    const around = area ?? [...disc(a, width / 2), ...disc(b, width / 2)]
    const seen = [...own.keys()].map(pointOf)
    const isOpen = fillsHollow && name === 'torso' && isHollow([...seen, ...[...invented.keys()].map(pointOf)], [a, b])
    const body = isOpen ? bulgeOf([...seen, ...disc(a, width / 2)]) : rowSpans(seen)
    const candidates = WHOLE.includes(name) ? body : around
    for (const at of candidates) {
      const key = keyOf(...at)
      const isFree = isItem(name) ? !own.has(key) : isCovered(key)
      if (isFree && !invented.has(key)) invented.set(key, nearestColour(own, inside, at))
    }
    const colourAt = (key: string): number | undefined => own.get(key) ?? invented.get(key)
    const bone = line(a, b)
    const bare = bone.filter(at => colourAt(keyOf(...at)) === undefined)
    if (LIMB.test(name) && bare.length >= HOLLOW_SHARE * bone.length) {
      for (const at of bare.flatMap(middle => disc(middle, width / 3))) {
        const key = keyOf(...at)
        if (colourAt(key) === undefined && !isEmpty(key)) borrowed.set(key, colours.get(key) as number)
      }
    }
    const buried = [...invented].filter(([key, rgb]) => {
      return isLine(rgb) && besideOf(key).every(next => colourAt(next) !== undefined)
    })
    for (const [key] of buried) invented.set(key, nearestColour(own, inside, pointOf(key)))
    closeEdge()
    if (outline === undefined) return { name, own, invented: new Map([...invented, ...borrowed]) }
    for (const key of [...own.keys(), ...invented.keys()]) {
      if (isLine(colourAt(key))) continue
      for (const next of besideOf(key)) if (isCovered(next) && !invented.has(next)) invented.set(next, outline)
    }
    return { name, own, invented: new Map([...invented, ...borrowed]) }
  }
  const seen = (name: string): number => owned.get(name)?.size ?? 0
  return bones.map(bone => {
    const other = isItem(bone.name) ? undefined : bones.find(({ name }) => name === counterpart(bone.name))
    const isLittleSeen = other !== undefined && seen(bone.name) < LEAST_SEEN_SHARE * seen(other.name)
    return fill(bone, isLittleSeen ? other : undefined)
  })
}
