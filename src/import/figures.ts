import { createImage } from '../image.ts'
import type { Image } from '../image.ts'

export type Figures = { regions: number[][], main: number[][], tall: number }

const LEAST_MAIN_SHARE = 0.02

type Joined = (a: number, b: number) => boolean

export function regionsOf (image: Image, joined: Joined = () => true): number[][] {
  const { width, height, data } = image
  const seen = new Uint8Array(width * height)
  const regions: number[][] = []
  for (let i = 0; i < seen.length; i++) {
    if (seen[i] === 1 || data[i * 4 + 3] === 0) continue
    const region = [i]
    seen[i] = 1
    for (let head = 0; head < region.length; head++) {
      const [x, y] = [region[head] % width, Math.floor(region[head] / width)]
      for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny++) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx++) {
          const to = ny * width + nx
          if (seen[to] === 1 || data[to * 4 + 3] === 0 || !joined(region[head], to)) continue
          seen[to] = 1
          region.push(to)
        }
      }
    }
    regions.push(region)
  }
  return regions.sort((a, b) => b.length - a.length)
}

export function figuresOf (image: Image): Figures {
  const regions = regionsOf(image)
  const main = regions.filter(region => region.length >= LEAST_MAIN_SHARE * regions[0].length)
  let [top, bottom] = [image.height, -1]
  for (const region of main) {
    for (const at of region) {
      const y = Math.floor(at / image.width)
      top = Math.min(top, y)
      bottom = Math.max(bottom, y)
    }
  }
  return { regions, main, tall: Math.max(0, bottom - top + 1) }
}

export function without (image: Image, regions: number[][]): Image {
  const out = createImage(image.width, image.height)
  out.data.set(image.data)
  for (const at of regions.flat()) out.data.fill(0, at * 4, at * 4 + 4)
  return out
}
