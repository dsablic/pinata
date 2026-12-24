import { join } from 'node:path'
import { loadCharacter, readJson } from '../src/formats/character.ts'
import type { Character } from '../src/formats/character.ts'
import { validateSkin, VIEWS } from '../src/formats/skin.ts'
import type { Skin } from '../src/formats/skin.ts'
import { createImage, getPixel, setPixel, TRANSPARENT, upscale } from '../src/image.ts'
import type { Image } from '../src/image.ts'
import type { Source } from '../src/import/normalise.ts'
import { CAPE_JOINTS } from '../src/import/cape.ts'
import { JOINTS } from '../src/import/points.ts'
import type { Point } from '../src/import/points.ts'
import { posedMannequin, restPose } from '../src/motion/pose.ts'
import { fitCamera, project } from '../src/raster/camera.ts'
import { toWorld } from '../src/sim/body.ts'
import { renderSkinnedLayers } from '../src/style/skins.ts'

export type Damage = { factor: number, background?: (x: number, y: number) => number, blur?: number, noise?: number }

const EXAMPLES = join(import.meta.dirname, '..', 'examples')

function topOver (image: Image, [x]: Point): Point {
  let y = 0
  while (y < image.height && getPixel(image, x, y) === TRANSPARENT) y++
  return [x, y]
}

const HEADS = ['helmet', 'hood', 'head']

function neckOf (image: Image, [x, y]: Point, partAt: Standing['partAt']): Point {
  const rows = Array.from({ length: image.height }, (_, row) => row)
  return [x, Math.max(y, ...rows.filter(row => HEADS.includes(partAt(x, row) ?? '')))]
}

export type Standing = Source & {
  points: Record<string, Point>
  cape: Record<string, Point>
  pointsOf: (joints: string[]) => Record<string, Point>
  partAt: (x: number, y: number) => string | undefined
}

export function standingViews (name: string, targetHeightPx = 48): Standing[] {
  const character = loadCharacter(join(EXAMPLES, name)).value as Character
  const skin = validateSkin(readJson(character.dir, 'skin.json', [])).value as Skin
  return VIEWS.map((view, i) => {
    const yaw = i * Math.PI / 4
    const root = { position: [0, 0, 0] as [number, number, number], yaw }
    const turned = Object.entries(restPose(character.mannequin)).map(([joint, p]) => {
      return [joint, toWorld(p, { ...root, velocity: [0, 0, 0], angularVelocity: 0 })]
    })
    const pose = Object.fromEntries(turned)
    const fit = { azimuthDeg: 0, elevationDeg: 14, targetHeightPx, margin: 6 }
    const camera = fitCamera(posedMannequin(character.mannequin, pose), fit)
    const drawn = renderSkinnedLayers({ mannequin: character.mannequin, pose, skin, camera, yaw })
    const { image, owner, parts } = drawn
    const partAt = (x: number, y: number): string | undefined => parts[owner![y * image.width + x]]?.name
    const pointsOf = (joints: string[]): Record<string, Point> => {
      return Object.fromEntries(joints.filter(joint => pose[joint] !== undefined).map((joint): [string, Point] => {
        const { x, y } = project(camera, pose[joint])
        return [joint, [Math.floor(x), Math.floor(y)]]
      }))
    }
    const [points, cape] = [JOINTS, CAPE_JOINTS].map(pointsOf)
    const [neck, top] = [neckOf(image, points.head, partAt), topOver(image, points.head)]
    return { name: view, image, partAt, pointsOf, cape, points: { ...points, head: neck, headTop: top } }
  })
}

export function randomFrom (seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ state >>> 15, 1 | state)
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t
    return ((t ^ t >>> 14) >>> 0) / 4294967296
  }
}

function blurred (image: Image, width: number): Image {
  const [before, after] = [Math.floor(width / 2), Math.ceil(width / 2) - 1]
  const out = createImage(image.width, image.height)
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const sums = [0, 0, 0, 0]
      let count = 0
      for (let ny = Math.max(0, y - before); ny <= Math.min(image.height - 1, y + after); ny++) {
        for (let nx = Math.max(0, x - before); nx <= Math.min(image.width - 1, x + after); nx++) {
          for (let k = 0; k < 4; k++) sums[k] += image.data[(ny * image.width + nx) * 4 + k]
          count++
        }
      }
      out.data.set(sums.map(sum => Math.round(sum / count)), (y * image.width + x) * 4)
    }
  }
  return out
}

export function damaged (image: Image, { factor, background, blur = 1, noise = 0 }: Damage, seed = 1): Image {
  const big = upscale(image, factor)
  if (background !== undefined) {
    for (let i = 0; i < big.width * big.height; i++) {
      if (big.data[i * 4 + 3] !== 0) continue
      const rgb = background(i % big.width, Math.floor(i / big.width))
      big.data.set([rgb >> 16, rgb >> 8 & 0xff, rgb & 0xff, 255], i * 4)
    }
  }
  const soft = blur === 1 ? big : blurred(big, blur)
  const random = randomFrom(seed)
  for (let i = 0; i < soft.data.length; i++) {
    if (i % 4 !== 3) soft.data[i] = soft.data[i] + Math.round((random() * 2 - 1) * noise)
  }
  return soft
}

export const plain = (rgb: number) => (): number => rgb
export const checkered = (size: number) => (x: number, y: number): number => {
  return (Math.floor(x / size) + Math.floor(y / size)) % 2 === 0 ? 0xffffff : 0xcccccc
}

export const EYE = 0x203080

export function illustrated ({ name, image, points: small }: Standing, factor = 12, eye = 0.7): Standing {
  const points = Object.fromEntries(Object.entries(small).map(([joint, [x, y]]): [string, Point] => {
    return [joint, [x * factor, y * factor]]
  }))
  const out = createImage(image.width * factor, image.height * factor)
  const line = (from: string, to: string, radius: number, rgb: number): void => {
    const [[ax, ay], [bx, by]] = [points[from], points[to]]
    const [dx, dy] = [bx - ax, by - ay]
    for (let i = 0; i < out.width * out.height; i++) {
      const [x, y] = [i % out.width, Math.floor(i / out.width)]
      const along = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)))
      if (Math.hypot(x - ax - along * dx, y - ay - along * dy) <= radius * factor) setPixel(out, x, y, rgb)
    }
  }
  for (const side of ['L', 'R']) {
    line(`hip${side}`, `ankle${side}`, 3, 0x4060c0)
    line(`ankle${side}`, `toe${side}`, 2.5, 0x704020)
    line(`shoulder${side}`, `wrist${side}`, 2.5, 0xd04040)
    line(`wrist${side}`, `hand${side}`, 2.5, 0xf0c090)
  }
  line('chest', 'pelvis', 6, 0xd04040)
  const [top, neck] = [points.headTop, points.head]
  points.skull = [neck[0], Math.round((top[1] + neck[1]) / 2)]
  line('skull', 'skull', (neck[1] - top[1]) / 2 / factor, 0xf0c090)
  for (const dx of [-3, 3]) {
    points.eye = [points.skull[0] + dx * factor, points.skull[1]]
    line('eye', 'eye', eye, EYE)
  }
  delete points.skull
  delete points.eye
  return { name, image: out, points, cape: {}, pointsOf: () => ({}), partAt: () => undefined }
}
