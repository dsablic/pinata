import { createImage } from '../image.ts'
import type { Image } from '../image.ts'
import { borderRuns, clearFloorShadow, followedBackdrop, isUneven } from './backdrop.ts'
import type { Floor, FloorShadow } from './backdrop.ts'
import { distanceToSegment, hypotOf, medianOf, rgbAt } from './samples.ts'
import type { Rgb } from './samples.ts'

export type Background = 'transparent' | 'plain' | 'uneven' | 'checkered' | 'none'
export type Cut = { image: Image, background: Background, enclosed: number, kept: boolean, shadow: FloorShadow }

const OPAQUE = 128
const SAME_BORDER = 36
const LEAST_BORDER_SHARE = 0.8
const LEAST_SECOND_SHARE = 0.2
const LEAST_REACH = 14
const NOISE_REACH = 4
const LEAST_TONE_SHARE = 0.15
const MOST_ENCLOSED_SHARE = 0.15
const LEAST_KEY_CHROMA = 60
const LEAST_ENCLOSED_SHARE = 0.0004

type Tone = { colour: Rgb, spread: number, share: number }

function borderColours (image: Image): Rgb[] {
  const { width, height } = image
  const across = Array.from({ length: width }, (_, x) => [rgbAt(image, x, 0), rgbAt(image, x, height - 1)])
  const down = Array.from({ length: height }, (_, y) => [rgbAt(image, 0, y), rgbAt(image, width - 1, y)])
  return [...across, ...down].flat()
}

function toneOf (colours: Rgb[], total: number): Tone {
  const middle = [0, 1, 2].map(k => medianOf(colours.map(c => c[k]))) as Rgb
  const near = colours.filter(c => hypotOf(c, middle) <= SAME_BORDER)
  return { colour: middle, spread: medianOf(near.map(c => hypotOf(c, middle))), share: near.length / total }
}

function largestGroup (colours: Rgb[]): Rgb[] {
  const step = Math.max(1, Math.floor(colours.length / 64))
  const seeds = colours.filter((_, i) => i % step === 0)
  const groups = seeds.map(seed => colours.filter(c => hypotOf(c, seed) <= SAME_BORDER))
  return groups.reduce((most, group) => group.length > most.length ? group : most, [])
}

function borderTones (image: Image): Tone[] {
  const all = borderColours(image)
  const first = toneOf(largestGroup(all), all.length)
  const others = all.filter(c => hypotOf(c, first.colour) > SAME_BORDER)
  if (others.length < LEAST_SECOND_SHARE * all.length) return [first]
  return [first, toneOf(largestGroup(others), all.length)]
}

function fill (candidate: Uint8Array, width: number, seeds: number[], taken: Uint8Array): number[] {
  const height = candidate.length / width
  const queue = seeds.filter(i => candidate[i] === 1 && taken[i] === 0)
  for (const i of queue) taken[i] = 1
  for (let head = 0; head < queue.length; head++) {
    const at = queue[head]
    const x = at % width
    const y = (at - x) / width
    const next = [x > 0 ? at - 1 : -1, x < width - 1 ? at + 1 : -1, y > 0 ? at - width : -1,
      y < height - 1 ? at + width : -1]
    for (const to of next) {
      if (to < 0 || candidate[to] === 0 || taken[to] === 1) continue
      taken[to] = 1
      queue.push(to)
    }
  }
  return queue
}

function cleared (image: Image, isClear: (index: number) => boolean): Image {
  const out = createImage(image.width, image.height)
  for (let i = 0; i < image.width * image.height; i++) {
    if (isClear(i)) continue
    out.data.set(image.data.subarray(i * 4, i * 4 + 3), i * 4)
    out.data[i * 4 + 3] = 255
  }
  return out
}

export function cutBackground (image: Image, floor: Floor = { clear: false, feet: [] }): Cut {
  const { width, height, data } = image
  const total = width * height
  let clear = 0
  for (let i = 0; i < total; i++) if (data[i * 4 + 3] < OPAQUE) clear++
  if (clear > 0) {
    const own = cleared(image, i => data[i * 4 + 3] < OPAQUE)
    return { image: own, background: 'transparent', enclosed: 0, kept: false, shadow: 'none' }
  }
  const tones = borderTones(image)
  if (tones.reduce((sum, tone) => sum + tone.share, 0) < LEAST_BORDER_SHARE) {
    return { image: cleared(image, () => false), background: 'none', enclosed: 0, kept: false, shadow: 'none' }
  }
  const [first, second = first] = tones
  if (tones.length === 1 && isUneven(image, first.colour)) {
    const { taken, enclosed, kept } = followedBackdrop(image, first.colour, LEAST_ENCLOSED_SHARE * total)
    return { image: cleared(image, i => taken[i] === 1), background: 'uneven', enclosed, kept, shadow: 'none' }
  }
  const reach = Math.max(LEAST_REACH, NOISE_REACH * Math.max(first.spread, second.spread))
  const candidate = new Uint8Array(total)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const near = distanceToSegment(rgbAt(image, x, y), first.colour, second.colour) <= reach
      candidate[y * width + x] = near ? 1 : 0
    }
  }
  const taken = new Uint8Array(total)
  fill(candidate, width, borderRuns(image).flat(), taken)
  const shadow = tones.length === 1 ? clearFloorShadow(image, first.colour, taken, floor) : 'none'
  const seen = Uint8Array.from(taken)
  const isKey = tones.length === 1 && Math.max(...first.colour) - Math.min(...first.colour) >= LEAST_KEY_CHROMA
  const least = isKey ? 1 : LEAST_ENCLOSED_SHARE * total
  const figure = total - taken.reduce((sum, v) => sum + v, 0)
  let enclosed = 0
  let kept = false
  for (let i = 0; i < total; i++) {
    if (candidate[i] === 0 || seen[i] === 1) continue
    const region = fill(candidate, width, [i], seen)
    if (region.length < least) continue
    const tonesIn = tones.filter(tone => {
      const like = region.filter(at => hypotOf(rgbAt(image, at % width, Math.floor(at / width)), tone.colour) <= reach)
      return like.length >= LEAST_TONE_SHARE * region.length
    })
    if (tonesIn.length < tones.length) continue
    if (!isKey && region.length > MOST_ENCLOSED_SHARE * figure) {
      kept = true
      continue
    }
    for (const at of region) taken[at] = 1
    enclosed++
  }
  const background = tones.length === 1 ? 'plain' : 'checkered'
  return { image: cleared(image, i => taken[i] === 1), background, enclosed, kept, shadow }
}
