import { MAX_SPRITE_SIZE } from '../formats/skin.ts'
import { createImage, getPixel, neighbours4, neighbours8, setPixel, TRANSPARENT } from '../image.ts'
import type { Image } from '../image.ts'
import { regionsOf } from './figures.ts'
import { coloursIn, okLab, paletteOf } from './palette.ts'
import { packed, unpacked } from './samples.ts'
import type { Rgb } from './samples.ts'

export type Lost = { at: [number, number], rgb: number }
export type Converted = { image: Image, origin: [number, number], scale: number, lost: Lost[] }
export type Figure = { image: Image, ground: number, tall: number }

type Lab = [number, number, number]
type Votes = Map<number, number>

const LEAST_COVER = 0.5
const ROUNDING = 1e-6
const CONTRAST_PULL = 3
export const HUE_WEIGHT = 3
export const LINE_LIGHTNESS = 0.4
const LINED_SHARE = 0.7
const OUTLINE_DEPTH = 0.45
const SOURCE_NOISE = 6
const LEAST_FEATURE = 0.35
const MOST_FEATURE = 6
const FEATURE_THICKNESS = 0.15
const FEATURE_CONTRAST = 0.12
const SEEN_WITHIN = 0.5
const OWN_SHARE = 0.5
const FRINGE_SHARE = 0.004
const MOST_EXACT = 4096
const GROUP_MASK = 0xf8f8f8

function apart (a: Lab, b: Lab): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

function lightnessOf (rgb: number): number {
  return okLab(rgb)[0]
}

export function recoloured (image: Image, nearest: (rgb: number) => number): Image {
  const out = createImage(image.width, image.height)
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const rgb = getPixel(image, x, y)
      if (rgb !== TRANSPARENT) setPixel(out, x, y, nearest(rgb))
    }
  }
  return out
}

function edgeCells (image: Image): [number, number][] {
  return Array.from({ length: image.width * image.height }, (_, i): [number, number] => {
    return [i % image.width, Math.floor(i / image.width)]
  }).filter(([x, y]) => {
    return getPixel(image, x, y) !== TRANSPARENT && neighbours4(image, x, y).includes(TRANSPARENT)
  })
}

function darkestNear (image: Image, [cx, cy]: [number, number], reach: number): number {
  let darkest = 0xffffff
  for (let y = cy - reach; y <= cy + reach; y++) {
    for (let x = cx - reach; x <= cx + reach; x++) {
      const rgb = getPixel(image, x, y)
      if (rgb !== TRANSPARENT && lightnessOf(rgb) < lightnessOf(darkest)) darkest = rgb
    }
  }
  return darkest
}

function ownOutline (figures: Figure[]): number | undefined {
  const near = figures.flatMap(({ image, tall }) => {
    const reach = Math.max(1, Math.round(FRINGE_SHARE * tall))
    return edgeCells(image).map(at => darkestNear(image, at, reach))
  })
  const dark = near.filter(rgb => lightnessOf(rgb) <= LINE_LIGHTNESS)
  if (dark.length < LINED_SHARE * near.length) return undefined
  return [...countsOf(dark)].reduce((best, one) => one[1] > best[1] ? one : best)[0]
}

function withEdge (image: Image, outline: number): Image {
  const out = createImage(image.width, image.height)
  out.data.set(image.data)
  for (const [x, y] of edgeCells(image)) setPixel(out, x, y, outline)
  return out
}

function votesIn (image: Image, x0: number, y0: number, scale: number): { votes: Votes, cover: number } {
  const votes: Votes = new Map()
  let [drawn, all] = [0, 0]
  for (let y = Math.round(y0); y < Math.round(y0 + scale); y++) {
    for (let x = Math.round(x0); x < Math.round(x0 + scale); x++) {
      all++
      const rgb = getPixel(image, x, y)
      if (rgb === TRANSPARENT) continue
      drawn++
      votes.set(rgb, (votes.get(rgb) ?? 0) + 1)
    }
  }
  return { votes, cover: drawn / Math.max(1, all) }
}

function meanOf (all: Votes[]): Lab {
  const sum = [0, 0, 0, 0]
  for (const [rgb, count] of all.flatMap(votes => [...votes])) {
    okLab(rgb).forEach((v, k) => { sum[k] += v * count })
    sum[3] += count
  }
  return [0, 1, 2].map(k => sum[k] / Math.max(1, sum[3])) as Lab
}

function winnerOf (votes: Votes, around: Lab): number {
  const weigh = ([rgb, count]: [number, number]): number => count * (1 + CONTRAST_PULL * apart(okLab(rgb), around))
  return [...votes].reduce((best, one) => weigh(one) > weigh(best) ? one : best)[0]
}

function outlineRing (image: Image, outline: number): Image {
  const out = createImage(image.width, image.height)
  out.data.set(image.data)
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const beside = neighbours4(image, x, y).some(rgb => rgb !== TRANSPARENT)
      if (getPixel(image, x, y) === TRANSPARENT && beside) setPixel(out, x, y, outline)
    }
  }
  return out
}

function shrunk ({ image, ground, tall }: Figure, height: number, ring: number): Made {
  const scale = tall / (height - 2 * ring)
  let [left, right, top, bottom] = [image.width, 0, image.height, 0]
  for (let i = 0; i < image.width * image.height; i++) {
    const [x, y] = [i % image.width, Math.floor(i / image.width)]
    if (getPixel(image, x, y) === TRANSPARENT) continue
    left = Math.min(left, x)
    right = Math.max(right, x + 1)
    top = Math.min(top, y)
    bottom = y + 1
  }
  const columns = Math.ceil((right - left) / scale)
  const above = Math.ceil((ground - top) / scale - ROUNDING)
  const below = Math.ceil((bottom - ground) / scale - ROUNDING)
  const origin: [number, number] = [(left + right - columns * scale) / 2 - scale, ground - (above + 1) * scale]
  const out = createImage(columns + 2, above + below + 2)
  const cells = Array.from({ length: out.width * out.height }, (_, i) => {
    const [x, y] = [i % out.width, Math.floor(i / out.width)]
    return votesIn(image, origin[0] + x * scale, origin[1] + y * scale, scale)
  })
  cells.forEach(({ votes, cover }, i) => {
    const [x, y] = [i % out.width, Math.floor(i / out.width)]
    if (cover < LEAST_COVER) return
    const near = [-1, 0, 1].flatMap(dy => [-1, 0, 1].map(dx => [x + dx, y + dy]))
      .filter(([nx, ny]) => nx >= 0 && ny >= 0 && nx < out.width && ny < out.height)
      .map(([nx, ny]) => cells[ny * out.width + nx].votes)
    setPixel(out, x, y, winnerOf(votes, meanOf(near)))
  })
  return { image: out, origin, scale }
}

type Made = Omit<Converted, 'lost'>

function middleOf (region: number[], width: number): [number, number] {
  const sum = region.reduce(([x, y], i) => [x + i % width, y + Math.floor(i / width)], [0, 0])
  return [Math.round(sum[0] / region.length), Math.round(sum[1] / region.length)]
}

function isSeen (source: Image, region: number[], { image, origin, scale }: Made, within: number): boolean {
  const colour = okLab(getPixel(source, region[0] % source.width, Math.floor(region[0] / source.width)))
  const own = countsOf(region.map(i => {
    const [x, y] = [i % source.width, Math.floor(i / source.width)]
    return Math.floor((y - origin[1]) / scale) * image.width + Math.floor((x - origin[0]) / scale)
  }))
  return [...own].some(([cell, count]) => {
    const [x, y] = [cell % image.width, Math.floor(cell / image.width)]
    const rgb = getPixel(image, x, y)
    if (rgb === TRANSPARENT || apart(okLab(rgb), colour) >= within) return false
    const { votes } = votesIn(source, origin[0] + x * scale, origin[1] + y * scale, scale)
    return count >= OWN_SHARE * (votes.get(rgb) ?? 0)
  })
}

function lostFeatures (source: Image, fine: number, made: Made): Lost[] {
  const { width } = source
  const rgbOf = (i: number): number => getPixel(source, i % width, Math.floor(i / width))
  return regionsOf(source, (a, b) => rgbOf(a) === rgbOf(b)).flatMap((region): Lost[] => {
    if (region.length < LEAST_FEATURE * fine ** 2 || region.length > MOST_FEATURE * made.scale ** 2) return []
    const rgb = rgbOf(region[0])
    const touching = region.flatMap(i => neighbours4(source, i % width, Math.floor(i / width)))
    const beside = touching.filter(near => near !== rgb)
    if (region.length / beside.length < FEATURE_THICKNESS * fine || beside.includes(TRANSPARENT)) return []
    const contrast = apart(okLab(rgb), meanOf([countsOf(beside)]))
    if (contrast < FEATURE_CONTRAST || isSeen(source, region, made, SEEN_WITHIN * contrast)) return []
    return [{ at: middleOf(region, width), rgb }]
  })
}

function lostEnds (source: Image, fine: number, { image, origin, scale }: Made): Lost[] {
  const missed = createImage(source.width, source.height)
  for (let i = 0; i < source.width * source.height; i++) {
    const [x, y] = [i % source.width, Math.floor(i / source.width)]
    const rgb = getPixel(source, x, y)
    if (rgb === TRANSPARENT) continue
    const [cx, cy] = [Math.floor((x - origin[0]) / scale), Math.floor((y - origin[1]) / scale)]
    const near = [getPixel(image, cx, cy), ...neighbours8(image, cx, cy)]
    if (near.every(cell => cell === TRANSPARENT)) setPixel(missed, x, y, rgb)
  }
  return regionsOf(missed).filter(region => region.length >= LEAST_FEATURE * fine ** 2).map(region => {
    const colours = countsOf(region.map(i => getPixel(source, i % source.width, Math.floor(i / source.width))))
    const [rgb] = [...colours].reduce((best, one) => one[1] > best[1] ? one : best)
    return { at: middleOf(region, source.width), rgb }
  })
}

function countsOf (values: number[]): Votes {
  const counts: Votes = new Map()
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
  return counts
}

function gathered (counts: Votes): Votes {
  if (counts.size <= MOST_EXACT) return counts
  const groups = new Map<number, { rgb: number, most: number, sum: number }>()
  for (const [rgb, count] of counts) {
    const key = rgb & GROUP_MASK
    const group = groups.get(key) ?? { rgb, most: 0, sum: 0 }
    const wins = count > group.most
    groups.set(key, { rgb: wins ? rgb : group.rgb, most: wins ? count : group.most, sum: group.sum + count })
  }
  return new Map([...groups.values()].map(({ rgb, sum }) => [rgb, sum]))
}

export function convert (figures: Figure[], height: number, colours: number): Converted[] {
  const counts = figures.map(({ image }) => ({ counts: gathered(coloursIn(image)), same: SOURCE_NOISE }))
  const palette = paletteOf(counts, colours - 1, HUE_WEIGHT)
  const flat = figures.map(figure => ({ ...figure, image: recoloured(figure.image, palette.nearest) }))
  const own = ownOutline(flat)
  const darkest = palette.colours.reduce((a, b) => lightnessOf(b) < lightnessOf(a) ? b : a)
  const outline = packed(unpacked(darkest).map(v => Math.round(OUTLINE_DEPTH * v)) as Rgb)
  return flat.map(figure => {
    const small = shrunk(figure, height, own === undefined ? 1 : 0)
    const fine = Math.min(small.scale, figure.tall / MAX_SPRITE_SIZE)
    const lost = [...lostFeatures(figure.image, fine, small), ...lostEnds(figure.image, fine, small)]
    const image = own === undefined ? outlineRing(small.image, outline) : withEdge(small.image, own)
    return { ...small, lost, image }
  })
}
