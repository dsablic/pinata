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

export function noiseOf (image: Image): number {
  const steps: number[] = []
  for (let y = 0; y < image.height; y++) {
    for (let x = 1; x < image.width; x++) {
      if (isClear(image, x, y) || isClear(image, x - 1, y)) continue
      steps.push(hypotOf(rgbAt(image, x, y), rgbAt(image, x - 1, y)))
    }
  }
  steps.sort((a, b) => a - b)
  return (steps[Math.floor(steps.length / 4)] ?? 0) / QUARTILE_OF_NOISE
}
