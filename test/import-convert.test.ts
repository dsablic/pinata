import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createImage, getPixel, setPixel, TRANSPARENT } from '../src/image.ts'
import { convert } from '../src/import/convert.ts'
import { okLab } from '../src/import/palette.ts'

const WIDTH = 240
const HEIGHT = 480
const KILT = { top: 260, bottom: 340 }
const SKIN_TONE = [0.98, 1, 0.92]
const KILT_TONE = [1.08, 1, 0.84]

const isKilt = (y: number): boolean => y >= KILT.top && y < KILT.bottom

function warmth (rgb: number): number {
  const [, a, b] = okLab(rgb)
  return a + b
}

test('muted art keeps two hues apart when its shades fill the palette', () => {
  const image = createImage(WIDTH, HEIGHT)
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const light = 30 + 130 * (x + y % 40) / (WIDTH + 40)
      const rgb = (isKilt(y) ? KILT_TONE : SKIN_TONE).map(share => Math.round(share * light))
      setPixel(image, x, y, rgb[0] << 16 | rgb[1] << 8 | rgb[2])
    }
  }
  const [{ image: small, origin, scale }] = convert([{ image, ground: HEIGHT, tall: HEIGHT }], 48, 16)
  const warm: Record<'kilt' | 'skin', number[]> = { kilt: [], skin: [] }
  for (let y = 2; y < small.height - 2; y++) {
    const at = origin[1] + (y + 0.5) * scale
    if (Math.min(Math.abs(at - KILT.top), Math.abs(at - KILT.bottom)) < scale) continue
    for (let x = 3; x < small.width - 3; x++) {
      const rgb = getPixel(small, x, y)
      if (rgb !== TRANSPARENT) warm[isKilt(at) ? 'kilt' : 'skin'].push(warmth(rgb))
    }
  }
  const middle = (values: number[]): number => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]
  const skin = middle(warm.skin)
  const mixed = warm.kilt.filter(value => value <= skin).length / warm.kilt.length
  assert.ok(mixed <= 0.05, `${mixed} of the kilt has the colour of the skin`)
})
