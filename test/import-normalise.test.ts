import { test } from 'node:test'
import assert from 'node:assert/strict'
import { boxOf, crop } from '../src/benchmark/frames.ts'
import type { Box } from '../src/benchmark/frames.ts'
import { SKINNED_HUMANOIDS } from '../src/export/record.ts'
import { createImage, getPixel, setPixel, TRANSPARENT } from '../src/image.ts'
import type { Image } from '../src/image.ts'
import { normalise } from '../src/import/normalise.ts'
import type { Normalised, Source } from '../src/import/normalise.ts'
import { checkered, damaged, plain, standingViews } from './import-fixtures.ts'
import type { Damage } from './import-fixtures.ts'

const GREEN = plain(0x40b060)
const MOST_CHANGED = 0.01
const DIFFERENT: Damage[] = [
  { factor: 3, blur: 3, noise: 4, background: GREEN },
  { factor: 2, blur: 2, background: plain(0xd040c0) },
  { factor: 5, blur: 3, noise: 6, background: checkered(16) },
  { factor: 4, blur: 4, noise: 4, background: GREEN },
  { factor: 6, blur: 3, noise: 6, background: plain(0xd040c0) }
]

function trimmed (image: Image): Image {
  return crop(image, boxOf([image]) as Box)
}

function changedShare (original: Image, recovered: Image): number {
  const [a, b] = [trimmed(original), trimmed(recovered)]
  let [changed, drawn] = [0, 0]
  for (let y = 0; y < Math.max(a.height, b.height); y++) {
    for (let x = 0; x < Math.max(a.width, b.width); x++) {
      const colour = getPixel(a, x, y)
      if (colour !== TRANSPARENT) drawn++
      if (colour !== getPixel(b, x, y)) changed++
    }
  }
  return changed / drawn
}

function coloursOf (views: Array<{ image: Image }>): Set<number> {
  const found = new Set<number>()
  for (const { image } of views) {
    for (let i = 0; i < image.width * image.height; i++) {
      found.add(getPixel(image, i % image.width, Math.floor(i / image.width)))
    }
  }
  found.delete(TRANSPARENT)
  return found
}

function damagedViews (views: Source[], damage: (view: number) => Damage): Source[] {
  return views.map(({ name, image }, i) => ({ name, image: damaged(image, damage(i), i + 1) }))
}

function heightsHold (originals: Source[], views: Normalised['views']): boolean {
  return views.every(({ height }, i) => height === trimmed(originals[i].image).height)
}

function outlined (width: number, height: number, inside: (x: number, y: number) => number): Image {
  const image = createImage(width + 16, height + 16)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const edge = x === 0 || y === 0 || x === width - 1 || y === height - 1
      setPixel(image, x + 8, y + 8, edge ? 0x101020 : inside(x, y))
    }
  }
  return image
}

const whiteFigure = outlined(24, 32, (x, y) => y % 7 === 0 && x % 5 < 3 ? 0xc03030 : 0xffffff)

for (const character of SKINNED_HUMANOIDS) {
  const originals = standingViews(character)

  test(`${character}: clean sprites pass through byte for byte`, () => {
    normalise(originals).views.forEach(({ image, kind }, i) => {
      assert.equal(kind, 'sprite')
      assert.deepEqual(image, originals[i].image)
    })
  })

  test(`${character}: sprites upscaled 3x with blur and a background come back within 1%`, () => {
    for (const background of [GREEN, checkered(8)]) {
      const { views } = normalise(damagedViews(originals, () => ({ factor: 3, blur: 3, background })))
      views.forEach(({ name, image }, i) => {
        const share = changedShare(originals[i].image, image)
        assert.ok(share <= MOST_CHANGED, `${name}: ${(100 * share).toFixed(2)}% of the pixels changed`)
      })
    }
  })

  test(`${character}: views damaged differently agree when normalised together and not one by one`, () => {
    const sources = damagedViews(originals, i => DIFFERENT[i])
    const together = normalise(sources)
    assert.deepEqual(together.views.map(view => view.scale), DIFFERENT.map(damage => damage.factor))
    assert.ok(heightsHold(originals, together.views), `heights ${together.views.map(view => view.height)}`)
    const most = coloursOf(originals).size
    assert.ok(coloursOf(together.views).size <= most, `${coloursOf(together.views).size} colours, not ${most}`)
    assert.ok(coloursOf(sources.flatMap(source => normalise([source]).views)).size > most)
  })
}

test('a view of another height is reported, not resized', () => {
  const [front, ...others] = standingViews('knight')
  const tall = trimmed(front.image)
  const short = crop(tall, { left: 0, top: 12, right: tall.width - 1, bottom: tall.height - 1 })
  const { views } = normalise([{ name: 'front', image: short }, ...others])
  assert.match(views[0].problems.join(), /px tall where the other views share/)
  assert.deepEqual(views.slice(1).flatMap(view => view.problems), [])
})

test('an illustration without a pixel grid is reported as such', () => {
  const image = createImage(200, 300)
  for (let y = 20; y < 280; y++) {
    for (let x = 0; x < 200; x++) {
      const inside = ((x - 100) / 70) ** 2 + ((y - 150) / 125) ** 2 <= 1
      if (inside) setPixel(image, x, y, (x << 16) | (Math.floor(y / 2) << 8) | (255 - x))
    }
  }
  const [view] = normalise([{ name: 'front', image }]).views
  assert.equal(view.kind, 'no grid')
  assert.deepEqual(view.problems, ['no pixel grid found'])
})

test('white art on a white checkerboard keeps its white', () => {
  const image = damaged(whiteFigure, { factor: 4, background: checkered(16) })
  const [view] = normalise([{ name: 'front', image }]).views
  assert.equal(changedShare(whiteFigure, view.image), 0)
})

test('white art on plain white keeps its white and says the background is in doubt', () => {
  const image = damaged(whiteFigure, { factor: 4, background: plain(0xffffff) })
  const [view] = normalise([{ name: 'front', image }]).views
  assert.equal(changedShare(whiteFigure, view.image), 0)
  assert.match(view.problems.join(), /background's colour lies inside the character/)
})

test('flat art upscaled exactly is not taken for a native sprite', () => {
  const flat = outlined(17, 32, (x, y) => x === 8 ? 0x202040 : y < 8 ? 0xe0b090 : y < 20 ? 0x3050a0 : 0x704020)
  for (const factor of [2, 4, 8]) {
    const [view] = normalise([{ name: 'front', image: damaged(flat, { factor }) }]).views
    assert.equal(view.scale, factor)
    assert.equal(changedShare(flat, view.image), 0)
  }
})

test('a sprite that nearly fills its frame keeps its outline', () => {
  const full = trimmed(outlined(40, 40, () => 0x40a060))
  for (const [x, y] of [[0, 0], [39, 0], [0, 39], [39, 39]]) setPixel(full, x, y, TRANSPARENT)
  assert.deepEqual(normalise([{ name: 'front', image: full }]).views[0].image, full)
})

test('a large smooth picture with noise gives its scale', () => {
  const [front] = standingViews('knight')
  const image = damaged(front.image, { factor: 14, blur: 14, noise: 4, background: GREEN })
  const [view] = normalise([{ name: 'front', image }]).views
  assert.equal(view.scale, 14)
  assert.equal(view.height, trimmed(front.image).height)
})

test('a view with a weak grid is read at the height the other views share', () => {
  const originals = standingViews('rogue')
  const weak: Damage = { factor: 2, blur: 3, background: GREEN }
  const sources = damagedViews(originals, i => i === 0 ? weak : { factor: 3, blur: 3, background: GREEN })
  assert.equal(normalise([sources[0]]).views[0].kind, 'no grid')
  const { views } = normalise(sources)
  assert.ok(Math.abs(views[0].height - trimmed(originals[0].image).height) <= 1)
  assert.match(views[0].problems.join(), /grid is faint/)
  assert.deepEqual(views.slice(1).flatMap(view => view.problems), [])
})

test('blur wider than an art pixel is reported, not guessed at', () => {
  const { views } = normalise(damagedViews(standingViews('rogue'), () => ({ factor: 2, blur: 3, background: GREEN })))
  assert.ok(views.every(view => view.problems.includes('no pixel grid found')))
})

test('a stray mark does not count in the height', () => {
  const originals = standingViews('knight')
  const marked = originals.map(({ name, image }) => {
    const copy = createImage(image.width, image.height + 20)
    copy.data.set(image.data)
    setPixel(copy, 3, image.height + 15, 0xffffff)
    return { name, image: copy }
  })
  for (const damage of [{ factor: 4 }, { factor: 4, background: GREEN }]) {
    const { views } = normalise(damagedViews(marked, () => damage))
    assert.ok(heightsHold(originals, views))
    assert.ok(views.every(view => view.problems.length === 0 && /detached mark/.test(view.notes.join())))
  }
})

test('a noisy view does not change the colours of clean ones', () => {
  const originals = standingViews('dwarf')
  const noisy = damagedViews(originals, () => ({ factor: 3, noise: 12, background: GREEN }))[0]
  const { views } = normalise([noisy, ...originals.slice(1)])
  views.slice(1).forEach(({ image }, i) => assert.equal(changedShare(originals[i + 1].image, image), 0))
})

test('a reduced palette and a sheet of several figures are reported', () => {
  const rich = outlined(24, 32, (x, y) => (x % 8 * 30 << 16) | (y % 6 * 40 << 8))
  const { palette, coloursFound } = normalise([{ name: 'front', image: rich }], { colours: 16 })
  assert.equal(palette.length, 16)
  assert.ok(coloursFound > 16)
  const sheet = createImage(whiteFigure.width * 2, whiteFigure.height)
  for (let i = 0; i < sheet.width * sheet.height; i++) {
    const [x, y] = [i % sheet.width, Math.floor(i / sheet.width)]
    setPixel(sheet, x, y, getPixel(whiteFigure, x % whiteFigure.width, y))
  }
  assert.match(normalise([{ name: 'front', image: sheet }]).views[0].problems.join(), /2 separate figures/)
})
