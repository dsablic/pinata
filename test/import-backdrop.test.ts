import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SKINNED_HUMANOIDS } from '../src/export/record.ts'
import { createImage, getPixel, setPixel, TRANSPARENT, upscale } from '../src/image.ts'
import type { Image } from '../src/image.ts'
import { cutBackground } from '../src/import/background.ts'
import { boxOf, crop } from '../src/benchmark/frames.ts'
import type { Point } from '../src/import/points.ts'
import { damaged, plain, standingViews } from './import-fixtures.ts'
import type { Damage } from './import-fixtures.ts'

const FACTOR = 8
const RIM = 2
const MARGIN = 6
const MOST_WRONG = 0.01

type Shade = NonNullable<Damage['background']>

const scaled = ([r, g, b]: number[], share: number): number => {
  return [r, g, b].reduce((rgb, v) => rgb << 8 | Math.min(255, Math.round(v * share)), 0)
}

function floorLit (tone: number[], width: number, height: number): Shade {
  return (x, y) => {
    const fade = 1.06 - 0.16 * y / height
    const away = Math.hypot((x - 0.4 * width) / (0.5 * width), (y - 0.93 * height) / (0.07 * height))
    return scaled(tone, fade * (1 - 0.25 * Math.max(0, 1 - away)))
  }
}

function withMargin (image: Image): Image {
  return crop(image, { left: -MARGIN, top: -MARGIN, right: image.width + MARGIN, bottom: image.height + MARGIN })
}

function wrongShare (truth: Image, cut: Image): number {
  const solid = (image: Image, x: number, y: number): boolean => getPixel(image, x, y) !== TRANSPARENT
  let [wrong, area] = [0, 0]
  for (let y = 0; y < truth.height; y++) {
    for (let x = 0; x < truth.width; x++) {
      const own = solid(truth, x, y)
      if (own) area++
      if (solid(cut, x, y) === own) continue
      const around = [-RIM, 0, RIM].flatMap(dy => [-RIM, 0, RIM].map(dx => solid(truth, x + dx, y + dy)))
      if (around.every(value => value === own)) wrong++
    }
  }
  return wrong / area
}

function cutFrom (image: Image, tone: number[], blur: number, noise = 0): { wrong: number, background: string } {
  const truth = upscale(image, FACTOR)
  const background = floorLit(tone, truth.width, truth.height)
  const found = cutBackground(damaged(image, { factor: FACTOR, background, blur, noise }))
  return { wrong: wrongShare(truth, found.image), background: found.background }
}

const GREY = [186, 183, 174]
const BLUE = [120, 150, 200]

for (const name of SKINNED_HUMANOIDS) {
  test(`${name}: a fading backdrop and a soft floor shadow are cut off`, () => {
    for (const { name: view, image } of standingViews(name)) {
      const damages: [number[], number][] = view === 'front' ? [[GREY, 0], [BLUE, 5]] : [[GREY, 0]]
      for (const [tone, noise] of damages) {
        const { wrong, background } = cutFrom(withMargin(image), tone, 3, noise)
        assert.equal(background, 'uneven')
        assert.ok(wrong <= MOST_WRONG, `${view} on ${tone}: ${wrong} of the figure is wrong`)
      }
    }
  })
}

test('clothes 12 levels from an uneven backdrop keep no hole, and the gap between the legs is cleared', () => {
  const near: Record<string, number[]> = { lighter: [7, 7, 7], yellower: [6, 2, -10], darker: [-7, -7, -7] }
  for (const [name, off] of Object.entries(near)) {
    const image = createImage(40, 60)
    const tone = floorLit(GREY, 40, 60)
    const paint = (x0: number, y0: number, width: number, height: number, rgb?: number): void => {
      for (let y = y0; y < y0 + height; y++) {
        for (let x = x0; x < x0 + width; x++) {
          const beside = [16, 8, 0].map((shift, k) => (tone(39, y) >> shift & 255) + off[k])
          setPixel(image, x, y, rgb ?? scaled(beside, 1))
        }
      }
    }
    paint(14, 6, 12, 22, 0x202028)
    paint(14, 28, 4, 24)
    paint(22, 28, 4, 24)
    paint(12, 52, 16, 3, 0x202028)
    for (const blur of name === 'yellower' ? [1, 2, 4] : [1, 2]) {
      const { wrong } = cutFrom(image, GREY, blur)
      assert.ok(wrong <= MOST_WRONG, `${name}, blur ${blur}: ${wrong} of the figure is wrong`)
    }
  }
})

type Box = [x: number, y: number, width: number, height: number, rgb: number]

function scene (backdrop: Shade, boxes: Box[]): Image {
  const image = createImage(240, 400)
  for (let i = 0; i < image.width * image.height; i++) {
    const [x, y] = [i % image.width, Math.floor(i / image.width)]
    const own = boxes.findLast(([x0, y0, width, height]) => x >= x0 && y >= y0 && x < x0 + width && y < y0 + height)
    setPixel(image, x, y, own?.[4] ?? backdrop(x, y))
  }
  return image
}

const grey = (level: number): number => scaled([1, 1, 1], level)
const fading: Shade = (_, y) => grey(210 - 30 * y / 400)

test('a figure cropped by the edge of the picture is not taken for its backdrop', () => {
  const bodies: Box[] = [[80, 60, 80, 340, grey(140)], [0, 100, 160, 200, grey(150)], [60, 200, 120, 200, 0x0c7824]]
  for (const [i, body] of bodies.entries()) {
    const flat = cutBackground(scene(plain(i === 2 ? 0x14c83c : grey(200)), [body]))
    assert.equal(flat.background, 'plain')
    const cuts = i === 2 ? [flat] : [flat, cutBackground(scene(fading, [body]))]
    const middle: Point = [body[0] + body[2] / 2, body[1] + body[3] - 1]
    for (const { image } of cuts) assert.equal(getPixel(image, ...middle), body[4], `body ${i}`)
  }
})

test('large light clothes inside an outline on an uneven backdrop are kept and reported', () => {
  const light: Shade = (_, y) => grey(250 - 14 * y / 400)
  const clothes: Box[] = [[60, 60, 120, 280, 0x202028], [64, 64, 112, 272, grey(243)]]
  const { image, background, kept } = cutBackground(scene(light, clothes))
  assert.deepEqual([background, kept], ['uneven', true])
  assert.equal(getPixel(image, 120, 200), grey(243))
})

test('a noisy flat backdrop round a tightly cropped figure is still flat', () => {
  for (const { name, image } of standingViews('knight')) {
    const tight = crop(image, boxOf([image]) as NonNullable<ReturnType<typeof boxOf>>)
    for (const tone of [0x303030, 0x808080, 0xffffff]) {
      const picture = damaged(tight, { factor: 3, blur: 3, noise: 12, background: plain(tone) })
      assert.notEqual(cutBackground(picture).background, 'uneven', `${name} on ${tone.toString(16)}`)
    }
  }
})
