import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Clip } from '../src/benchmark/frames.ts'
import { numbersOf, reactions } from '../src/benchmark/numbers.ts'
import { createImage, setPixel } from '../src/image.ts'
import type { Image } from '../src/image.ts'

function figure (foot: number, arm = 0): Image {
  const image = createImage(40, 20)
  for (let y = 0; y < 16; y++) setPixel(image, 20, y, 0x112233)
  for (let y = 16; y < 20; y++) for (let x = 0; x < 3; x++) setPixel(image, foot + x, y, 0x445566 + x)
  for (let x = 0; x < arm; x++) setPixel(image, 21 + x, 5, 0x778899)
  return image
}

const clipOf = (name: string, frames: Image[], fps = 12): Clip => ({ name, frames, fps })

test('a held picture counts as a held step and not as another pose, and a loop counts its last step', () => {
  const frames = [figure(10), figure(10), figure(10, 4), figure(10)]
  const looped = numbersOf(clipOf('x-idle', frames))
  assert.equal(looped.posesPerSecond, 6)
  for (const name of ['idle', 'walk', 'run', 'move']) assert.equal(numbersOf(clipOf(`x-${name}`, frames)).held, 0.5)
  assert.equal(numbersOf(clipOf('x-jump', frames)).held, 1 / 3)
})

test('a foot moving back at a steady pace does not slip, and one that stops halfway does', () => {
  const steady = numbersOf(clipOf('x-attack', [20, 18, 16, 14, 12].map(at => figure(at))))
  const uneven = numbersOf(clipOf('x-attack', [20, 18, 18, 14, 12].map(at => figure(at))))
  assert.equal(steady.slip, 0)
  assert.equal(uneven.slip, (2 + 2) / 4 / 20)
})

test('one large change among small ones is a pop, at any size of the small ones', () => {
  const popOf = (arms: number[]): number => numbersOf(clipOf('x-attack', arms.map(arm => figure(10, arm)))).pop
  assert.ok(popOf([0, 1, 2, 3, 4]) < 1.2)
  assert.ok(popOf([0, 1, 2, 14, 15]) > 5)
})

test('a number is kept only if it is worse on the damaged copy', () => {
  const seenIn = (frames: Image[]): Record<string, boolean> => {
    return Object.fromEntries(reactions([clipOf('warrior-run', frames)]).map(({ number, isSeen }) => [number, isSeen]))
  }
  const moving = [0, 1, 2, 3, 4, 5].map(arm => figure(10, arm))
  assert.deepEqual(seenIn(moving), { posesPerSecond: true, held: true, slip: true })
  assert.deepEqual(seenIn(moving.map(() => figure(10))), { posesPerSecond: false, held: false, slip: true })
})
