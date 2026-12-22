import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { boxOf, crop } from '../src/benchmark/frames.ts'
import type { Box } from '../src/benchmark/frames.ts'
import { loadCharacter } from '../src/formats/character.ts'
import { biped } from '../src/formats/starter.ts'
import { createImage, getPixel, parseHex, setPixel, TRANSPARENT, upscale } from '../src/image.ts'
import type { Image } from '../src/image.ts'
import { importCharacter } from '../src/import/character.ts'
import type { Imported } from '../src/import/character.ts'
import { bonesOf, cutParts, widthsOf } from '../src/import/cut.ts'
import { figuresOf } from '../src/import/figures.ts'
import { camera } from '../src/import/fit.ts'
import { validateMarks } from '../src/import/points.ts'
import type { Marks, Point } from '../src/import/points.ts'
import { add, sub } from '../src/math/vec.ts'
import type { Vec3 } from '../src/math/vec.ts'
import { freshPainting, paintSprite } from '../src/page/sprite.ts'
import { encodePng } from '../src/png/encode.ts'
import { runImport } from '../src/tool/import.ts'
import { turnToWorld } from '../src/world/yaw.ts'
import { standingViews } from './import-fixtures.ts'
import type { Standing } from './import-fixtures.ts'

const KNIGHT = standingViews('knight')
const MOST_CHANGED = 0.02
const SAME_PART: Record<string, string> = {
  helmet: 'head',
  hips: 'torso',
  handL: 'forearmL',
  handR: 'forearmR',
  pauldronL: 'upperArmL',
  pauldronR: 'upperArmR'
}

function marksOf (views: Standing[], scale = 1): Marks {
  const grown = ([x, y]: Point): Point => [x * scale + Math.floor(scale / 2), y * scale + Math.floor(scale / 2)]
  return {
    name: 'imported',
    views: Object.fromEntries(views.map(({ name, points }) => [name, {
      image: `${name}.png`,
      points: Object.fromEntries(Object.entries(points).map(([joint, at]) => [joint, grown(at)]))
    }]))
  }
}

function drawn ({ look }: Imported, yaw: number, painting = freshPainting(), width = 160, bend = still): Image {
  const joints = Object.fromEntries(Object.entries(look.skin.mannequin.joints).map(([joint, at]) => {
    return [joint, turnToWorld(bend(joint, at), yaw)]
  }))
  const box = { ...camera, width, height: 160, baseline: 140 }
  return paintSprite(look, painting, box, { joints, curves: {}, anchor: [0, 0, 0], yaw }).image
}

function still (_: string, at: Vec3): Vec3 {
  return at
}

function rowsOf (image: Image, flip = false): string[] {
  return Array.from({ length: image.height }, (_, y) => {
    const row = Array.from({ length: image.width }, (_, x) => getPixel(image, x, y))
    return (flip ? row.reverse() : row).join()
  })
}

function trimmed (image: Image): Image {
  return crop(image, boxOf([image]) as Box)
}

function edited (view: Standing, paint: (image: Image) => void): Standing {
  const image = crop(view.image, { left: 0, top: 0, right: view.image.width - 1, bottom: view.image.height - 1 })
  paint(image)
  return { ...view, image }
}

function bar (image: Image, x0: number, y0: number, width: number, height: number): void {
  for (let y = y0; y < y0 + height; y++) for (let x = x0; x < x0 + width; x++) setPixel(image, x, y, 0x808080)
}

const IMPORTED = importCharacter(marksOf(KNIGHT), KNIGHT)

test('a character imported from its five views stands as it was drawn', () => {
  assert.equal(IMPORTED.roundTrip.length, 5)
  for (const { view, changed } of IMPORTED.roundTrip) assert.ok(changed <= MOST_CHANGED, `${view}: ${changed}`)
})

test('the resting art is the same in a box of odd width and at another scale', () => {
  for (const [i, { name, image }] of KNIGHT.entries()) {
    const odd = drawn(IMPORTED, i * Math.PI / 4, freshPainting(), 161)
    assert.deepEqual(rowsOf(trimmed(odd)), rowsOf(trimmed(image)), name)
  }
  const { look } = IMPORTED
  const { joints } = look.skin.mannequin
  const box = { ...camera, pixelsPerUnit: 40, width: 200, height: 200, baseline: 180 }
  const large = paintSprite(look, freshPainting(), box, { joints, curves: {}, anchor: [0, 0, 0], yaw: 0 }).image
  assert.deepEqual(rowsOf(trimmed(large)), rowsOf(trimmed(KNIGHT[0].image)))
})

test('facing left at rest is the mirror image of facing right', () => {
  for (const view of [1, 2, 3]) {
    const [right, left] = [1, -1].map(way => trimmed(drawn(IMPORTED, way * view * Math.PI / 4)))
    assert.deepEqual(rowsOf(left, true), rowsOf(right))
  }
})

test('turning on the way to a view leaves nothing behind in it', () => {
  const painting = freshPainting()
  for (const yaw of [0, Math.PI / 4]) drawn(IMPORTED, yaw, painting)
  assert.deepEqual(rowsOf(drawn(IMPORTED, Math.PI / 2, painting)), rowsOf(drawn(IMPORTED, Math.PI / 2)))
})

test('the cut gives most pixels to the part they were drawn for', () => {
  const { parts } = biped()
  const names = new Set(parts.map(({ name }) => name))
  const shares = KNIGHT.map(({ name, image, points, partAt }) => {
    const owned = cutParts(image, bonesOf(parts, points, widthsOf(points, 48)))
    const judged = [...owned].flatMap(([part, pixels]) => [...pixels].flatMap(at => {
      const source = partAt(at % image.width, Math.floor(at / image.width)) ?? ''
      const drawnFor = SAME_PART[source] ?? source
      return names.has(drawnFor) ? [drawnFor === part] : []
    }))
    return { name, share: judged.filter(Boolean).length / judged.length }
  })
  for (const { name, share } of shares) assert.ok(share >= 0.6, `${name}: ${share}`)
  assert.ok(shares.reduce((sum, { share }) => sum + share, 0) / shares.length >= 0.75, JSON.stringify(shares))
})

test('points on enlarged art cut off its grid land on the same art pixels', () => {
  const cropped = (view: Standing): Standing => {
    const large = upscale(view.image, 4)
    const image = crop(large, { left: 3, top: 2, right: large.width - 1, bottom: large.height - 1 })
    const points = Object.entries(view.points).map(([joint, [x, y]]): [string, Point] => {
      return [joint, [4 * x + 2 - 3, 4 * y + 2 - 2]]
    })
    return { ...view, image, points: Object.fromEntries(points) }
  }
  const large = KNIGHT.map(cropped)
  assert.deepEqual(importCharacter(marksOf(large), large).files, IMPORTED.files)
})

test('a raised arm goes where the rig puts it and uncovers a filled body', () => {
  const { shoulderR, wristR } = IMPORTED.look.skin.mannequin.joints
  const raise = (joint: string, at: Vec3): Vec3 => {
    return ['elbowR', 'wristR', 'handR'].includes(joint) ? [at[0], 2 * shoulderR[1] - at[1], at[2]] : at
  }
  const [raised, rest] = [drawn(IMPORTED, 0, freshPainting(), 160, raise), drawn(IMPORTED, 0)]
  const [x, y] = IMPORTED.look.skin.skin.views!.front.joints!.wristR
  const lifted = y - Math.round(2 * (shoulderR[1] - wristR[1]) * camera.pixelsPerUnit * camera.up[1])
  const near = (image: Image): number => Array.from({ length: 25 }, (_, i) => {
    return getPixel(image, 80 + x + i % 5 - 2, 140 + lifted + Math.floor(i / 5) - 2)
  }).filter(rgb => rgb !== TRANSPARENT).length
  assert.ok(near(raised) >= near(rest) + 5, `${near(raised)} against ${near(rest)} pixels at the raised wrist`)
  const bare = Array.from({ length: 160 * 160 }, (_, i): Point => [i % 160, Math.floor(i / 160)]).filter(([px, py]) => {
    const across = Array.from({ length: 24 }, (_, k) => getPixel(raised, px + k - 12, py))
    return getPixel(raised, px, py) === TRANSPARENT && getPixel(rest, px, py) !== TRANSPARENT &&
      [across.slice(0, 12), across.slice(13)].every(side => side.some(rgb => rgb !== TRANSPARENT))
  })
  assert.ok(bare.length <= 6, `${bare.length} hole pixels`)
})

function looseShare (image: Image): number {
  const { regions } = figuresOf(image)
  return regions.slice(1).reduce((sum, region) => sum + region.length, 0) / regions[0].length
}

function twisted (degrees: number): typeof still {
  const { chest } = IMPORTED.look.skin.mannequin.joints
  const angle = degrees * Math.PI / 180
  return (joint, at) => /^(shoulder|elbow|wrist|hand)/.test(joint)
    ? add(chest, turnToWorld(sub(at, chest), angle))
    : at
}

test('arms stay on the body when the shoulders twist', () => {
  for (const degrees of [-70, -40, 40, 70]) {
    for (const yaw of [Math.PI / 2, -Math.PI / 2]) {
      const share = looseShare(drawn(IMPORTED, yaw, freshPainting(), 160, twisted(degrees)))
      assert.ok(share <= looseShare(drawn(IMPORTED, yaw)) + 0.01, `${degrees} degrees at ${yaw}: ${share} loose`)
    }
  }
})

test('an arm reaching forward is before the body from the front and behind it from the back', () => {
  const { shoulderR } = IMPORTED.look.skin.mannequin.joints
  const reach = (joint: string, at: Vec3): Vec3 => {
    const forward: Record<string, number> = { elbowR: 0.2, wristR: 0.4, handR: 0.45 }
    return forward[joint] === undefined ? at : [shoulderR[0] / 3, shoulderR[1] - 0.15, forward[joint]]
  }
  const orderAt = (yaw: number): string[] => {
    const painting = freshPainting()
    drawn(IMPORTED, yaw, painting, 160, reach)
    return painting.order
  }
  const isOver = (order: string[], part: string): boolean => order.indexOf(part) > order.indexOf('torso')
  assert.ok(isOver(orderAt(0), 'forearmR'))
  assert.ok(!isOver(orderAt(Math.PI), 'forearmR'))
  assert.ok(isOver(orderAt(Math.PI), 'forearmL'))
})

test('a bent leg is one shape with one closed outline', () => {
  const { hipR, kneeR, ankleR } = IMPORTED.look.skin.mannequin.joints
  const [thigh, shin] = [hipR[1] - kneeR[1], kneeR[1] - ankleR[1]]
  const bend = (joint: string, at: Vec3): Vec3 => {
    const knee: Vec3 = [hipR[0], hipR[1] - 0.7 * thigh, hipR[2] + 0.7 * thigh]
    if (joint === 'kneeR') return knee
    if (joint === 'ankleR') return [knee[0], knee[1] - 0.7 * shin, knee[2] - 0.7 * shin]
    return joint === 'toeR' ? [knee[0], knee[1] - shin, knee[2] - 0.5 * shin] : at
  }
  const { skin } = IMPORTED.look.skin
  const lines = new Set((skin.lines ?? []).map(key => parseHex(skin.palette[key])))
  const image = drawn(IMPORTED, Math.PI / 2, freshPainting(), 160, bend)
  const [left, foot] = [80, 140]
  const edges: number[] = []
  for (let y = foot - 14; y < foot; y++) {
    for (let x = left - 20; x < left + 20; x++) {
      const beside = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dy]) => getPixel(image, x + dx, y + dy))
      if (getPixel(image, x, y) !== TRANSPARENT && beside.includes(TRANSPARENT)) edges.push(getPixel(image, x, y))
    }
  }
  const open = edges.filter(rgb => !lines.has(rgb)).length
  assert.ok(edges.length > 20 && open <= 0.05 * edges.length, `${open} of ${edges.length} edge pixels have no outline`)
})

test('both feet stand on the ground in a view the art lacks', () => {
  const lift = 3
  const side = KNIGHT.filter(({ name }) => name === 'side').map(view => {
    const raised = edited(view, image => {
      for (let i = 0; i < image.width * image.height; i++) {
        const [x, y] = [i % image.width, Math.floor(i / image.width)]
        if (view.partAt(x, y) !== 'footL') continue
        setPixel(image, x, y - lift, getPixel(view.image, x, y))
        setPixel(image, x, y, TRANSPARENT)
      }
    })
    const [ankleL, toeL] = [view.points.ankleL, view.points.toeL].map(([x, y]): Point => [x, y - lift])
    return { ...raised, points: { ...view.points, ankleL, toeL } }
  })
  const { look } = importCharacter(marksOf(side), side)
  const { joints, parts } = look.skin.skin.views!.frontSide
  const soles = ['L', 'R'].map(which => {
    const { rows, pivotA } = parts[`foot${which}`]
    return joints![`ankle${which}`][1] + rows!.length - pivotA![1]
  })
  for (const sole of soles) assert.ok(Math.abs(sole) <= 1, `soles at ${soles}`)
})

test('the head stays upright when its bone tilts', () => {
  const tilt = (joint: string, at: Vec3): Vec3 => joint === 'headTop' ? [at[0] + 0.4, at[1] - 0.1, at[2]] : at
  assert.deepEqual(rowsOf(drawn(IMPORTED, 0, freshPainting(), 160, tilt)), rowsOf(drawn(IMPORTED, 0)))
})

test('a weapon below the feet does not lift the rig, and a detached mark is kept', () => {
  const armed = KNIGHT.map(view => edited(view, image => {
    bar(image, view.points.handR[0] - 1, view.points.handR[1], 2, view.points.toeR[1] + 8 - view.points.handR[1])
    bar(image, view.points.headTop[0] - 2, view.points.headTop[1] - 6, 4, 3)
  }))
  const imported = importCharacter(marksOf(armed), armed)
  const { ankleL } = imported.look.skin.mannequin.joints
  assert.ok(Math.abs(ankleL[1] - IMPORTED.look.skin.mannequin.joints.ankleL[1]) <= 0.04, `ankle at ${ankleL[1]}`)
  for (const { view, changed } of imported.roundTrip) assert.equal(changed, 0, view)
})

test('colours lost to the palette count against the round trip', () => {
  const many = KNIGHT.map((view, v) => edited(view, image => {
    for (let i = 0; v === 0 && i < image.width * image.height; i++) {
      const [x, y] = [i % image.width, Math.floor(i / image.width)]
      const rgb = getPixel(image, x, y)
      if (rgb !== TRANSPARENT) setPixel(image, x, y, rgb ^ (x % 4) << 18)
    }
  }))
  const { roundTrip, normalised } = importCharacter(marksOf(many), many)
  assert.ok(normalised.coloursFound > normalised.palette.length)
  assert.ok(roundTrip[0].changed > MOST_CHANGED, `${roundTrip[0].changed}`)
})

test('input that cannot become a character is refused by name', () => {
  const tall = standingViews('knight', 90)
  assert.throws(() => importCharacter(marksOf(tall), tall), /view front is \d+ art pixels tall and at most 64/)
  const changed = (change: (points: Record<string, Point>) => void): Marks => {
    const marks = marksOf(KNIGHT)
    change((marks.views.front as { points: Record<string, Point> }).points)
    return marks
  }
  const off = changed(points => { points.handL = [0, 0] })
  assert.throws(() => importCharacter(off, KNIGHT), /view front: point 'handL' is off the figure/)
  const swapped = changed(points => { [points.hipL, points.hipR] = [points.hipR, points.hipL] })
  assert.throws(() => importCharacter(swapped, KNIGHT), /view front: hipL and hipR are swapped/)
  const wide = KNIGHT.map(view => ({ ...view, image: createImage(view.image.width + 60, view.image.height) }))
  wide.forEach(({ image }, i) => {
    for (let y = 0; y < image.height; y++) {
      for (let x = 0; x < KNIGHT[i].image.width; x++) {
        const rgb = getPixel(KNIGHT[i].image, x, y)
        if (rgb !== TRANSPARENT) setPixel(image, x, y, rgb)
      }
    }
    bar(image, wide[i].points.handL[0], wide[i].points.handL[1], 74, 2)
  })
  assert.throws(() => importCharacter(marksOf(wide), wide), /the maximum is 64x64/)
})

test('a points file names the joint that is unknown, unmarked or malformed', () => {
  const marks = marksOf(KNIGHT.slice(0, 1))
  const { points } = marks.views.front as { points: Record<string, unknown> }
  delete points.kneeL
  points.tail = [1, 2]
  points.hipR = [1]
  Object.assign(marks.views.front as object, { widths: { armL: 5 } })
  const messages = validateMarks(marks).errors.map(({ path, message }) => `${path} ${message}`).join('\n')
  for (const named of [/'kneeL' is marked in no view/, /points\.tail unknown joint/, /points\.hipR expected/, /armL/]) {
    assert.match(messages, named)
  }
})

test('pinata import writes a package that loads, and never into a folder in use', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pinata-import-'))
  try {
    for (const { name, image } of KNIGHT) writeFileSync(join(dir, `${name}.png`), encodePng(image))
    writeFileSync(join(dir, 'points.json'), JSON.stringify(marksOf(KNIGHT)))
    const said: string[] = []
    const io = { out: (line: string) => said.push(line), err: (line: string) => said.push(line) }
    const run = (): number => runImport([join(dir, 'points.json'), join(dir, 'out')], io, name => `pinata ${name}`)
    assert.equal(run(), 0, said.join('\n'))
    assert.deepEqual(loadCharacter(join(dir, 'out')).errors, [])
    assert.equal(run(), 2)
  } finally {
    rmSync(dir, { recursive: true })
  }
})
