import { getPixel, TRANSPARENT } from '../image.ts'
import type { Image } from '../image.ts'
import { reachedFrom } from './cut.ts'
import type { Owned } from './cut.ts'
import { okLab } from './palette.ts'

export type Cut = { image: Image, owned: Owned }
export type HeadColours = { hanging: Set<number>, onHead: Set<number> }
type IsLine = (rgb: number) => boolean

const HEAD = 'head'
const TORSO = 'torso'
const LIMB = /^(thigh|shin|foot|upperArm|forearm)[LR]$/
const LEAST_ON_HEAD = 3
const MOST_ON_LIMBS = 0.2
const MOST_OF_TORSO = 0.4
const MOST_WIDTH = 1.1
const SAME_TINT = 0.06
const SAME_LIGHT = 0.2
const LEAST_TOGETHER = 0.7

function colourAt (image: Image, at: number): number {
  return getPixel(image, at % image.width, Math.floor(at / image.width))
}

function isShadeOf (one: number, other: number): boolean {
  const [[light, a, b], [otherLight, c, d]] = [okLab(one), okLab(other)]
  return Math.hypot(a - c, b - d) <= SAME_TINT && Math.abs(light - otherLight) <= SAME_LIGHT
}

function besideAt (at: number, width: number): number[] {
  return [at - 1, at + 1, at - width, at + width]
}

function partOf ({ owned }: Cut, name: string): Set<number> {
  return owned.get(name) ?? new Set()
}

function countsOf (cuts: Cut[], isPart: (name: string) => boolean): Map<number, number> {
  const counts = new Map<number, number>()
  for (const { image, owned } of cuts) {
    for (const [name, pixels] of owned) {
      if (!isPart(name)) continue
      for (const at of pixels) counts.set(colourAt(image, at), (counts.get(colourAt(image, at)) ?? 0) + 1)
    }
  }
  return counts
}

function breadth (pixels: Iterable<number>, width: number): number {
  const columns = [...pixels].map(at => at % width)
  return Math.max(-1, ...columns) - Math.min(width, ...columns) + 1
}

function hangingIn (cut: Cut, { hanging, onHead }: HeadColours): Set<number> {
  const { image, image: { width } } = cut
  const [head, torso] = [partOf(cut, HEAD), partOf(cut, TORSO)]
  const seen = new Set<number>()
  return new Set([...torso].flatMap(start => {
    if (seen.has(start) || !onHead.has(colourAt(image, start))) return []
    if (!besideAt(start, width).some(next => head.has(next))) return []
    const piece = reachedFrom([start], width, at => torso.has(at) && hanging.has(colourAt(image, at)))
    for (const at of piece) seen.add(at)
    const isWide = breadth(piece, width) > MOST_WIDTH * breadth(head, width)
    return isWide || piece.length > MOST_OF_TORSO * torso.size ? [] : piece
  }))
}

function withoutSpread (cuts: Cut[], colours: HeadColours, torso: Map<number, number>): HeadColours {
  const moved = countsOf(cuts.map(cut => ({ ...cut, owned: new Map([[TORSO, hangingIn(cut, colours)]]) })), () => true)
  const isKept = (rgb: number): boolean => {
    return !moved.has(rgb) || (moved.get(rgb) ?? 0) >= LEAST_TOGETHER * (torso.get(rgb) ?? 0)
  }
  const [hanging, onHead] = [colours.hanging, colours.onHead].map(rgbs => new Set([...rgbs].filter(isKept)))
  const left = { hanging, onHead }
  return hanging.size === colours.hanging.size ? left : withoutSpread(cuts, left, torso)
}

export function headColours (cuts: Cut[], isLine: IsLine): HeadColours {
  const head = countsOf(cuts, name => name === HEAD)
  const torso = countsOf(cuts, name => name === TORSO)
  const limbs = countsOf(cuts, name => LIMB.test(name))
  const upper = [...torso.keys()].filter(rgb => {
    const [above, below] = [(torso.get(rgb) ?? 0) + (head.get(rgb) ?? 0), limbs.get(rgb) ?? 0]
    return !isLine(rgb) && below <= MOST_ON_LIMBS * (above + below)
  })
  const onHead = upper.filter(rgb => (head.get(rgb) ?? 0) >= LEAST_ON_HEAD)
  const hanging = upper.filter(rgb => onHead.some(own => isShadeOf(own, rgb)))
  return withoutSpread(cuts, { hanging: new Set(hanging), onHead: new Set(onHead) }, torso)
}

export function withHanging (cut: Cut, colours: HeadColours, isLine: IsLine): Owned {
  const { image, owned } = cut
  const [head, torso] = [partOf(cut, HEAD), partOf(cut, TORSO)]
  const piece = hangingIn(cut, colours)
  if (piece.size === 0) return owned
  const edge = [...torso].filter(at => {
    const beside = besideAt(at, image.width)
    return isLine(colourAt(image, at)) && beside.some(next => piece.has(next)) &&
      beside.some(next => colourAt(image, next) === TRANSPARENT) &&
      beside.every(next => piece.has(next) || !torso.has(next) || isLine(colourAt(image, next)))
  })
  const moved = new Set([...piece, ...edge])
  const left = new Set([...torso].filter(at => !moved.has(at)))
  return new Map([...owned, [HEAD, new Set([...head, ...moved])], [TORSO, left]])
}
