import { getPixel, TRANSPARENT } from '../image.ts'
import type { Image } from '../image.ts'
import { hypotOf, packed, unpacked } from './samples.ts'
import type { Rgb } from './samples.ts'

type Lab = [number, number, number]
type Cluster = { lab: Lab, rgb: Rgb, weight: number, members: [number, number][], same: number }
export type Colours = { counts: Map<number, number>, same: number }
export type Palette = { colours: number[], found: number, nearest: (rgb: number) => number }

const MOST_LEADERS = 256
const ROUNDS = 6
const LEAST_MODE_SHARE = 0.3

function linear (channel: number): number {
  const v = channel / 255
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
}

const LINEAR = Array.from({ length: 256 }, (_, v) => linear(v))

export function coloursIn (image: Image): Map<number, number> {
  const counts = new Map<number, number>()
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const rgb = getPixel(image, x, y)
      if (rgb !== TRANSPARENT) counts.set(rgb, (counts.get(rgb) ?? 0) + 1)
    }
  }
  return counts
}

export function okLab (rgb: number): Lab {
  const [r, g, b] = unpacked(rgb).map(v => LINEAR[v])
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  ]
}

function distance (a: Lab, b: Lab, hue: number): number {
  return Math.hypot(a[0] - b[0], hue * (a[1] - b[1]), hue * (a[2] - b[2]))
}

function singleOf (rgb: number, weight: number, same = 0): Cluster {
  return { lab: okLab(rgb), rgb: unpacked(rgb), weight, members: [[rgb, weight]], same }
}

function absorb (a: Cluster, b: Cluster): void {
  const weight = a.weight + b.weight
  const mean = (p: Lab, q: Lab): Lab => [0, 1, 2].map(k => (p[k] * a.weight + q[k] * b.weight) / weight) as Lab
  a.lab = mean(a.lab, b.lab)
  a.rgb = mean(a.rgb, b.rgb)
  a.weight = weight
  if (b.same < a.same) a.members = [...b.members]
  else if (b.same === a.same) a.members.push(...b.members)
  a.same = Math.min(a.same, b.same)
}

function leaders (counts: Map<number, number>, reach: number): Cluster[] {
  const found: Cluster[] = []
  const ordered = [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])
  for (const [rgb, weight] of ordered) {
    const single = singleOf(rgb, weight)
    const near = found.find(cluster => hypotOf(cluster.rgb, single.rgb) <= reach)
    if (near === undefined) found.push(single)
    else absorb(near, single)
  }
  return found
}

function wardCost (a: Cluster, b: Cluster, hue: number): number {
  return distance(a.lab, b.lab, hue) * Math.sqrt(a.weight * b.weight / (a.weight + b.weight))
}

function mergeClosest (clusters: Cluster[], costOf: (a: Cluster, b: Cluster) => number): boolean {
  let best: [number, number, number] | undefined
  for (let i = 0; i < clusters.length; i++) {
    for (let j = i + 1; j < clusters.length; j++) {
      const cost = costOf(clusters[i], clusters[j])
      if (cost < (best?.[2] ?? Infinity)) best = [i, j, cost]
    }
  }
  if (best === undefined) return false
  const [i, j] = best
  absorb(clusters[i], clusters[j])
  clusters.splice(j, 1)
  return true
}

function withinNoise (a: Cluster, b: Cluster): number {
  const away = hypotOf(a.rgb, b.rgb)
  return away <= Math.max(a.same, b.same) ? away : Infinity
}

function refined (clusters: Cluster[], counts: Map<number, number>): Cluster[] {
  const next: (Cluster | undefined)[] = clusters.map(() => undefined)
  for (const [rgb, weight] of counts) {
    const colour = unpacked(rgb)
    let [best, least] = [0, Infinity]
    clusters.forEach((cluster, i) => {
      const away = hypotOf(cluster.rgb, colour)
      if (away < least) [best, least] = [i, away]
    })
    const own = next[best]
    if (own === undefined) next[best] = singleOf(rgb, weight)
    else absorb(own, singleOf(rgb, weight))
  }
  return next.filter(cluster => cluster !== undefined)
}

function colourOf ({ members }: Cluster): number {
  const counts = new Map<number, number>()
  for (const [rgb, n] of members) counts.set(rgb, (counts.get(rgb) ?? 0) + n)
  const weight = members.reduce((sum, [, n]) => sum + n, 0)
  const [mode, count] = [...counts].reduce((most, member) => member[1] > most[1] ? member : most)
  if (count >= LEAST_MODE_SHARE * weight) return mode
  const mean = [0, 1, 2].map(k => {
    return Math.round(members.reduce((sum, [rgb, n]) => sum + unpacked(rgb)[k] * n, 0) / weight)
  })
  return packed(mean as Rgb)
}

function clustersOf ({ counts, same }: Colours): Cluster[] {
  let reach = same / 2
  let clusters = leaders(counts, reach)
  while (clusters.length > MOST_LEADERS) {
    reach = Math.max(1, reach * 1.5)
    clusters = leaders(counts, reach)
  }
  for (let round = 0; round < ROUNDS && same > 0; round++) {
    clusters = refined(clusters, counts)
    for (const cluster of clusters) cluster.same = same
    while (mergeClosest(clusters, withinNoise));
  }
  return clusters
}

function pooled (views: Colours[]): Colours {
  const counts = new Map<number, number>()
  for (const view of views) for (const [rgb, n] of view.counts) counts.set(rgb, (counts.get(rgb) ?? 0) + n)
  return { counts, same: Math.max(0, ...views.map(view => view.same)) }
}

export function paletteOf (views: Colours[], limit: number, hue = 1): Palette {
  const clean = pooled(views.filter(view => view.same === 0))
  const noisy = pooled(views.filter(view => view.same > 0))
  const clusters: Cluster[] = []
  for (const pool of [clean, noisy]) {
    for (const cluster of clustersOf(pool)) {
      const known = clusters.find(({ rgb }) => rgb.every((v, k) => v === cluster.rgb[k]))
      if (known === undefined) clusters.push(cluster)
      else absorb(known, cluster)
    }
  }
  while (mergeClosest(clusters, withinNoise));
  const found = clusters.length
  while (clusters.length > limit) mergeClosest(clusters, (a, b) => wardCost(a, b, hue))
  const colours = [...new Set(clusters.sort((a, b) => b.weight - a.weight).map(colourOf))]
  const labs = colours.map(okLab)
  const known = new Map<number, number>()
  const nearest = (rgb: number): number => {
    const seen = known.get(rgb)
    if (seen !== undefined) return seen
    const lab = okLab(rgb)
    const at = labs.reduce((best, l, i) => distance(l, lab, hue) < distance(labs[best], lab, hue) ? i : best, 0)
    known.set(rgb, colours[at])
    return colours[at]
  }
  return { colours, found, nearest }
}
