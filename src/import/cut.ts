import type { Part } from '../formats/mannequin.ts'
import type { ViewName } from '../formats/skin.ts'
import { getPixel, TRANSPARENT } from '../image.ts'
import type { Image } from '../image.ts'
import { ARM_LAYERS, NEAR_ARM_LAYER } from '../style/skins.ts'
import { counterpart } from '../style/views.ts'
import { okLab } from './palette.ts'
import type { Point } from './points.ts'

export type Owned = Map<string, Set<number>>
export type Bone = {
  name: string
  a: Point
  b: Point
  width: number
  start?: number
  seeds?: Point[]
  colours?: number[]
  area?: Point[]
  over?: boolean
}
type Grown = { cost: Float64Array, owner: Int16Array }

const EDGE_COST = 8
const FOREIGN_COST = 4
const BESIDE_SHARE = 0.36
const OVER_REACH = 1.2
const FAR_START = 0.5
const DIAGONAL = Math.SQRT2
const THREAD_ROUNDS = 8

export function widthsOf (points: Record<string, Point>, tall: number): Record<string, number> {
  const gap = (a: string, b: string): number => {
    const [p, q] = [points[a], points[b]]
    return p === undefined || q === undefined ? 0 : Math.hypot(p[0] - q[0], p[1] - q[1])
  }
  const limb = (share: number) => (name: string): [string, number][] => {
    return [[`${name}L`, share * tall], [`${name}R`, share * tall]]
  }
  return {
    torso: Math.max(0.24 * tall, 0.75 * gap('shoulderL', 'shoulderR')),
    head: 0.9 * gap('head', 'headTop'),
    ...Object.fromEntries(['upperArm', 'forearm'].flatMap(limb(0.12))),
    ...Object.fromEntries(['thigh', 'shin', 'foot'].flatMap(limb(0.14)))
  }
}

export function line (a: Point, b: Point): Point[] {
  const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1])))
  return Array.from({ length: steps + 1 }, (_, i) => {
    return [Math.round(a[0] + (b[0] - a[0]) * i / steps), Math.round(a[1] + (b[1] - a[1]) * i / steps)]
  })
}

function seedsOf ({ a, b, seeds }: Bone): Point[] {
  return seeds ?? line(a, b)
}

export function bonesOf (parts: Part[], points: Record<string, Point>, widths: Record<string, number>): Bone[] {
  return parts.flatMap(({ name, a, b }) => {
    const [from, to] = [points[a], points[b]]
    return from === undefined || to === undefined ? [] : [{ name, a: from, b: to, width: widths[name] ?? 4 }]
  })
}

function isThread (owner: Int16Array, width: number, at: number): boolean {
  const same = (dx: number, dy: number): boolean => owner[at + dy * width + dx] === owner[at]
  return ![[1, 1], [1, -1], [-1, 1], [-1, -1]].some(([dx, dy]) => same(dx, 0) && same(0, dy) && same(dx, dy))
}

function settleThreads (owner: Int16Array, width: number, bones: Bone[]): void {
  for (let round = 0; round < THREAD_ROUNDS; round++) {
    const threads = [...owner.keys()].filter(at => {
      return owner[at] >= 0 && bones[owner[at]].seeds === undefined && isThread(owner, width, at)
    })
    const thin = new Set(threads)
    const moves = threads.flatMap((at): [number, number][] => {
      const votes = new Map<number, number>()
      for (const next of [at - 1, at + 1, at - width, at + width]) {
        const other = owner[next] ?? -1
        if (other >= 0 && other !== owner[at] && !thin.has(next)) votes.set(other, (votes.get(other) ?? 0) + 1)
      }
      const [best] = [...votes].sort((a, b) => b[1] - a[1])
      return best === undefined ? [] : [[at, best[0]]]
    })
    if (moves.length === 0) return
    for (const [at, to] of moves) owner[at] = to
  }
}

function settleEnclosed (owner: Int16Array, width: number, bones: Bone[]): void {
  const seen = new Set<number>()
  const isSeeded = (index: number): boolean => index >= 0 && bones[index].seeds !== undefined
  for (const start of owner.keys()) {
    if (!isSeeded(owner[start]) || seen.has(start)) continue
    const piece = [start]
    const around = new Set<number>()
    seen.add(start)
    for (const at of piece) {
      for (const next of [at - 1, at + 1, at - width, at + width]) {
        const other = owner[next] ?? -1
        if (!isSeeded(other)) around.add(other)
        else if (!seen.has(next)) {
          seen.add(next)
          piece.push(next)
        }
      }
    }
    const [only, ...others] = around
    if (others.length === 0 && only >= 0) for (const at of piece) owner[at] = only
  }
}

function settleIslands (image: Image, owner: Int16Array, bones: Bone[]): void {
  const { width } = image
  const beside = (at: number): number[] => [at - 1, at + 1, at - width, at + width]
  const seen = new Uint8Array(owner.length)
  const flood = (from: number[], index: number): number[] => {
    const found = from.filter(at => owner[at] === index && seen[at] === 0)
    for (const at of found) seen[at] = 1
    for (const at of found) {
      for (const next of beside(at)) {
        if (owner[next] !== index || seen[next] === 1) continue
        seen[next] = 1
        found.push(next)
      }
    }
    return found
  }
  bones.forEach((bone, index) => flood(seedsOf(bone).map(([x, y]) => y * width + x), index))
  for (const start of owner.keys()) {
    const index = owner[start]
    if (index < 0 || seen[start] === 1) continue
    const island = flood([start], index)
    const votes = new Map<number, number>()
    for (const other of island.flatMap(beside).map(at => owner[at] ?? -1)) {
      if (other >= 0 && other !== index) votes.set(other, (votes.get(other) ?? 0) + 1)
    }
    const [best] = [...votes].sort((p, q) => q[1] - p[1])
    if (best !== undefined) for (const at of island) owner[at] = best[0]
  }
}

function joinDetached (image: Image, owner: Int16Array): void {
  const { width } = image
  const owned = [...owner.keys()].filter(at => owner[at] >= 0)
  const loose = [...owner.keys()].filter(at => {
    return owner[at] < 0 && getPixel(image, at % width, Math.floor(at / width)) !== TRANSPARENT
  })
  const joined = loose.map(at => {
    const away = (other: number): number => {
      return Math.hypot(at % width - other % width, Math.floor(at / width) - Math.floor(other / width))
    }
    return owner[owned.reduce((best, other) => away(other) < away(best) ? other : best)]
  })
  loose.forEach((at, i) => { owner[at] = joined[i] })
}

function grown (image: Image, bones: Bone[]): Grown {
  const { width, height } = image
  const cost = new Float64Array(width * height).fill(Infinity)
  const owner = new Int16Array(width * height).fill(-1)
  const open = new Set<number>()
  bones.forEach((bone, index) => {
    const { start = 0 } = bone
    for (const [x, y] of seedsOf(bone)) {
      if (getPixel(image, x, y) === TRANSPARENT) continue
      const at = y * width + x
      cost[at] = start
      owner[at] = index
      open.add(at)
    }
  })
  while (open.size > 0) {
    let at = -1
    for (const candidate of open) if (at < 0 || cost[candidate] < cost[at]) at = candidate
    open.delete(at)
    const [x, y] = [at % width, Math.floor(at / width)]
    const here = okLab(getPixel(image, x, y))
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const colour = getPixel(image, x + dx, y + dy)
        if (colour === TRANSPARENT || (dx === 0 && dy === 0)) continue
        const to = (y + dy) * width + x + dx
        const there = okLab(colour)
        const change = Math.hypot(here[0] - there[0], here[1] - there[1], here[2] - there[2])
        const { width: reach, colours } = bones[owner[at]]
        const foreign = colours === undefined || colours.includes(colour) ? 1 : FOREIGN_COST
        const step = (dx !== 0 && dy !== 0 ? DIAGONAL : 1) * foreign * (1 + EDGE_COST * change) / reach
        if (cost[at] + step >= cost[to]) continue
        cost[to] = cost[at] + step
        owner[to] = owner[at]
        open.add(to)
      }
    }
  }
  return { cost, owner }
}

export function reachedFrom (starts: number[], width: number, isOpen: (at: number) => boolean): number[] {
  const found = [...new Set(starts.filter(isOpen))]
  const seen = new Set(found)
  for (const at of found) {
    for (const next of [at - 1, at + 1, at - width, at + width]) {
      if (seen.has(next) || !isOpen(next)) continue
      seen.add(next)
      found.push(next)
    }
  }
  return found
}

function settled (image: Image, bones: Bone[]): Grown {
  const body = grown(image, bones)
  settleThreads(body.owner, image.width, bones)
  settleEnclosed(body.owner, image.width, bones)
  settleIslands(image, body.owner, bones)
  joinDetached(image, body.owner)
  return body
}

function cutOff (owner: Int16Array, bones: Bone[], width: number): number[][] {
  const joined = new Set(bones.flatMap((bone, index) => {
    return reachedFrom(seedsOf(bone).map(([x, y]) => y * width + x), width, at => owner[at] === index)
  }))
  return [...owner.keys()].flatMap(start => {
    if (owner[start] < 0 || joined.has(start)) return []
    const piece = reachedFrom([start], width, at => owner[at] === owner[start])
    for (const at of piece) joined.add(at)
    return [piece]
  })
}

function laidOver (image: Image, bones: Bone[]): Int16Array {
  const { owner } = settled(image, bones)
  const under = bones.filter(bone => !bone.over)
  if (under.length === bones.length) return owner
  const body = settled(image, under)
  const items = bones.filter(bone => bone.over)
  const alone = grown(image, items)
  const marks = items.flatMap(bone => seedsOf(bone).map(([x, y]) => ({ x, y, reach: BESIDE_SHARE * bone.width })))
  const seeds = marks.map(({ x, y }) => y * image.width + x)
  const isBeside = (at: number): boolean => {
    const [x, y] = [at % image.width, Math.floor(at / image.width)]
    return marks.some(mark => Math.hypot(x - mark.x, y - mark.y) <= mark.reach)
  }
  const isOver = (at: number): boolean => {
    if (owner[at] < 0 || bones[owner[at]].over !== true) return false
    return isBeside(at) || alone.cost[at] <= OVER_REACH * body.cost[at]
  }
  const over = new Set(reachedFrom(seeds, image.width, isOver))
  const laid = owner.map((index, at) => {
    const isKept = over.has(at) || index < 0 || body.cost[at] === Infinity
    return isKept ? index : bones.indexOf(under[body.owner[at]])
  })
  const isCrumb = (piece: number[]): boolean => {
    return piece.every(at => bones[owner[at]].over === true && piece.length <= bones[owner[at]].width)
  }
  for (const piece of cutOff(laid, bones, image.width)) {
    if (isCrumb(piece)) for (const at of piece) laid[at] = owner[at]
  }
  return laid
}

export function cutParts (image: Image, bones: Bone[]): Owned {
  const owner = laidOver(image, bones)
  const owned: Owned = new Map(bones.map(({ name }) => [name, new Set<number>()]))
  owner.forEach((index, at) => {
    if (index >= 0) owned.get(bones[index].name)?.add(at)
  })
  return owned
}

const LAYERS: Record<string, number> = { item: 0, shin: -1, foot: -2, thigh: 0, forearm: 1, upperArm: 0 }
const CAPE_LAYERS: Record<ViewName, number> = { front: -60, frontSide: -60, side: -5, backSide: 3, back: 3 }
const NEAR_IN: Record<ViewName, 'L' | 'R' | undefined> = {
  front: undefined, frontSide: 'R', side: 'R', backSide: 'R', back: undefined
}

export function layerOf (part: string, view: ViewName): number {
  if (part === 'torso') return 0
  if (part === 'head') return 5
  if (part === 'cape') return CAPE_LAYERS[view]
  const side = part.slice(-1)
  const base = LAYERS[part.slice(0, -1)] ?? 0
  const near = NEAR_IN[view] === undefined || side === NEAR_IN[view]
  const arm = /Arm|arm|item/.test(part)
  return base + (arm ? (near ? NEAR_ARM_LAYER : NEAR_ARM_LAYER - ARM_LAYERS) : near ? -10 : -20)
}

export function nearFirst (bones: Bone[], view: ViewName): Bone[] {
  return bones.map(bone => {
    const other = bones.find(({ name }) => name === counterpart(bone.name))
    if (other === undefined || layerOf(other.name, view) <= layerOf(bone.name, view)) return bone
    const gap = (p: Point, q: Point): number => Math.hypot(p[0] - q[0], p[1] - q[1])
    const apart = (gap(bone.a, other.a) + gap(bone.b, other.b)) / 2
    return { ...bone, start: FAR_START * Math.max(0, 1 - apart / other.width) }
  })
}
