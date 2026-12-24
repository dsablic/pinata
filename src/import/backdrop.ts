import type { Image } from '../image.ts'
import { hypotOf, medianOf, noiseOf, rgbAt } from './samples.ts'
import type { Rgb } from './samples.ts'

export type Followed = { taken: Uint8Array, enclosed: number, kept: boolean }

const STEP = 4
const STEP_OVER_NOISE = 4
const HUE_OVER_NOISE = 2
const PULL = 0.7
const DARKEST = 0.4
const LIGHTEST = 1.25
const SAME_HUE = 5.5
const WINDOW = 16
const UNEVEN = 8
const SAME_WINDOW = 8
const WINDOW_NOISE = 1 / 3
const MOST_GAP_SHARE = 0.25
const FRINGE = 1
const LIKE_BESIDE = 10
const LIKE_AROUND = 8

type Field = { image: Image, isShade: (at: number) => boolean, step: number, beside: Float64Array, taken: Uint8Array }

export function borderRuns ({ width, height }: Image): number[][] {
  const [across, down] = [width, height].map(size => Array.from({ length: size }, (_, i) => i))
  return [
    across, across.map(x => (height - 1) * width + x), down.map(y => y * width), down.map(y => y * width + width - 1)
  ]
}

function colourAt (image: Image, at: number): Rgb {
  return rgbAt(image, at % image.width, Math.floor(at / image.width))
}

function middleOf (colours: Rgb[]): Rgb {
  return [0, 1, 2].map(k => medianOf(colours.map(colour => colour[k]))) as Rgb
}

function isShadeOf (tone: Rgb, colour: Rgb, most = SAME_HUE): boolean {
  const dot = (a: Rgb, b: Rgb): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  const share = dot(colour, tone) / Math.max(1, dot(tone, tone))
  return share >= DARKEST && share <= LIGHTEST && hypotOf(colour, tone.map(v => share * v) as Rgb) <= most
}

function borderWindows (image: Image, tone: Rgb): (Rgb | undefined)[][] {
  const most = SAME_WINDOW + WINDOW_NOISE * noiseOf(image)
  const near = (a: Rgb, b: Rgb): boolean => hypotOf(a, b) <= most
  const sides = borderRuns(image).map(run => Array.from({ length: Math.ceil(run.length / WINDOW) }, (_, i) => {
    const from = Math.max(0, Math.min(i * WINDOW, run.length - WINDOW))
    return middleOf(run.slice(from, from + WINDOW).map(at => colourAt(image, at)))
  }))
  const [top, bottom, left, right] = sides.map((side, k) => side.map((_, i): [number, number] => [k, i]))
  const loop = [...top, ...right, ...bottom.reverse(), ...left.reverse()]
  const colours = loop.map(([side, i]) => sides[side][i])
  const known = colours.map(colour => near(colour, tone))
  for (const way of [1, -1]) {
    for (let step = 0; step < 2 * loop.length; step++) {
      const at = (way * step % loop.length + loop.length) % loop.length
      const before = (at - way + loop.length) % loop.length
      if (known[before] && near(colours[at], colours[before]) && isShadeOf(tone, colours[at])) known[at] = true
    }
  }
  loop.forEach(([side, i], at) => { if (!known[at]) delete sides[side][i] })
  return sides
}

export function isUneven (image: Image, tone: Rgb): boolean {
  const most = UNEVEN + noiseOf(image)
  return borderWindows(image, tone).flat().some(colour => colour !== undefined && hypotOf(colour, tone) > most)
}

function tonesFrom ({ width, height }: Image, windows: (Rgb | undefined)[][], tone: Rgb): (at: number) => Rgb {
  return at => {
    const [x, y] = [at % width, Math.floor(at / width)]
    const [across, down] = [Math.floor(x / WINDOW), Math.floor(y / WINDOW)]
    const near = [across, across, down, down].map((i, side) => windows[side][i] ?? tone)
    const weights = [y, height - 1 - y, x, width - 1 - x].map(away => 1 / (away + 1))
    const all = weights.reduce((sum, weight) => sum + weight, 0)
    return [0, 1, 2].map(k => near.reduce((sum, colour, i) => sum + weights[i] * colour[k], 0) / all) as Rgb
  }
}

function follow ({ image, isShade, step, beside, taken }: Field, seeds: number[]): number[] {
  const { width, height } = image
  const queue = seeds.filter(at => taken[at] === 0 && isShade(at))
  for (const at of queue) {
    taken[at] = 1
    beside.set(colourAt(image, at), at * 3)
  }
  for (let head = 0; head < queue.length; head++) {
    const at = queue[head]
    const x = at % width
    const from = beside.subarray(at * 3, at * 3 + 3)
    const next = [x > 0 ? at - 1 : -1, x < width - 1 ? at + 1 : -1, at - width, at + width]
    for (const to of next) {
      if (to < 0 || to >= width * height || taken[to] === 1) continue
      const colour = colourAt(image, to)
      if (hypotOf(colour, [from[0], from[1], from[2]]) > step || !isShade(to)) continue
      taken[to] = 1
      beside.set(colour.map((v, k) => from[k] + PULL * (v - from[k])), to * 3)
      queue.push(to)
    }
  }
  return queue
}

function aroundAt ({ image: { width }, beside, taken }: Field): (at: number) => Rgb | undefined {
  const nearest = (at: number, way: number): number => {
    const row = Math.floor(at / width)
    let to = at
    while (Math.floor(to / width) === row && to >= 0 && taken[to] === 0) to += way
    return Math.floor(to / width) === row && to >= 0 ? to : -1
  }
  return at => {
    const [left, right] = [nearest(at, -1), nearest(at, 1)]
    if (left < 0 && right < 0) return undefined
    const [a, b] = [left < 0 ? right : left, right < 0 ? left : right]
    const share = a === b ? 0 : (at - a) / (b - a)
    return [0, 1, 2].map(k => beside[a * 3 + k] * (1 - share) + beside[b * 3 + k] * share) as Rgb
  }
}

function clearFringe ({ image, beside, taken }: Field): void {
  const { width } = image
  for (let round = 0; round < FRINGE; round++) {
    const rim: [number, number][] = []
    for (let at = 0; at < taken.length; at++) {
      if (taken[at] === 1) continue
      const x = at % width
      const next = [x > 0 ? at - 1 : -1, x < width - 1 ? at + 1 : -1, at - width, at + width]
      const from = next.find(to => {
        if (to < 0 || to >= taken.length || taken[to] === 0) return false
        const [r, g, b] = beside.subarray(to * 3, to * 3 + 3)
        return hypotOf(colourAt(image, at), [r, g, b]) <= LIKE_BESIDE
      })
      if (from !== undefined) rim.push([at, from])
    }
    for (const [at, from] of rim) {
      taken[at] = 1
      beside.set(beside.subarray(from * 3, from * 3 + 3), at * 3)
    }
  }
}

export function followedBackdrop (image: Image, tone: Rgb, least: number): Followed {
  const total = image.width * image.height
  const noise = noiseOf(image)
  const step = Math.max(STEP, STEP_OVER_NOISE * noise)
  const hue = SAME_HUE + HUE_OVER_NOISE * noise
  const windows = borderWindows(image, tone)
  const toneAt = tonesFrom(image, windows, tone)
  const isShade = (at: number): boolean => isShadeOf(toneAt(at), colourAt(image, at), hue)
  const open: Field = { image, isShade, step, beside: new Float64Array(total * 3), taken: new Uint8Array(total) }
  follow(open, borderRuns(image).flatMap((run, side) => {
    return run.filter((_, i) => windows[side][Math.floor(i / WINDOW)] !== undefined)
  }))
  const around = aroundAt(open)
  const inner: Field = { ...open, beside: Float64Array.from(open.beside), taken: Uint8Array.from(open.taken) }
  const figure = total - open.taken.reduce((sum, v) => sum + v, 0)
  const gaps: number[][] = []
  let kept = false
  for (let at = 0; at < total; at++) {
    if (inner.taken[at] === 1) continue
    const region = follow(inner, [at])
    if (region.length < least) continue
    const away = region.flatMap(i => {
      const colour = around(i)
      return colour === undefined ? [] : [hypotOf(colour, colourAt(image, i))]
    })
    if (away.length === 0 || medianOf(away) > LIKE_AROUND) continue
    if (region.length > MOST_GAP_SHARE * figure) kept = true
    else gaps.push(region)
  }
  for (const at of gaps.flat()) {
    open.taken[at] = 1
    open.beside.set(inner.beside.subarray(at * 3, at * 3 + 3), at * 3)
  }
  clearFringe(open)
  return { taken: open.taken, enclosed: gaps.length, kept }
}
