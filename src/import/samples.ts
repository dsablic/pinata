import type { Image } from '../image.ts'

export type Rgb = [number, number, number]

export function rgbAt (image: Image, x: number, y: number): Rgb {
  const i = (y * image.width + x) * 4
  return [image.data[i], image.data[i + 1], image.data[i + 2]]
}

export function isClear (image: Image, x: number, y: number): boolean {
  return image.data[(y * image.width + x) * 4 + 3] === 0
}

export function hypotOf (a: Rgb, b: Rgb): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

export function medianOf (values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor((sorted.length - 1) / 2)]
}

export function packed ([r, g, b]: Rgb): number {
  return (r << 16) | (g << 8) | b
}

export function unpacked (rgb: number): Rgb {
  return [rgb >> 16 & 0xff, rgb >> 8 & 0xff, rgb & 0xff]
}

const QUARTILE_OF_NOISE = 1.56

export function noiseFrom (steps: number[]): number {
  steps.sort((a, b) => a - b)
  return (steps[Math.floor(steps.length / 4)] ?? 0) / QUARTILE_OF_NOISE
}

export function noiseOf (image: Image): number {
  const steps: number[] = []
  for (let y = 0; y < image.height; y++) {
    for (let x = 1; x < image.width; x++) {
      if (isClear(image, x, y) || isClear(image, x - 1, y)) continue
      steps.push(hypotOf(rgbAt(image, x, y), rgbAt(image, x - 1, y)))
    }
  }
  return noiseFrom(steps)
}

export function distanceToSegment (c: Rgb, a: Rgb, b: Rgb): number {
  const along = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
  const from = [c[0] - a[0], c[1] - a[1], c[2] - a[2]]
  const length = along[0] ** 2 + along[1] ** 2 + along[2] ** 2
  const dot = along[0] * from[0] + along[1] * from[1] + along[2] * from[2]
  const t = length === 0 ? 0 : Math.min(1, Math.max(0, dot / length))
  return Math.hypot(from[0] - t * along[0], from[1] - t * along[1], from[2] - t * along[2])
}
