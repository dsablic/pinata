import { MAX_COLOURS, MAX_SPRITE_SIZE } from '../formats/skin.ts'
import type { Image } from '../image.ts'
import { convert } from './convert.ts'
import type { Converted, Figure } from './convert.ts'
import { NO_GRID, OTHER_HEIGHT } from './normalise.ts'
import type { NormalisedView } from './normalise.ts'
import type { Point } from './points.ts'

export type LostDetail = { view: string, near: string, at: Point, rgb: number, keptAt?: number }
export type Sized = { height: number, images: Image[] }
export type Conversion = { height: number, native: boolean, names: string[], sheet: Sized[], lost: LostDetail[] }
type Resized = { views: NormalisedView[], conversion: Conversion }
export type Subject = { view: NormalisedView, figure: Figure, points: Record<string, Point> }

export const DEFAULT_HEIGHT = 48
const COMPARED = [48, 64]

function nearestJoint (points: Record<string, Point>, [x, y]: Point): string {
  const away = (joint: string): number => Math.hypot(points[joint][0] - x, points[joint][1] - y)
  return Object.keys(points).reduce((best, joint) => away(joint) < away(best) ? joint : best)
}

export function conversionOf (subjects: Subject[], height: number): Resized {
  const smallest = Math.min(...subjects.map(({ figure }) => figure.tall))
  const heights = [...new Set([height, ...COMPARED])].filter(one => one <= smallest).sort((a, b) => a - b)
  const made = new Map(heights.map((one): [number, Converted[]] => {
    return [one, convert(subjects.map(({ figure }) => figure), one, MAX_COLOURS)]
  }))
  const chosen = made.get(height) as Converted[]
  const views = subjects.map(({ view }, i): NormalisedView => {
    const { image, scale, origin } = chosen[i]
    return {
      ...view,
      image,
      unreduced: image,
      kind: 'converted',
      scale: view.scale * scale,
      origin: [0, 1].map(k => view.origin[k] + view.scale * origin[k]) as Point,
      height,
      problems: view.problems.filter(problem => problem !== NO_GRID && !problem.includes(OTHER_HEIGHT))
    }
  })
  const lost = subjects.flatMap(({ view, points }, i) => chosen[i].lost.map(({ at, rgb }): LostDetail => {
    const source = [0, 1].map(k => Math.floor(view.origin[k] + view.scale * (at[k] + 0.5))) as Point
    const keptAt = heights.find(one => one > height && !(made.get(one) as Converted[])[i].lost.some(other => {
      return other.at.join() === at.join()
    }))
    return { view: view.name, near: nearestJoint(points, source), at: source, rgb, keptAt }
  }))
  const sheet = heights.map(one => ({ height: one, images: (made.get(one) as Converted[]).map(({ image }) => image) }))
  const native = subjects.every(({ view, figure }) => view.kind !== 'no grid' && figure.tall <= MAX_SPRITE_SIZE)
  return { views, conversion: { height, native, names: subjects.map(({ view }) => view.name), sheet, lost } }
}
