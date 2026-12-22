import type { ViewName } from '../formats/skin.ts'
import { layerOf } from './cut.ts'
import type { Bone, Owned } from './cut.ts'
import { okLab } from './palette.ts'
import type { Point } from './points.ts'

export type Pixels = Map<string, number>
export type Filled = { name: string, own: Pixels, invented: Pixels }

type IsLine = (rgb: number | undefined) => boolean

const LINE_LIGHTNESS = 0.05
const LEAST_SEEN_SHARE = 0.5
const WHOLE = ['torso', 'head']

export const keyOf = (x: number, y: number): string => `${x},${y}`
export const pointOf = (key: string): Point => key.split(',').map(Number) as Point

function counterpartOf (name: string): string | undefined {
  if (name.endsWith('L')) return `${name.slice(0, -1)}R`
  return name.endsWith('R') ? `${name.slice(0, -1)}L` : undefined
}

function disc ([cx, cy]: Point, radius: number): Point[] {
  const reach = Math.ceil(radius)
  const side = Array.from({ length: 2 * reach + 1 }, (_, i) => i - reach)
  return side.flatMap(dy => side.map((dx): Point => [Math.round(cx) + dx, Math.round(cy) + dy]))
    .filter(([x, y]) => Math.hypot(x - cx, y - cy) <= radius)
}

function rowSpans (own: Pixels): Point[] {
  const rows = new Map<number, [number, number]>()
  for (const key of own.keys()) {
    const [x, y] = pointOf(key)
    const [from, to] = rows.get(y) ?? [x, x]
    rows.set(y, [Math.min(from, x), Math.max(to, x)])
  }
  return [...rows].flatMap(([y, [from, to]]) => Array.from({ length: to - from + 1 }, (_, i): Point => [from + i, y]))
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

export function lineOf (outline: number): IsLine {
  const darkest = okLab(outline)[0] + LINE_LIGHTNESS
  return rgb => rgb !== undefined && okLab(rgb)[0] <= darkest
}

export function fillHidden (
  owned: Owned, colours: Pixels, bones: Bone[], view: ViewName, keys: string[], outline: number
): Filled[] {
  const isLine = lineOf(outline)
  const above = new Map<string, number>()
  for (const [name, pixels] of owned) for (const at of pixels) above.set(keys[at], layerOf(name, view))
  const ownOf = (name: string): Pixels => {
    return new Map([...owned.get(name) ?? []].map(at => [keys[at], colours.get(keys[at]) as number]))
  }
  return bones.map(({ name, a, b, width }) => {
    const own = ownOf(name)
    const layer = layerOf(name, view)
    const isCovered = (key: string): boolean => !own.has(key) && (above.get(key) ?? -Infinity) > layer
    const invented: Pixels = new Map()
    const other = bones.find(bone => bone.name === counterpartOf(name))
    const copied = other === undefined ? new Map() : ownOf(other.name)
    if (other !== undefined && own.size < LEAST_SEEN_SHARE * copied.size) {
      for (const [key, rgb] of copied) {
        const [x, y] = pointOf(key)
        const to = keyOf(x + Math.round(a[0] - other.a[0]), y + Math.round(a[1] - other.a[1]))
        if (isCovered(to)) invented.set(to, rgb)
      }
    }
    if (own.size === 0) return { name, own, invented }
    const inside = insideOf(own, isLine)
    const candidates = WHOLE.includes(name) ? rowSpans(own) : [...disc(a, width / 2), ...disc(b, width / 2)]
    for (const at of candidates) {
      const key = keyOf(...at)
      if (isCovered(key) && !invented.has(key)) invented.set(key, nearestColour(own, inside, at))
    }
    const colourAt = (key: string): number | undefined => own.get(key) ?? invented.get(key)
    const buried = [...invented].filter(([key, rgb]) => {
      return isLine(rgb) && besideOf(key).every(next => colourAt(next) !== undefined)
    })
    for (const [key] of buried) invented.set(key, nearestColour(own, inside, pointOf(key)))
    for (const key of [...own.keys(), ...invented.keys()]) {
      if (isLine(colourAt(key))) continue
      for (const next of besideOf(key)) if (isCovered(next) && !invented.has(next)) invented.set(next, outline)
    }
    return { name, own, invented }
  })
}
