import { TRANSPARENT_CHAR } from '../formats/skin.ts'
import type { ViewName } from '../formats/skin.ts'
import type { SkinPart } from '../formats/skin.ts'
import { dot } from '../math/vec.ts'
import type { Vec3 } from '../math/vec.ts'
import type { Camera } from '../raster/camera.ts'

export const VIEW_BY_SECTOR = ['front', 'frontSide', 'side', 'backSide', 'back'] as const

export type ViewChoice = { view: ViewName, mirror: boolean, sector: number }

const SECTOR = Math.PI / 4
const HYSTERESIS = 10 * Math.PI / 180

export function facingAngle (camera: Camera, yaw: number): number {
  const forward: Vec3 = [Math.sin(yaw), 0, Math.cos(yaw)]
  const toCamera: Vec3 = [-camera.forward[0], 0, -camera.forward[2]]
  return Math.atan2(dot(forward, camera.right), dot(forward, toCamera))
}

export function chooseView (facing: number, previous?: number): ViewChoice {
  let sector = Math.round(facing / SECTOR)
  if (previous !== undefined) {
    const off = Math.atan2(Math.sin(facing - previous * SECTOR), Math.cos(facing - previous * SECTOR))
    if (Math.abs(off) <= SECTOR / 2 + HYSTERESIS) sector = previous
  }
  return viewAt(sector)
}

export function viewAt (turned: number): ViewChoice {
  const sector = turned <= -4 ? turned + 8 : turned > 4 ? turned - 8 : turned
  return { view: VIEW_BY_SECTOR[Math.abs(sector)], mirror: sector < 0, sector }
}

export function counterpart (name: string): string {
  if (/Left/.test(name)) return name.replace('Left', 'Right')
  if (/Right/.test(name)) return name.replace('Right', 'Left')
  if (name.endsWith('L')) return `${name.slice(0, -1)}R`
  if (name.endsWith('R')) return `${name.slice(0, -1)}L`
  return name
}

export function mirrored (sprite: SkinPart, twoJoint: boolean): SkinPart {
  if (sprite.rows === undefined || sprite.pivotA === undefined) return sprite
  const rows = sprite.rows
  const height = rows.length
  const width = [...rows[0]].length
  if (twoJoint) {
    const flip = (p: [number, number]): [number, number] => [p[0], height - 1 - p[1]]
    return {
      ...sprite,
      rows: [...rows].reverse(),
      pivotA: flip(sprite.pivotA),
      ...(sprite.pivotB === undefined ? {} : { pivotB: flip(sprite.pivotB) })
    }
  }
  return {
    ...sprite,
    rows: rows.map(row => [...row].reverse().join('')),
    pivotA: [width - 1 - sprite.pivotA[0], sprite.pivotA[1]]
  }
}

const MIN_FIT = 0.6

export function spanOf (sprite: SkinPart | undefined): number {
  return sprite?.pivotA === undefined || sprite.pivotB === undefined ? 0 : sprite.pivotB[0] - sprite.pivotA[0]
}

const MAX_STRETCH = 1.25

function resampled<T> (cells: T[], from: number, to: number, target: number): T[] {
  const middle = Array.from({ length: target }, (_, i) => cells[from + Math.floor(i * (to - from) / target)])
  return [...cells.slice(0, from), ...middle, ...cells.slice(to)]
}

export function fittedAsDrawn (sprite: SkinPart, ratio: number): SkinPart {
  const { rows, pivotA, pivotB } = sprite
  if (rows === undefined || pivotA === undefined || pivotB === undefined) return sprite
  const axis = Math.abs(pivotB[1] - pivotA[1]) >= Math.abs(pivotB[0] - pivotA[0]) ? 1 : 0
  const [from, to] = [pivotA[axis], pivotB[axis]].sort((a, b) => a - b)
  const target = Math.round((to - from) * Math.min(MAX_STRETCH, Math.max(MIN_FIT, ratio)))
  const added = target - (to - from)
  if (added === 0) return sprite
  const moved = (p: [number, number]): [number, number] => {
    const at: [number, number] = [p[0], p[1]]
    if (p[axis] === to) at[axis] += added
    return at
  }
  const fit = axis === 1
    ? resampled(rows, from, to, target)
    : rows.map(row => resampled([...row], from, to, target).join(''))
  return { ...sprite, rows: fit, pivotA: moved(pivotA), pivotB: moved(pivotB) }
}

const HAFT = [-1, 0, 1]
const PAST_CAP = 2

export function gripFilled (sprite: SkinPart): SkinPart {
  const { rows, pivotA, pivotB } = sprite
  if (rows === undefined || pivotA === undefined || pivotB === undefined) return sprite
  const [dx, dy] = [pivotB[0] - pivotA[0], pivotB[1] - pivotA[1]]
  const steps = Math.max(Math.abs(dx), Math.abs(dy))
  const isUpright = Math.abs(dy) >= Math.abs(dx)
  const cellAt = (step: number, across: number): [number, number] => {
    const [x, y] = [dx, dy].map((d, k) => pivotA[k] + Math.round(d * step / steps))
    return isUpright ? [x + across, y] : [x, y + across]
  }
  const keyAt = (step: number, across: number): string => {
    const [x, y] = cellAt(step, across)
    return rows[y]?.[x] ?? TRANSPARENT_CHAR
  }
  const isBare = Array.from({ length: steps + 1 }, (_, step) => {
    return HAFT.every(across => keyAt(step, across) === TRANSPARENT_CHAR)
  })
  const last = isBare.lastIndexOf(true)
  if (last < 0 || last + PAST_CAP > steps) return sprite
  const filled = rows.map(row => [...row])
  for (let step = Math.max(0, isBare.indexOf(true) - 1); step < last + PAST_CAP; step++) {
    for (const across of HAFT) {
      const [x, y] = cellAt(step, across)
      if (filled[y]?.[x] !== undefined) filled[y][x] = keyAt(last + PAST_CAP, across)
    }
  }
  return { ...sprite, rows: filled.map(row => row.join('')) }
}

export function mirroredAsDrawn (sprite: SkinPart): SkinPart {
  const flipped = mirrored(sprite, false)
  if (sprite.rows === undefined || sprite.pivotB === undefined) return flipped
  return { ...flipped, pivotB: [[...sprite.rows[0]].length - 1 - sprite.pivotB[0], sprite.pivotB[1]] }
}

export function fitted (sprite: SkinPart, length: number): SkinPart {
  const { rows, pivotA, pivotB } = sprite
  if (rows === undefined || pivotA === undefined || pivotB === undefined) return sprite
  const drawn = spanOf(sprite)
  const target = Math.max(1, Math.round(Math.max(length, MIN_FIT * drawn)))
  if (Math.abs(Math.max(length, MIN_FIT * drawn) - drawn) < 1 || drawn < 1) return sprite
  const fit = rows.map(row => {
    const cells = [...row]
    const before = cells.slice(0, pivotA[0])
    const after = cells.slice(pivotB[0])
    const middle = Array.from({ length: target }, (_, i) => cells[pivotA[0] + Math.floor(i * drawn / target)])
    return [...before, ...middle, ...after].join('')
  })
  return { ...sprite, rows: fit, pivotB: [pivotA[0] + target, pivotB[1]] }
}
