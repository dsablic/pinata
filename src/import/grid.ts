import { createImage } from '../image.ts'
import type { Image } from '../image.ts'
import { hypotOf, isClear, rgbAt } from './samples.ts'
import type { Rgb } from './samples.ts'

export type Grid = { scale: number, left: number, top: number, coherence: number }

const LEAST_SCALE = 1.9
const LEAST_CELLS = 12
const LEAST_COHERENCE = 0.3
export const CLEAR_COHERENCE = 0.55
export const EXACT = 2
const LEAST_EXACT_EDGES = 4
const MULTIPLE_OVER_CHANCE = 2
const LEAST_REDUCED_SIDE = 96
const SAME_SCALE = 0.02
const LEAST_MULTIPLE = 0.3
const MOST_MULTIPLE = 6
const LEAST_EDGES = 8
const LEAST_EDGE_WAVE = 0.15
const WHOLE_WITHIN = 0.002
const STEPS_PER_CYCLE = 12
const MOST_PEAKS = 24

type Along = 'columns' | 'rows'
type Profiles = Record<Along, Float64Array> & { shift: number }
type Tally = { sums: Float64Array, counts: Float64Array }
type Wave = { size: number, phase: number }

function secondDifference (a: Rgb, b: Rgb, c: Rgb): number {
  return Math.hypot(a[0] - 2 * b[0] + c[0], a[1] - 2 * b[1] + c[1], a[2] - 2 * b[2] + c[2])
}

function aboveNoise ({ sums, counts }: Tally): Float64Array {
  const means = [...sums].map((sum, i) => sum / counts[i]).filter(Number.isFinite).sort((a, b) => a - b)
  const floor = means[Math.floor(means.length / 4)] ?? 0
  return sums.map((sum, i) => Math.max(0, sum - floor * counts[i]))
}

function edgesIn (profile: Float64Array): number {
  const [total, squares] = profile.reduce(([t, q], v) => [t + v, q + v * v], [0, 0])
  return squares === 0 ? 0 : total ** 2 / squares
}

function profilesOf (cut: Image, original: Image, order: 1 | 2): Profiles {
  const { width, height } = cut
  const tally = (size: number): Tally => ({ sums: new Float64Array(size), counts: new Float64Array(size) })
  const tallies = { columns: tally(width), rows: tally(height) }
  const compare = (along: Along, at: number, points: [number, number][]): void => {
    if (points.every(([x, y]) => isClear(cut, x, y))) return
    const [a, b, c] = points.map(([x, y]) => rgbAt(original, x, y))
    tallies[along].sums[at] += order === 1 ? hypotOf(a, b) : secondDifference(a, b, c)
    tallies[along].counts[at]++
  }
  const reach = order === 1 ? [-1, 0] : [-1, 0, 1]
  const inside = (at: number, size: number): boolean => at > 0 && at < size - (order - 1)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (inside(x, width)) compare('columns', x, reach.map(d => [x + d, y]))
      if (inside(y, height)) compare('rows', y, reach.map(d => [x, y + d]))
    }
  }
  return { columns: aboveNoise(tallies.columns), rows: aboveNoise(tallies.rows), shift: (order - 1) / 2 }
}

function waveAt (profile: Float64Array, scale: number, shift: number): Wave {
  let [real, imaginary, total] = [0, 0, 0]
  profile.forEach((value, at) => {
    if (value === 0) return
    const angle = 2 * Math.PI * (at + shift) / scale
    real += value * Math.cos(angle)
    imaginary += value * Math.sin(angle)
    total += value
  })
  if (total === 0) return { size: 0, phase: 0 }
  const turn = Math.atan2(imaginary, real) / (2 * Math.PI)
  return { size: Math.hypot(real, imaginary) / total, phase: (turn - Math.floor(turn)) * scale }
}

function wavesAt (profiles: Profiles, scale: number): { columns: Wave, rows: Wave, size: number } {
  const columns = waveAt(profiles.columns, scale, profiles.shift)
  const rows = waveAt(profiles.rows, scale, profiles.shift)
  return { columns, rows, size: Math.min(columns.size, rows.size) }
}

function edgeOf (first: Wave, second: Wave, scale: number): number {
  const edge = first.size >= LEAST_EDGE_WAVE ? first.phase : second.phase + scale / 2
  return (Number.isInteger(scale) ? Math.round(2 * edge) / 2 : edge) % scale
}

function rounded (scale: number): number {
  const whole = Math.round(scale)
  return Math.abs(scale - whole) < WHOLE_WITHIN * scale ? whole : scale
}

function wavesIn (cut: Image, original: Image): Grid[] {
  const step = 1 / (Math.max(cut.width, cut.height) * STEPS_PER_CYCLE)
  const slowest = LEAST_CELLS / Math.min(cut.width, cut.height)
  const steps = Math.max(0, Math.floor((1 / LEAST_SCALE - slowest) / step))
  const orders = [profilesOf(cut, original, 1), profilesOf(cut, original, 2)]
  const scaling = orders.filter(({ columns, rows }) => edgesIn(columns) >= LEAST_EDGES && edgesIn(rows) >= LEAST_EDGES)
  const peaks = scaling.flatMap(profiles => {
    const sizes = Array.from({ length: steps }, (_, i) => wavesAt(profiles, 1 / (slowest + i * step)).size)
    return sizes.flatMap((size, i) => {
      if (size < LEAST_COHERENCE || size < (sizes[i - 1] ?? 0) || size <= (sizes[i + 1] ?? 0)) return []
      const found = 1 / (slowest + i * step)
      const whole = Math.round(found)
      const isWhole = Math.abs(1 / found - 1 / whole) <= 2 * step && wavesAt(profiles, whole).size >= 0.97 * size
      return [{ scale: isWhole ? whole : found, size }]
    })
  })
  const whole = (scale: number): number => {
    const isWave = (m: number): boolean => scaling.some(profiles => {
      const edges = Math.min(edgesIn(profiles.columns), edgesIn(profiles.rows))
      return wavesAt(profiles, m * scale).size >= Math.max(LEAST_MULTIPLE, MULTIPLE_OVER_CHANCE / Math.sqrt(edges))
    })
    const multiples = Array.from({ length: MOST_MULTIPLE - 1 }, (_, i) => MOST_MULTIPLE - i)
    return scale * (multiples.find(m => m * scale * slowest <= 1 && isWave(m)) ?? 1)
  }
  const seen = new Set<number>()
  return peaks
    .sort((a, b) => b.size - a.size)
    .slice(0, MOST_PEAKS)
    .map(({ scale, size }) => ({ scale: rounded(whole(scale)), size }))
    .filter(({ scale }) => !seen.has(scale) && seen.add(scale))
    .map(({ scale, size }): Grid => {
      const [first, second] = orders.map(profiles => wavesAt(profiles, scale))
      const left = edgeOf(first.columns, second.columns, scale)
      const top = edgeOf(first.rows, second.rows, scale)
      return { scale, left, top, coherence: size }
    })
}

function commonDivisor (a: number, b: number): number {
  return b === 0 ? a : commonDivisor(b, a % b)
}

function commonStep (positions: number[]): number {
  if (positions.length < LEAST_EXACT_EDGES) return 0
  return positions.reduce((step, at) => commonDivisor(step, at - positions[0]), 0)
}

function exactGrid (cut: Image): Grid | undefined {
  const { width, height, data } = cut
  const words = new Uint32Array(data.buffer, data.byteOffset, width * height)
  const columns = new Set<number>()
  const rows = new Set<number>()
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * width + x
      if (x > 0 && words[at] !== words[at - 1]) columns.add(x)
      if (y > 0 && words[at] !== words[at - width]) rows.add(y)
    }
  }
  const [across, down] = [[...columns], [...rows]]
  const steps = [commonStep(across), commonStep(down)]
  const scale = commonDivisor(steps[0], steps[1])
  if (scale < 2 || steps.includes(0)) return undefined
  return { scale, left: across[0] % scale, top: down[0] % scale, coherence: EXACT }
}

function halved (image: Image): Image {
  const out = createImage(Math.floor(image.width / 2), Math.floor(image.height / 2))
  for (let y = 0; y < out.height; y++) {
    for (let x = 0; x < out.width; x++) {
      const from = [0, 1, image.width, image.width + 1].map(d => (2 * y * image.width + 2 * x + d) * 4)
      for (let k = 0; k < 4; k++) {
        out.data[(y * out.width + x) * 4 + k] = from.reduce((sum, i) => sum + image.data[i + k], 0) / 4
      }
    }
  }
  return out
}

function hardEdged (image: Image): Image {
  const out = createImage(image.width, image.height)
  for (let i = 0; i < image.data.length; i += 4) {
    if (image.data[i + 3] >= 128) out.data.set(image.data.subarray(i, i + 4), i)
  }
  return out
}

export function gridsOf (cut: Image, original: Image): Grid[] {
  const exact = exactGrid(cut)
  if (exact !== undefined) return [exact]
  const found: Grid[] = []
  let [small, source, factor] = [cut, original, 1]
  while (true) {
    for (const { scale, left, top, coherence } of wavesIn(hardEdged(small), source)) {
      found.push({ scale: rounded(scale * factor), left: left * factor, top: top * factor, coherence })
    }
    if (Math.min(small.width, small.height) / 2 < LEAST_REDUCED_SIDE) break
    ;[small, source, factor] = [halved(small), halved(source), factor * 2]
  }
  found.sort((a, b) => b.coherence - a.coherence)
  return found.filter((grid, i) => {
    return !found.slice(0, i).some(better => Math.abs(better.scale - grid.scale) <= SAME_SCALE * grid.scale)
  })
}
