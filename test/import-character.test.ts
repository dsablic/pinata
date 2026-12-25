import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
import type { Skin, SkinPart, ViewName } from '../src/formats/skin.ts'
import { bonesOf, cutParts, line, nearFirst, widthsOf } from '../src/import/cut.ts'
import type { Owned } from '../src/import/cut.ts'
import { headColours, withHanging } from '../src/import/hanging.ts'
import { fillHidden, keyOf } from '../src/import/hidden.ts'
import { figuresOf, regionsOf } from '../src/import/figures.ts'
import { camera, groundUnder } from '../src/import/fit.ts'
import type { Guide } from '../src/import/guides.ts'
import { validateMarks } from '../src/import/points.ts'
import type { Marks, Point } from '../src/import/points.ts'
import { add, length, sub } from '../src/math/vec.ts'
import type { Vec3 } from '../src/math/vec.ts'
import type { MotionStyle } from '../src/mocap/style.ts'
import { clonePainting, freshPainting, paintSprite, spriteBox } from '../src/page/sprite.ts'
import type { Painting } from '../src/page/sprite.ts'
import { encodePng } from '../src/png/encode.ts'
import { soleDrop } from '../src/style/feet.ts'
import { rolesOf } from '../src/style/roles.ts'
import { project } from '../src/raster/camera.ts'
import { distanceToSegment } from '../src/import/samples.ts'
import { turnedView } from '../src/import/turned.ts'
import type { Drawn } from '../src/import/turned.ts'
import { record, takeOf } from '../src/export/record.ts'
import { STRUCK } from './mocap-fixtures.ts'
import { runImport } from '../src/tool/import.ts'
import { subjectFor } from '../src/tool/subject.ts'
import { turnToWorld } from '../src/world/yaw.ts'
import { damaged, EYE, illustrated, standingViews } from './import-fixtures.ts'
import type { Standing } from './import-fixtures.ts'

const KNIGHT = standingViews('knight')
const MOST_CHANGED = 0.02
const NECK_ROWS = 4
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

function inkOf ({ rows = [] }: SkinPart): number {
  return [...rows.join('')].filter(key => key !== '.').length
}

function trimmed (image: Image): Image {
  return crop(image, boxOf([image]) as Box)
}

function edited (view: Standing, paint: (image: Image) => void): Standing {
  const image = crop(view.image, { left: 0, top: 0, right: view.image.width - 1, bottom: view.image.height - 1 })
  paint(image)
  return { ...view, image }
}

function bar (image: Image, x0: number, y0: number, width: number, height: number, rgb = 0x808080): void {
  for (let y = y0; y < y0 + height; y++) for (let x = x0; x < x0 + width; x++) setPixel(image, x, y, rgb)
}

function cardinal (views: Standing[]): Standing[] {
  return views.filter(({ name }) => ['front', 'side', 'back'].includes(name))
}

const IMPORTED = importCharacter(marksOf(KNIGHT), KNIGHT)
const CARDINAL = cardinal(KNIGHT)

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
    const owned = cutParts(image, nearFirst(bonesOf(parts, points, widthsOf(points, 48)), name as ViewName))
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

test('limbs marked a pixel apart belong to the near one, and the far one is filled in from it', () => {
  const [, , side] = KNIGHT
  const doubled = Object.entries(side.points).map(([joint, at]): [string, Point] => {
    const [x, y] = side.points[joint.replace(/L$/, 'R')]
    return [joint, joint.endsWith('L') ? [x - 1, y - 1] : at]
  })
  const { points, image } = { ...side, points: Object.fromEntries(doubled) }
  const owned = cutParts(image, nearFirst(bonesOf(biped().parts, points, widthsOf(points, 48)), 'side'))
  const sizes = ['thigh', 'shin', 'foot', 'forearm'].map(limb => ['L', 'R'].map(which => owned.get(limb + which)?.size))
  for (const [far, near] of sizes) assert.ok(far === 0 && near! > 0, JSON.stringify(sizes))
  const views = [{ ...side, points }]
  const imported = importCharacter(marksOf(views), views)
  const { skin } = imported.look.skin
  const { parts } = skin.views!.side
  const inkOf = (name: string): number => parts[name].rows!.join('').replaceAll('.', '').length
  for (const limb of ['shin', 'foot']) assert.ok(inkOf(`${limb}L`) >= 0.8 * inkOf(`${limb}R`), limb)
  const { rows, pivotA } = parts.footL
  const [ankleX, ankleY] = skin.views!.side.joints!.ankleL
  const [left, top] = [ankleX - pivotA![0], ankleY - pivotA![1]]
  const rest = drawn(imported, Math.PI / 2)
  const bare = rows!.flatMap((row, y) => [...row].filter((key, x) => {
    const [px, py] = [80 + left + x, 140 + top + y]
    const beside = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => {
      return getPixel(rest, px + dx, py + dy) === TRANSPARENT
    })
    return key !== '.' && beside && !skin.lines!.includes(key)
  }))
  assert.deepEqual(bare, [])
})

test('hidden parts of art without an outline take no colour from elsewhere on the body', () => {
  const [RED, BLUE] = [0xd04040, 0x4060c0]
  const views = KNIGHT.map(view => edited(view, image => {
    for (let i = 0; i < image.width * image.height; i++) {
      const [x, y] = [i % image.width, Math.floor(i / image.width)]
      if (getPixel(image, x, y) !== TRANSPARENT) setPixel(image, x, y, y < view.points.kneeR[1] - 3 ? RED : BLUE)
    }
  }))
  const { palette, views: cut } = importCharacter(marksOf(views), views).look.skin.skin
  const red = Object.keys(palette).find(key => palette[key] === '#d04040') as string
  for (const { parts } of Object.values(cut!)) {
    for (const foot of ['footL', 'footR']) assert.ok(!parts[foot].rows!.join('').includes(red), foot)
  }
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
  return (joint, at) => /^(shoulder|elbow|wrist|hand|item)/.test(joint)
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

test('a chest turned into a blow is drawn from the view it is turned to, the head is not', () => {
  const { shoulderR, pelvis, head } = IMPORTED.look.skin.skin.views!.front.joints!
  const chestRows = { from: 140 + shoulderR[1] + 1, to: 140 + pelvis[1] - 3 }
  const pixelsOf = (image: Image, from: number, to: number): string[] => rowsOf(image).slice(from, to).join().split(',')
  const apart = (a: Image, b: Image): number => {
    const [own, other] = [a, b].map(image => pixelsOf(image, chestRows.from, chestRows.to + 1))
    return own.filter((rgb, at) => rgb !== other[at]).length
  }
  const still = drawn(IMPORTED, 0)
  for (const degrees of [-45, 45]) {
    const turned = drawn(IMPORTED, 0, freshPainting(), 160, twisted(degrees))
    const neighbour = drawn(IMPORTED, degrees * Math.PI / 180)
    const [near, far] = [apart(turned, neighbour), apart(turned, still)]
    assert.ok(near < 0.6 * far, `${degrees} degrees: ${near} pixels from the view turned to, ${far} from the body's`)
    const crown = 140 + head[1] - 10
    assert.deepEqual(pixelsOf(turned, 0, crown), pixelsOf(still, 0, crown), 'the head keeps its view')
  }
})

test('a chest does not turn to a view that shows another garment', () => {
  const look = structuredClone(IMPORTED.look)
  const { palette, views } = look.skin.skin
  palette['~'] = '#805020'
  const { torso } = views!.frontSide.parts
  torso.rows = torso.rows!.map(row => row.replace(/[^.]/g, '~'))
  const turns = (imported: Imported): boolean => {
    const painting = freshPainting()
    drawn(imported, 0, painting, 160, twisted(45))
    return painting.view.chest !== undefined
  }
  assert.deepEqual([IMPORTED, { ...IMPORTED, look }].map(turns), [true, false])
})

test('a chest near the limit of its view does not flicker between two', () => {
  const painting = freshPainting()
  const shown = [20, 30, 40, 30, 20].map(degrees => {
    const image = drawn(IMPORTED, 0, painting, 160, twisted(degrees))
    return { image, isTurned: painting.view.chest !== undefined }
  })
  assert.deepEqual(shown.map(({ isTurned }) => isTurned), [false, false, true, true, false])
})

function enclosed (image: Image): number {
  const outside = new Set([0])
  for (const at of outside) {
    const [x, y] = [at % image.width, Math.floor(at / image.width)]
    for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
      const inside = nx >= 0 && ny >= 0 && nx < image.width && ny < image.height
      if (inside && getPixel(image, nx, ny) === TRANSPARENT) outside.add(ny * image.width + nx)
    }
  }
  const empty = Array.from({ length: image.width * image.height }, (_, at) => at)
    .filter(at => getPixel(image, at % image.width, Math.floor(at / image.width)) === TRANSPARENT)
  return empty.length - outside.size
}

const raisedAside = (degrees: number): typeof still => (joint, at) => {
  const { shoulderR } = IMPORTED.look.skin.mannequin.joints
  if (!['elbowR', 'wristR', 'handR'].includes(joint)) return at
  const [x, y, z] = sub(at, shoulderR)
  const [cos, sin] = [Math.cos(degrees * Math.PI / 180), Math.sin(degrees * Math.PI / 180)]
  return add(shoulderR, [x * cos + y * sin, y * cos - x * sin, z])
}

test('an arm raised aside leaves no hole in the armpit', () => {
  const rest = enclosed(drawn(IMPORTED, 0))
  for (let degrees = 60; degrees <= 110; degrees += 10) {
    const holes = enclosed(drawn(IMPORTED, 0, freshPainting(), 160, raisedAside(degrees)))
    assert.ok(holes <= rest, `${degrees} degrees: ${holes} enclosed pixels, ${rest} at rest`)
  }
})

type Move = (joint: string, at: Vec3) => Vec3

const isOverBody = (part: string, yaw: number, move: Move, imported = IMPORTED): boolean => {
  const painting = freshPainting()
  drawn(imported, yaw, painting, 160, move)
  return painting.order.indexOf(part) > painting.order.indexOf('torso')
}

test('an arm reaching forward is before the body from the front and behind it from the back', () => {
  const { shoulderR } = IMPORTED.look.skin.mannequin.joints
  const reach = (joint: string, at: Vec3): Vec3 => {
    const forward: Record<string, number> = { elbowR: 0.2, wristR: 0.4, handR: 0.45 }
    return forward[joint] === undefined ? at : [shoulderR[0] / 3, shoulderR[1] - 0.15, forward[joint]]
  }
  assert.ok(isOverBody('forearmR', 0, reach))
  assert.ok(!isOverBody('forearmR', Math.PI, reach))
  assert.ok(isOverBody('forearmL', Math.PI, reach))
})

test('a running arm, elbow back and hand before the chest, is hidden by the body from the back only', () => {
  const { shoulderR, chest } = IMPORTED.look.skin.mannequin.joints
  const run = (hand: number) => (joint: string, at: Vec3): Vec3 => {
    if (joint === 'elbowR') return [shoulderR[0], shoulderR[1] - 0.25, chest[2] - 0.15]
    if (joint !== 'wristR' && joint !== 'handR') return at
    return [shoulderR[0] / 2, shoulderR[1] - 0.25, chest[2] + hand]
  }
  assert.ok(isOverBody('forearmR', 0, run(0.12)))
  assert.ok(!isOverBody('forearmR', Math.PI, run(0.12)))
  assert.ok(isOverBody('upperArmR', Math.PI, run(0.12)))
  assert.ok(isOverBody('forearmR', Math.PI, run(-0.15)))
})

test('a fist held up before the face is hidden from the back, one drawn back behind the shoulder is not', () => {
  const { shoulderR, chest } = IMPORTED.look.skin.mannequin.joints
  const guard = (hand: number) => (joint: string, at: Vec3): Vec3 => {
    if (joint === 'elbowR') return [shoulderR[0] * 1.2, shoulderR[1] - 0.2, chest[2]]
    if (joint !== 'wristR' && joint !== 'handR') return at
    return [shoulderR[0] * 1.2, shoulderR[1] + 0.1, chest[2] + hand]
  }
  assert.ok(!isOverBody('forearmR', Math.PI, guard(0.06)))
  assert.ok(isOverBody('forearmR', 0, guard(0.06)))
  assert.ok(isOverBody('forearmR', Math.PI, guard(-0.2)))
})

test('a hand moving in over the back goes under it once, and comes out farther out than it went in', () => {
  const { shoulderR, wristR, chest } = IMPORTED.look.skin.mannequin.joints
  const painting = freshPainting()
  const isOver = (tenths: number): boolean => {
    const x = wristR[0] + tenths / 10 * Math.sign(shoulderR[0]) / camera.pixelsPerUnit
    const move = (joint: string, at: Vec3): Vec3 => joint === 'wristR' ? [x, at[1], chest[2]] : at
    drawn(IMPORTED, Math.PI, painting, 160, move)
    return painting.order.indexOf('forearmR') > painting.order.indexOf('torso')
  }
  const outward = Array.from({ length: 81 }, (_, i) => i - 60)
  const wentIn = [...outward].reverse().map(at => ({ at, over: isOver(at) }))
  const cameOut = outward.map(at => ({ at, over: isOver(at) }))
  const switches = (sweep: { over: boolean }[]): number => {
    return sweep.filter(({ over }, i) => over !== sweep[i - 1]?.over).length
  }
  assert.deepEqual([wentIn, cameOut].map(switches), [2, 2])
  const lastOver = Math.min(...wentIn.filter(({ over }) => over).map(({ at }) => at))
  const firstOver = Math.min(...cameOut.filter(({ over }) => over).map(({ at }) => at))
  assert.ok(lastOver < 0 && firstOver >= lastOver + 4, `in at ${lastOver}, out at ${firstOver} tenths of a pixel`)
})

test('a character drawn with a raised hand is drawn at rest as it was', () => {
  const { shoulderR } = IMPORTED.look.skin.mannequin.joints
  const raised = KNIGHT.map((view, i): Standing => {
    const move = (joint: string, at: Vec3): Vec3 => {
      const up: Record<string, number> = { elbowR: 0.02, wristR: 0.2, handR: 0.26 }
      return up[joint] === undefined ? at : [1.3 * shoulderR[0], shoulderR[1] + up[joint], shoulderR[2] + 0.1]
    }
    const image = drawn(IMPORTED, i * Math.PI / 4, freshPainting(), 160, move)
    const box = { ...camera, width: 160, height: 160, baseline: 140 }
    const points = Object.fromEntries(Object.entries(IMPORTED.look.skin.mannequin.joints).map(([joint, at]) => {
      const { x, y } = project(box, turnToWorld(move(joint, at), i * Math.PI / 4))
      return [joint, [Math.round(x), Math.round(y)] as [number, number]]
    }))
    return { ...view, image, points }
  })
  const { roundTrip } = importCharacter(marksOf(raised), raised)
  assert.deepEqual(roundTrip.map(({ changed }) => changed), KNIGHT.map(() => 0))
})

test('a hand hanging low before the body is over it from the front and at three quarters', () => {
  const { shoulderR, chest, pelvis } = IMPORTED.look.skin.mannequin.joints
  const low = (joint: string, at: Vec3): Vec3 => {
    if (joint === 'elbowR') return [shoulderR[0], pelvis[1] + 0.1, chest[2] - 0.05]
    return joint === 'wristR' || joint === 'handR' ? [shoulderR[0] / 2, pelvis[1] - 0.1, chest[2] + 0.02] : at
  }
  assert.ok(isOverBody('forearmR', 0, low))
  assert.ok(isOverBody('forearmR', Math.PI / 4, low))
  assert.ok(!isOverBody('forearmR', Math.PI, low))
})

test('a near arm reaching across the chest is hidden at three quarters from behind, on either side', () => {
  const { shoulderR, chest } = IMPORTED.look.skin.mannequin.joints
  const across = (side: number, tag: string) => (joint: string, at: Vec3): Vec3 => {
    if (joint === `elbow${tag}`) return [side * Math.abs(shoulderR[0]), shoulderR[1] - 0.2, chest[2] + 0.1]
    return joint === `wrist${tag}` || joint === `hand${tag}` ? [0, shoulderR[1] - 0.2, chest[2] + 0.3] : at
  }
  const own = Math.sign(shoulderR[0])
  for (const imported of [IMPORTED, importCharacter(marksOf(CARDINAL), CARDINAL)]) {
    assert.ok(!isOverBody('forearmR', 3 * Math.PI / 4, across(own, 'R'), imported))
    assert.ok(!isOverBody('forearmL', -3 * Math.PI / 4, across(-own, 'L'), imported))
  }
})

function lineColours ({ look: { skin: { skin } } }: Imported): Set<number> {
  return new Set((skin.lines ?? []).map(key => parseHex(skin.palette[key])))
}

test('a bent leg is one shape with one closed outline', () => {
  const { hipR, kneeR, ankleR } = IMPORTED.look.skin.mannequin.joints
  const [thigh, shin] = [hipR[1] - kneeR[1], kneeR[1] - ankleR[1]]
  const bend = (joint: string, at: Vec3): Vec3 => {
    const knee: Vec3 = [hipR[0], hipR[1] - 0.7 * thigh, hipR[2] + 0.7 * thigh]
    if (joint === 'kneeR') return knee
    if (joint === 'ankleR') return [knee[0], knee[1] - 0.7 * shin, knee[2] - 0.7 * shin]
    return joint === 'toeR' ? [knee[0], knee[1] - shin, knee[2] - 0.5 * shin] : at
  }
  const lines = lineColours(IMPORTED)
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

function sideWithRaisedFoot (lift: number): Standing[] {
  return KNIGHT.filter(({ name }) => name === 'side').map(view => {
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
}

test('both feet stand on the ground in a view the art lacks, turned out or drawn at two heights', () => {
  const splayed = KNIGHT.filter(({ name }) => name === 'front').map(view => {
    const [[leftX, leftY], [rightX, rightY]] = [view.points.toeL, view.points.toeR]
    const long = edited(view, image => {
      bar(image, leftX, leftY, 7, 2)
      bar(image, rightX - 6, rightY, 7, 2)
    })
    const [toeL, toeR]: Point[] = [[leftX + 6, leftY], [rightX - 6, rightY]]
    return { ...long, points: { ...view.points, toeL, toeR } }
  })
  for (const views of [splayed, sideWithRaisedFoot(3)]) {
    const { look: { mannequin, skin: { skin } } } = importCharacter(marksOf(views), views)
    const { joints, parts } = skin.views!.frontSide
    for (const side of ['L', 'R']) {
      const grounds = ['ankle', 'toe'].map(joint => groundUnder(mannequin.joints, `${joint}${side}`, 'frontSide'))
      const sole = joints![`ankle${side}`][1] + soleDrop(parts[`foot${side}`]) + 1
      assert.ok(sole === Math.max(...grounds), `${views[0].name} ${side}: sole at ${sole}, ground at ${grounds}`)
    }
  }
})

type Foot = { feet?: string[], name?: string, from?: Imported, painting?: Painting }

function soleOf (yaw: number, bend: typeof still, foot: Foot = {}): number {
  const { feet = ['footL', 'footR'], name = 'footR', from = IMPORTED, painting = freshPainting() } = foot
  const joints = Object.fromEntries(Object.entries(from.look.skin.mannequin.joints).map(([joint, at]) => {
    return [joint, turnToWorld(bend(joint, at), yaw)]
  }))
  const box = { ...camera, width: 160, height: 160, baseline: 140 }
  const placed = { joints, curves: {}, anchor: [0, 0, 0] as Vec3, yaw }
  const options = { painter: 'strip' as const, footprints: true, feet }
  const { parts } = paintSprite(from.look, painting, box, placed, options)
  const drawn = parts?.find(part => part.name === name)?.footprint as number[]
  return Math.max(...drawn.map(i => Math.floor(i / box.width))) - box.baseline
}

function lifted (pixels: number, toe = 0): typeof still {
  const up: Record<string, number> = { kneeR: 0.2 * pixels, ankleR: pixels, toeR: toe }
  return (joint, [x, y, z]) => [x, y + (up[joint] ?? 0) / camera.pixelsPerUnit, z]
}

test('a standing foot stays on the ground when its heel lifts, and is not pulled down to it from far above', () => {
  for (const yaw of [0, Math.PI / 4, Math.PI / 2, Math.PI]) {
    const flat = soleOf(yaw, still)
    assert.ok(Math.abs(soleOf(yaw, lifted(2)) - flat) <= 1, `at ${yaw}: ${soleOf(yaw, lifted(2))} from ${flat}`)
    assert.ok(soleOf(yaw, lifted(12), { feet: [] }) - soleOf(yaw, lifted(12)) >= -2)
  }
  assert.ok(soleOf(0, lifted(12)) < soleOf(0, still) - 4)
})

test('a foot that hovers between two rows does not flicker', () => {
  for (let height = 2; height < 4; height += 0.1) {
    const painting = freshPainting()
    const rows = Array.from({ length: 6 }, (_, i) => {
      const up = height + 0.15 * (i % 2)
      return soleOf(Math.PI / 2, lifted(up, up), { painting })
    })
    assert.equal(new Set(rows.slice(1)).size, 1, `rows ${rows} at ${height}`)
  }
})

test('two parts of one foot are put on the ground together', () => {
  const { look } = IMPORTED
  const [foot] = look.mannequin.parts.filter(({ name }) => name === 'footR')
  const mannequin = { ...look.mannequin, parts: [...look.mannequin.parts, { ...foot, name: 'soleR' }] }
  const views = Object.fromEntries(Object.entries(look.skin.skin.views!).map(([view, drawn]) => {
    return [view, { ...drawn, parts: { ...drawn.parts, soleR: drawn.parts.footR } }]
  })) as unknown as NonNullable<Skin['views']>
  const from = { ...IMPORTED, look: { ...look, mannequin, skin: { mannequin, skin: { ...look.skin.skin, views } } } }
  const both = soleOf(0, lifted(2), { from, feet: ['footL', 'footR', 'soleR'] })
  assert.equal(both, soleOf(0, lifted(2)))
  assert.notEqual(both, soleOf(0, lifted(2), { feet: [] }))
})

test('a foot drawn above its ground stays there at rest and comes down once the character moves', () => {
  const side = sideWithRaisedFoot(3)
  const from = importCharacter(marksOf(side), side)
  const nod = (joint: string, at: Vec3): Vec3 => joint === 'headTop' ? [at[0], at[1] - 0.05, at[2]] : at
  const options = { from, name: 'footL' }
  const asDrawn = soleOf(Math.PI / 2, still, { ...options, feet: [] })
  assert.equal(soleOf(Math.PI / 2, still, options), asDrawn)
  assert.equal(soleOf(Math.PI / 2, nod, options), asDrawn + 2)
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

function bodyHeight ({ normalised }: Imported, view: Standing): number {
  const { image, scale, origin } = normalised.views[0]
  const [headTop, ankle] = [view.points.headTop, view.points.ankleL].map(([x, y]) => {
    return [Math.floor((x - origin[0]) / scale), Math.floor((y - origin[1]) / scale)]
  })
  let sole = ankle[1]
  while (getPixel(image, ankle[0], sole) !== TRANSPARENT) sole++
  return sole - headTop[1]
}

test('an illustration becomes outlined pixel art of the chosen height that imports exactly', () => {
  const art = illustrated(KNIGHT[0])
  for (const height of [undefined, 40]) {
    const imported = importCharacter({ ...marksOf([art]), height }, [art])
    const [view] = imported.normalised.views
    assert.equal(view.kind, 'converted')
    assert.deepEqual(view.problems, [])
    assert.ok(Math.abs(bodyHeight(imported, art) - (height ?? 48)) <= 2, `${bodyHeight(imported, art)} px`)
    assert.ok(imported.normalised.palette.length <= 16)
    assert.equal(imported.roundTrip[0].changed, 0)
    assert.equal(imported.look.skin.skin.lines?.length, 1)
  }
})

test('a small feature lost in the conversion is named with its place and the height that keeps it', () => {
  const art = illustrated(KNIGHT[0], 12, 0.8)
  const lostAt = (height: number): string[] => {
    const { conversion } = importCharacter({ ...marksOf([art]), height }, [art])
    return (conversion?.lost ?? []).map(({ near, rgb, keptAt }) => `${near} ${rgb === EYE} ${keptAt}`)
  }
  assert.deepEqual(lostAt(48), [])
  const lost = lostAt(20)
  assert.ok(lost.length > 0 && lost.every(said => /^head(Top)? true 48$/.test(said)), lost.join())
})

test('pixel art over 64 px is converted by the height of its body, not of what it holds up', () => {
  const [front] = standingViews('knight', 90)
  const [x, y] = front.points.handR
  const armed = edited(front, image => bar(image, x, 0, 4, y))
  const plain = importCharacter(marksOf([front]), [front])
  const holding = importCharacter(marksOf([armed]), [armed])
  assert.equal(plain.normalised.views[0].kind, 'converted')
  assert.equal(bodyHeight(holding, armed), bodyHeight(plain, front))
  assert.ok(plain.roundTrip[0].changed <= MOST_CHANGED)
})

function outlined (view: Standing, width: number, background?: number): Standing {
  return edited(view, image => {
    const solid = (x: number, y: number): boolean => getPixel(view.image, x, y) !== TRANSPARENT
    for (let i = 0; i < image.width * image.height; i++) {
      const [x, y] = [i % image.width, Math.floor(i / image.width)]
      const near = [[width, 0], [-width, 0], [0, width], [0, -width]].some(([dx, dy]) => solid(x + dx, y + dy))
      if (!solid(x, y) && near) setPixel(image, x, y, 0x101010)
      else if (!solid(x, y) && background !== undefined) setPixel(image, x, y, background)
    }
  })
}

test('an outline the art has is kept as one closed line, thin or on a background', () => {
  for (const art of [outlined(illustrated(KNIGHT[0]), 4), outlined(illustrated(KNIGHT[0]), 12, 0xffffff)]) {
    const { normalised, look } = importCharacter(marksOf([art]), [art])
    const { image } = normalised.views[0]
    const isDark = (x: number, y: number): boolean => getPixel(image, x, y) === 0x101010
    const steps = [[1, 0], [-1, 0], [0, 1], [0, -1]]
    let [edge, dark, solid] = [0, 0, 0]
    for (let y = 0; y < image.height; y++) {
      for (let x = 0; x < image.width; x++) {
        if (getPixel(image, x, y) === TRANSPARENT) continue
        if (isDark(x, y) && steps.every(([dx, dy]) => isDark(x + dx, y + dy))) solid++
        if (!steps.some(([dx, dy]) => getPixel(image, x + dx, y + dy) === TRANSPARENT)) continue
        edge++
        if (isDark(x, y)) dark++
      }
    }
    assert.ok(edge > 80 && dark === edge, `${dark} of ${edge} edge pixels are outline`)
    assert.ok(solid <= 2, `the outline is thick in ${solid} places`)
    assert.equal(look.skin.skin.lines?.length, 1)
  }
})

test('views are brought to one height, and to the height of the pixel art among them', () => {
  const heights = (views: Standing[], height?: number): number[] => {
    const { normalised, look } = importCharacter({ ...marksOf(views), height }, views)
    assert.deepEqual(normalised.views.flatMap(({ problems }) => problems), [])
    return views.map(({ name }) => {
      const { joints } = (look.skin.skin.views as Record<string, { joints: Record<string, Point> }>)[name]
      return -joints.headTop[1]
    })
  }
  const both = heights([standingViews('knight', 90)[0], standingViews('knight', 76)[2]])
  assert.ok(both.every(height => Math.abs(height - 48) <= 2), both.join())
  const mixed = [KNIGHT[0], illustrated(KNIGHT[2])]
  const [sprite, drawnSide] = heights(mixed)
  assert.equal(sprite, heights([KNIGHT[0]])[0])
  assert.ok(Math.abs(sprite - drawnSide) <= 2, `${sprite} and ${drawnSide}`)
  assert.throws(() => heights(mixed, 60), /view front is only \d+ px tall and 60 px are asked for/)
})

test('art a pixel under the wanted height is converted at its own height', () => {
  const small = illustrated(KNIGHT[0], 1)
  const grainy = { ...small, image: damaged(small.image, { factor: 1, noise: 12 }) }
  const heightAt = (height: number): number => {
    const { normalised } = importCharacter({ ...marksOf([grainy]), height }, [grainy])
    assert.equal(normalised.views[0].kind, 'converted')
    return normalised.height
  }
  const own = heightAt(52)
  assert.ok(own < 52)
  assert.equal(heightAt(own + 1), own)
})

test('eyes lost beside hair of a like colour are still named', () => {
  const art = edited(illustrated(KNIGHT[0]), image => {
    const { headTop: [x, y], head: [, neck] } = KNIGHT[0].points
    bar(image, 12 * x - 60, 12 * y, 120, 6 * (neck - y) - 10, 0x182868)
  })
  for (const height of [16, 18, 20]) {
    const { conversion } = importCharacter({ ...marksOf([art]), height }, [art])
    assert.equal(conversion?.lost.filter(({ rgb }) => rgb === EYE).length, 2, `${height} px`)
  }
})

test('a thin part that disappears is named, and a detached piece stays', () => {
  const art = edited(illustrated(KNIGHT[0]), image => {
    bar(image, 2, 200, 3, 200)
    bar(image, 300, 4, 60, 30)
  })
  const { conversion, normalised } = importCharacter(marksOf([art]), [art])
  assert.deepEqual(conversion?.lost.map(({ at }) => at.map(v => Math.round(v / 100))), [[0, 3]])
  const { image, scale, origin } = normalised.views[0]
  const [x, y] = [Math.floor((330 - origin[0]) / scale), Math.floor((19 - origin[1]) / scale)]
  assert.equal(getPixel(image, x, y), 0x808080)
})

function silhouette (image: Image, [cx]: Point): Set<string> {
  const { bottom } = boxOf([image]) as Box
  const cells = Array.from({ length: image.width * image.height }, (_, i) => {
    return [i % image.width, Math.floor(i / image.width)]
  })
  const drawnCells = cells.filter(([x, y]) => getPixel(image, x, y) !== TRANSPARENT)
  return new Set(drawnCells.map(([x, y]) => `${x - cx},${y - bottom}`))
}

function overlap (a: Set<string>, b: Set<string>): number {
  const both = [...a].filter(key => b.has(key)).length
  return both / (a.size + b.size - both)
}

test('a view guide is nearer to the real view than the drawn view is', () => {
  const rogue = standingViews('rogue')
  const { guides } = importCharacter(marksOf(rogue.slice(0, 1)), rogue.slice(0, 1))
  const [front, , side] = rogue.map(({ image, points }) => silhouette(image, points.pelvis))
  const { image, points } = guides.side as Guide
  assert.ok(overlap(silhouette(image, points.pelvis), side) > overlap(front, side) + 0.15)
})

test('a front guide for a back view keeps the outline, mirrored, without the face', () => {
  const [x, y] = KNIGHT[0].points.headTop.map(v => 12 * v)
  const art = edited(illustrated(KNIGHT[0]), image => bar(image, x, y + 40, 190, 70, 0xf0c090))
  const { guides, normalised, redraw } = importCharacter(marksOf([art]), [art])
  const { image, points } = guides.back as Guide
  const mirrored = [...silhouette(image, points.pelvis)].map(key => key.replace(/^-?\d+/, x => String(-Number(x))))
  const drawnFront = silhouette(normalised.views[0].image, redraw.views.front!.points.pelvis)
  assert.ok(overlap(new Set(mirrored), drawnFront) > 0.95)
  assert.ok(!rowsOf(image).join().split(',').includes(String(EYE)))
})

type Ran = { code: number, said: string, marks: Marks }

function importedInto (dir: string, file: string, out: string): Ran {
  const said: string[] = []
  const io = { out: (line: string) => said.push(line), err: (line: string) => said.push(line) }
  const code = runImport([join(dir, file), join(dir, out)], io, name => `pinata ${name}`)
  const points = join(dir, out, 'inputs', 'points.json')
  const marks = code === 2 ? { name: '', views: {} } : JSON.parse(readFileSync(points, 'utf8'))
  return { code, said: said.join('\n'), marks }
}

function inFolder (marks: Marks, views: Standing[], use: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'pinata-import-'))
  try {
    for (const { name, image } of views) writeFileSync(join(dir, `${name}.png`), encodePng(image))
    writeFileSync(join(dir, 'points.json'), JSON.stringify(marks))
    use(dir)
  } finally {
    rmSync(dir, { recursive: true })
  }
}

test('unpainted guides import by the same command, keeping the drawn views and the given widths', () => {
  const [front, , , , back] = standingViews('rogue')
  const { points: { handR: [x, y] } } = KNIGHT[0]
  const armed = edited(KNIGHT[0], image => bar(image, x, 0, 2, y))
  const [tall] = standingViews('knight', 63)
  const cases: [string, Standing[]][] = [
    ['front', [front]],
    ['back without feet', [back]],
    ['three-quarter', standingViews('knight', 62).slice(3, 4)],
    ['toes high over the ground', standingViews('knight', 56).slice(1, 2)],
    ['leaning hat', standingViews('wizard').slice(0, 1)],
    ['staff over the head', [armed]],
    ['64 px tall', [tall]]
  ]
  for (const [name, views] of cases) {
    const marks = marksOf(views)
    for (const marked of Object.values(marks.views)) marked.widths = { torso: 14 }
    inFolder(marks, views, dir => {
      const first = importedInto(dir, 'points.json', 'one')
      assert.equal(first.code, 0, `${name}: ${first.said}`)
      assert.deepEqual(Object.values(first.marks.views).map(({ widths }) => widths), Array(5).fill({ torso: 14 }))
      const second = importedInto(join(dir, 'one', 'inputs'), 'points.json', 'two')
      assert.equal(second.code, 0, `${name}: ${second.said}`)
      assert.doesNotMatch(second.said, /converted|is missing/, name)
      const read = (folder: string): Buffer => readFileSync(join(folder, 'inputs', `${views[0].name}.png`))
      assert.deepEqual(read(join(dir, 'one', 'inputs', 'two')), read(join(dir, 'one')), name)
    })
  }
})

test('a feature on one side of the body stays on that side in the guides', () => {
  const HORN = 0x30c0c0
  const [x, y] = KNIGHT[0].points.headTop
  const horned = edited(KNIGHT[0], image => bar(image, x - 14, y + 4, 10, 6, HORN))
  const { guides } = importCharacter(marksOf([horned]), [horned])
  const sideOf = ({ image, points }: Guide): number => {
    const reach = [...silhouette(image, points.headTop)].map(key => Number(key.split(',')[0]))
    return Math.sign(Math.max(...reach) + Math.min(...reach))
  }
  const { frontSide, backSide, back } = guides as Record<string, Guide>
  assert.deepEqual([frontSide, backSide, back].map(sideOf), [-1, 1, 1])
})

test('a large coloured weapon does not give the outline its colour', () => {
  const [x] = KNIGHT[0].points.handR
  const armed = edited(KNIGHT[0], image => {
    for (const dx of [0, 3, 6, 9, 12]) bar(image, x - 14 + dx, 0, 2, image.height - 4, 0xc08040)
  })
  assert.ok(!lineColours(importCharacter(marksOf([armed]), [armed])).has(0xc08040))
})

test('a view copied to the other side of the body has the limbs on their own sides', () => {
  for (const view of KNIGHT.slice(0, 2)) {
    const { look } = importCharacter(marksOf([view]), [view])
    const { front, back } = look.skin.skin.views as Record<string, { joints: Record<string, Point> }>
    assert.ok(front.joints.shoulderL[0] > front.joints.shoulderR[0])
    assert.ok(back.joints.shoulderL[0] < back.joints.shoulderR[0])
  }
})

type Joints2d = Record<string, Point>

const NEXT = [[1, 0], [-1, 0], [0, 1], [0, -1]]
const LIMBS = ['upperArm', 'thigh', 'shin'].flatMap(name => [`${name}L`, `${name}R`])
const THREE_QUARTER: ViewName[] = ['frontSide', 'backSide']

function resting (imported: Imported, view: ViewName): Image {
  return drawn(imported, ['front', 'frontSide', 'side', 'backSide', 'back'].indexOf(view) * Math.PI / 4)
}

function reversed (image: Image): Image {
  const out = createImage(image.width, image.height)
  for (let i = 0; i < image.width * image.height; i++) {
    if (image.data[i * 4 + 3] === 0) setPixel(out, i % image.width, Math.floor(i / image.width), 0)
  }
  return out
}

function openShare (image: Image, imported: Imported): number {
  const lines = lineColours(imported)
  const cells = Array.from({ length: image.width * image.height }, (_, i) => {
    return [i % image.width, Math.floor(i / image.width)]
  })
  const edge = cells.filter(([x, y]) => getPixel(image, x, y) !== TRANSPARENT && NEXT.some(([dx, dy]) => {
    return getPixel(image, x + dx, y + dy) === TRANSPARENT
  }))
  return edge.filter(([x, y]) => !lines.has(getPixel(image, x, y))).length / edge.length
}

function placesOf (image: Image, rgb: number): number[] {
  const places = Array.from({ length: image.width * image.height }, (_, i) => i)
  return places.filter(i => getPixel(image, i % image.width, Math.floor(i / image.width)) === rgb)
    .map(i => i % image.width)
}

test('a three-quarter view is turned only where both views beside it are drawn', () => {
  const madeFrom = (names: string[]): Pick<Imported, 'turned' | 'copied'> => {
    const views = KNIGHT.filter(({ name }) => names.includes(name))
    const { turned, copied } = importCharacter(marksOf(views), views)
    return { turned, copied }
  }
  const frontSide = { flat: 'front', side: 'side' }
  const backSide = { flat: 'back', side: 'side' }
  assert.deepEqual(madeFrom(['front', 'side', 'back']), { turned: { frontSide, backSide }, copied: {} })
  assert.deepEqual(madeFrom(['front', 'side']), { turned: { frontSide }, copied: { backSide: 'side', back: 'side' } })
  assert.deepEqual(madeFrom(['front', 'frontSide', 'side', 'back']), { turned: { backSide }, copied: {} })
})

test('a head that rises from the shoulders uncovers a neck, not the background', () => {
  const raised = (joint: string, [x, y, z]: Vec3): Vec3 => {
    return [x, y + (joint.startsWith('head') ? 3 / camera.pixelsPerUnit : 0), z]
  }
  for (const [name, seen] of [['knight', [0, 1, 2, 3, 4]], ['dwarf', [4]]] as const) {
    const views = cardinal(standingViews(name, 64))
    const imported = importCharacter(marksOf(views), views)
    for (const view of seen) {
      const [rest, up] = [still, raised].map(bend => {
        return regionsOf(drawn(imported, view * Math.PI / 4, freshPainting(), 160, bend)).length
      })
      assert.equal(up, rest, `${name}, view ${view}: ${up} pieces with the head up, ${rest} at rest`)
    }
  }
})

test('the legs of a turned view stand clear of each other where the flat drawing has them clear', () => {
  for (const name of ['knight', 'dwarf', 'rogue']) {
    const views = cardinal(standingViews(name))
    const skinned = importCharacter(marksOf(views), views).look.skin.skin.views!
    for (const [view, flat] of [['frontSide', 'front'], ['backSide', 'back']] as const) {
      for (const [joint, limb] of [['hip', 'thigh'], ['knee', 'shin'], ['ankle', 'shin']]) {
        const [turned, whole] = [view, flat].map(from => {
          const at = skinned[from].joints!
          return Math.abs(at[`${joint}L`][0] - at[`${joint}R`][0])
        })
        const { rows = [] } = skinned[flat].parts[`${limb}L`]
        const widths = rows.map(row => inkOf({ rows: [row] })).sort((a, b) => a - b)
        const least = Math.min(whole, widths[Math.floor(widths.length / 4)])
        assert.ok(turned >= least, `${name} ${view} ${joint}: ${turned} px apart, ${least} px wide`)
      }
    }
  }
})

test('the hidden top of a thigh takes the colour of the leg, not of a belt pixel that was cut with it', () => {
  const [LEG, BELT] = [0x4060c0, 0x906020]
  const keys = Array.from({ length: 5 * 12 }, (_, i) => keyOf(i % 5, Math.floor(i / 5)))
  const colours = new Map(keys.map((key, i): [string, number] => [key, i < 25 ? 0xd04040 : i === 32 ? BELT : LEG]))
  const owned = new Map([
    ['torso', new Set(keys.slice(0, 25).keys())],
    ['thighL', new Set(keys.flatMap((_, i) => i < 25 ? [] : [i]))]
  ])
  const bones = [{ name: 'thighL', a: [2, 3] as Point, b: [2, 11] as Point, width: 5 }]
  const [{ invented }] = fillHidden(owned, colours, bones, 'front', keys, undefined, { donors: {}, fillsHollow: false })
  assert.ok(invented.size > 5)
  assert.deepEqual([...new Set(invented.values())], [LEG])
})

const BENT_BACK = CARDINAL.map(view => {
  const { kneeL, kneeR } = view.points
  const back = ([x, y]: Point): Point => [x - (view.name === 'side' ? 5 : 0), y]
  return { ...view, points: { ...view.points, kneeL: back(kneeL), kneeR: back(kneeR) } }
})

test('a knee drawn behind its leg is fitted in front of it, and the resting art stays', () => {
  const { look, roundTrip } = importCharacter(marksOf(BENT_BACK), BENT_BACK)
  const { joints } = look.skin.mannequin
  for (const side of ['L', 'R']) {
    const [hip, knee, ankle] = ['hip', 'knee', 'ankle'].map(joint => joints[joint + side])
    const share = (hip[1] - knee[1]) / (hip[1] - ankle[1])
    assert.ok(knee[2] > hip[2] + share * (ankle[2] - hip[2]), `knee${side} at ${knee}`)
  }
  for (const { view, changed } of roundTrip) assert.ok(changed <= MOST_CHANGED, `${view}: ${changed}`)
})

test('a leg marked on one side only has its other leg cut along the same drawing', () => {
  const oneLeg = BENT_BACK.map(view => {
    const kept = Object.entries(view.points).filter(([joint]) => view.name !== 'side' || !/^(knee|ankle)L/.test(joint))
    return { ...view, points: Object.fromEntries(kept) }
  })
  const [one, both] = [oneLeg, BENT_BACK].map(views => {
    return importCharacter(marksOf(views), views).look.skin.skin.views!.side!.joints!
  })
  for (const joint of ['knee', 'ankle']) {
    const [left, right] = [one[`${joint}L`], one[`${joint}R`]]
    assert.deepEqual(right, both[`${joint}R`])
    assert.ok(Math.hypot(left[0] - right[0], left[1] - right[1]) <= 3, `${joint}: ${left} and ${right}`)
  }
})

test('a foot whose toe is marked above its ankle has the boot below the ankle', () => {
  const raised = CARDINAL.map(view => {
    if (view.name !== 'back') return view
    const { ankleL, ankleR } = view.points
    const over = ([x, y]: Point): Point => [x, y - 2]
    return { ...view, points: { ...view.points, toeL: over(ankleL), toeR: over(ankleR) } }
  })
  const { parts } = importCharacter(marksOf(raised), raised).look.skin.skin.views!.back!
  for (const foot of ['footL', 'footR']) {
    assert.notEqual(parts[foot].hidden, true, foot)
    assert.ok(soleDrop(parts[foot]) > 0, `${foot} ends at its ankle`)
  }
})

test('a character idles on straight legs if its ankles are close together', () => {
  const isStraight = (views: Standing[]): boolean | undefined => {
    const { files } = importCharacter(marksOf(views), views)
    return (files['retarget.json'] as { style?: MotionStyle }).style?.straightLegs
  }
  const wide = KNIGHT.filter(({ name }) => name === 'front').map(view => {
    const moved = Object.entries(view.points).map(([joint, [x, y]]): [string, Point] => {
      return [joint, [x + (/^(ankle|toe)/.test(joint) ? (joint.endsWith('L') ? 4 : -4) : 0), y]]
    })
    return { ...view, points: Object.fromEntries(moved) }
  })
  assert.equal(isStraight(KNIGHT), true)
  assert.equal(isStraight(CARDINAL), true)
  assert.equal(isStraight(BENT_BACK), true)
  assert.equal(isStraight(wide), undefined)
})

test('a turned view is one piece without gaps, closed by the outline', () => {
  for (const name of ['knight', 'dwarf', 'rogue', 'wizard']) {
    const views = cardinal(standingViews(name))
    const imported = importCharacter(marksOf(views), views)
    for (const view of THREE_QUARTER) {
      const image = resting(imported, view)
      assert.equal(regionsOf(image).length, 1, `${name} ${view} has loose pieces`)
      assert.equal(regionsOf(reversed(image)).length, 1, `${name} ${view} has holes`)
      assert.equal(openShare(image, imported), 0, `${name} ${view} has an open edge`)
    }
  }
})

test('a turned view shows what each drawn view has on the side turned to the viewer', () => {
  const [CHEST, CHEEK, NAPE] = [0x30c0c0, 0xc030c0, 0xc0c030]
  const painted = cardinal(standingViews('rogue')).map(view => edited(view, image => {
    const { chest: [x, y], headTop: [top, up] } = view.points
    if (view.name === 'front') bar(image, x - 1, y + 5, 3, 3, CHEST)
    if (view.name === 'side') bar(image, top + 1, up + 8, 3, 3, CHEEK)
    if (view.name === 'side') bar(image, top - 6, up + 8, 7, 3, NAPE)
  }))
  const imported = importCharacter(marksOf(painted), painted)
  const [front, back] = THREE_QUARTER.map(view => resting(imported, view))
  const middle = (xs: number[]): number => xs.reduce((sum, x) => sum + x, 0) / xs.length
  assert.ok(middle(placesOf(front, CHEST)) > middle(placesOf(resting(imported, 'front'), CHEST)) + 1)
  assert.equal(placesOf(front, CHEEK).length, 0)
  assert.ok(placesOf(front, NAPE).length > 0)
  assert.equal(placesOf(back, CHEEK).length, 0)
  assert.equal(placesOf(back, CHEST).length, 0)
})

for (const name of ['rogue', 'knight']) {
  test(`a turned ${name} has its joints where the drawn one does, with limbs that reach them`, () => {
    const views = standingViews(name)
    const { look } = importCharacter(marksOf(cardinal(views)), cardinal(views))
    const skinned = look.skin.skin.views as Record<string, { parts: Record<string, SkinPart>, joints: Joints2d }>
    for (const view of THREE_QUARTER) {
      const { points } = views.find(({ name }) => name === view) as Standing
      const { parts, joints } = skinned[view]
      const across = (of: Joints2d, joint: string): number => of[joint][0] - of.pelvis[0]
      for (const joint of ['shoulderL', 'shoulderR', 'hipL', 'hipR', 'kneeL', 'kneeR']) {
        const off = Math.abs(across(joints, joint) - across(points, joint))
        assert.ok(off <= 2, `${view} ${joint} is ${off} px off`)
      }
      for (const limb of LIMBS) {
        const { rows = [], pivotB: [x, y] = [0, 0] } = parts[limb]
        const drawnAt = [...rows[y]].flatMap((key, i) => key === '.' ? [] : [i])
        const middle = (drawnAt[0] + drawnAt[drawnAt.length - 1]) / 2
        assert.ok(Math.abs(middle - x) <= 2, `${view} ${limb} ends beside its joint`)
      }
      assert.ok(joints.toeL[0] > joints.ankleL[0] && joints.toeR[0] > joints.ankleR[0], `${view} toes`)
      const flat = skinned[view === 'frontSide' ? 'front' : 'back'].parts
      for (const foot of ['footL', 'footR'].filter(name => flat[name].hidden !== true)) {
        const inkOf = ({ rows = [] }: SkinPart): number => [...rows.join('')].filter(key => key !== '.').length
        assert.ok(Math.abs(inkOf(parts[foot]) - inkOf(flat[foot])) <= 0.2 * inkOf(flat[foot]), `${view} ${foot}`)
      }
    }
  })
}

test('a moving character has no loose pieces or open outline in a turned view', () => {
  const swing = (joint: string, at: Vec3): Vec3 => {
    const reach: Record<string, number> = { knee: 0.12, ankle: 0.25, toe: 0.25, elbow: 0.12, wrist: 0.25, hand: 0.28 }
    const way = (joint.endsWith('L') ? 1 : -1) * (/knee|ankle|toe/.test(joint) ? 1 : -1)
    return [at[0], at[1], at[2] + way * (reach[joint.slice(0, -1)] ?? 0)]
  }
  for (const [name, height, most] of [['rogue', 64, 0.03], ['dwarf', 48, 0.02], ['knight', 48, 0.02]] as const) {
    const views = cardinal(standingViews(name, height))
    const imported = importCharacter(marksOf(views), views)
    for (const yaw of [Math.PI / 4, 3 * Math.PI / 4]) {
      const image = drawn(imported, yaw, freshPainting(), 160, swing)
      assert.equal(regionsOf(image).length, 1, `${name} has loose pieces`)
      const open = openShare(image, imported)
      assert.ok(open <= most, `${name}: ${open} of the edge is open`)
    }
  }
})

test('a turned head has one face with both eyes, and its ear where the side view has it', () => {
  const [HAIR, FACE] = [0xc05010, 0xf8d0b0]
  const painted = cardinal(standingViews('rogue')).map(view => edited(view, image => {
    const { head: [, neck] } = view.points
    const rows = Array.from({ length: neck + 1 }, (_, y) => {
      return Array.from({ length: image.width }, (_, x) => x)
        .filter(x => /^(head|hood|face)/.test(view.partAt(x, y) ?? ''))
    })
    rows.forEach((xs, y) => xs.slice(1, -1).forEach((x, i, inner) => {
      const share = (i + 0.5) / inner.length
      const hair = { front: share < 0.15 || share > 0.85, side: share < 0.3, back: true }[view.name]
      const eyes = { front: [0.3, 0.65], side: [0.75], back: [] }[view.name] ?? []
      const isEye = y >= neck - 7 && y <= neck - 6 && eyes.some(at => {
        return [0, 1].includes(i - Math.floor(at * inner.length))
      })
      setPixel(image, x, y, isEye ? EYE : hair === true ? HAIR : FACE)
    }))
  }))
  const { look } = importCharacter(marksOf(painted), painted)
  const { skin } = look.skin
  const headOf = (view: ViewName): string[] => skin.views?.[view].parts.head.rows ?? []
  const keyFor = (rgb: number): string => {
    return Object.keys(skin.palette).find(key => parseHex(skin.palette[key]) === rgb) ?? assert.fail(`no ${rgb}`)
  }
  const [hair, face, eye] = [HAIR, FACE, EYE].map(keyFor)
  const eyeRow = headOf('frontSide').find(row => row.includes(eye)) ?? ''
  const plain = [...eyeRow].filter(key => [hair, face, eye].includes(key)).join('')
  assert.match(plain, new RegExp(`^${hair}+${face}+${eye}+${face}+${eye}+${face}*${hair}*$`))
  assert.ok(!headOf('backSide').join('').includes(eye), 'an eye shows from behind')
})

test('a turned head is the drawn one moved in one piece, not squeezed row by row', () => {
  for (const name of ['knight', 'dwarf', 'rogue', 'wizard']) {
    const views = cardinal(standingViews(name))
    const parts = importCharacter(marksOf(views), views).look.skin.skin.views as Record<string, {
      parts: Record<string, SkinPart>
    }>
    for (const [view, flat] of [['frontSide', 'front'], ['backSide', 'back']]) {
      const [made, drawn] = [view, flat].map(one => {
        const { rows = [], pivotA: [left, top] = [0, 0] } = parts[one].parts.head
        return (x: number, y: number): string => rows[y + top]?.[x + left] ?? '.'
      })
      const inner = Array.from({ length: 12 }, (_, i) => -12 + i).flatMap(y => [-2, -1, 0, 1, 2].map(x => [x, y]))
      const sameAt = (by: number): number => inner.filter(([x, y]) => made(x + by, y) === drawn(x, y)).length
      const best = Math.max(...Array.from({ length: 13 }, (_, i) => sameAt(i - 6)))
      assert.ok(best >= 0.9 * inner.length, `${name} ${view}: ${best} of ${inner.length}`)
    }
  }
})

type Heads = { flat: string[], side: string[], view?: ViewName, ahead?: number, below?: number }

function headTurned (heads: Heads): { rows: string[], left: number } {
  const { flat, side, view = 'frontSide', ahead = 0, below = 0 } = heads
  const { views, lines = [] } = IMPORTED.look.skin.skin
  const bones = Object.fromEntries(IMPORTED.look.mannequin.parts.map(({ name, a, b }): [string, [string, string]] => {
    return [name, [a, b]]
  }))
  const drawnAs = (name: string, rows: string[], ahead: number): Drawn => {
    const { parts, joints } = (views as Record<string, { parts: Record<string, SkinPart>, joints: Joints2d }>)[name]
    const pivotA: Point = [6 - ahead, rows.length - 1 - below]
    const head = { rows: rows.map(row => row.replaceAll('_', lines[0])), pivotA }
    const torso = { rows: Array(12).fill('SSSSSSSS'), pivotA: [4, 11] as Point, pivotB: [4, 0] as Point }
    const guessed = Object.fromEntries(Object.keys(parts).map(name => [name, new Set<string>()]))
    return { parts: { ...parts, head, torso }, joints, guessed }
  }
  const look = { lines, apart: (one: string, other: string) => Number(one !== other) }
  const drawn = [drawnAs(view === 'frontSide' ? 'front' : 'back', flat, 0), drawnAs('side', side, ahead)] as const
  const { rows = [], pivotA: [left] = [0] } = turnedView(...drawn, { view, bones, look }).parts.head
  return { rows: rows.map(row => row.replaceAll(lines[0], '_')), left }
}

const DOME = ['...______...', '.._HHHHHH_..', '._HHHHHHHH_.']
const EARED = {
  front: [...DOME, ...Array(3).fill('_EFFYFFYFFE_'), '._FFFFFFFF_.'],
  side: [...DOME, ...Array(3).fill('_BBBEFFFFYF_'), '._BBBFFFFF_.'],
  back: [...DOME, ...Array(3).fill('_EHHHHHHHHE_'), '.__________.']
}

test('a turned head keeps its crown, moves its face and gains what is behind the ear', () => {
  const { rows, left } = headTurned({ flat: EARED.front, side: EARED.side })
  const outline = (row: string): string => row.replace(/[^.]/g, '#')
  assert.deepEqual(rows.slice(0, 3).map(outline), DOME.map(outline))
  assert.equal(rows[3], 'BBBEFFYFFYFF')
  const ahead = headTurned({ flat: EARED.front, side: EARED.side, ahead: 4 })
  assert.deepEqual([left, ahead.left], [6, 3])
})

test('a head turned from behind continues the back drawing, not the side one', () => {
  const { rows } = headTurned({ flat: EARED.back, side: EARED.side, view: 'backSide' })
  assert.equal(rows[3].replaceAll('.', ''), 'HHHHHHHHEHHH')
})

test('a turned head keeps horns apart, hair in the outline colour and a chin below the side head', () => {
  const horns = ['_W_......_W_', '_W_......_W_']
  const horned = headTurned({ flat: [...horns, ...EARED.front], side: [...horns, ...EARED.side] })
  assert.deepEqual(horned.rows.slice(0, 2), horns)
  const streaked = [...DOME, ...Array(3).fill('____W_______'), '.__________.']
  const dark = headTurned({ flat: streaked, side: streaked, view: 'backSide' }).rows[3]
  assert.equal(dark.replace(/[_.]/g, ''), 'W')
  const face = [...DOME, ...Array(3).fill('._FFFRRFFF_.')]
  const chin = [...face, ...Array(2).fill('_FFFFRRFFFF_')]
  const long = headTurned({ flat: chin, side: [...face, ...Array(2).fill('............')] }).rows
  assert.equal(new Set(long.slice(3).map(row => row.indexOf('R'))).size, 1)
})

test('a piece of shoulder cut with the head does not turn with it, a scarf does', () => {
  const turned = (chin: string): string => {
    const head = [...Array(14).fill('.HHHHHHHHHH.'), chin, chin]
    return headTurned({ flat: head, side: head }).rows.join('')
  }
  assert.ok(!turned('SS_HHHHHH_SS').includes('S'))
  assert.ok(turned('SSSHHHHHHSSS').includes('S'))
})

test('a thin outline of the body hanging from the cut head does not turn with it, long hair does', () => {
  const lowest = (piece: string): string => {
    const hanging = Array(6).fill(piece)
    const { rows } = headTurned({ flat: [...EARED.back, ...hanging], side: EARED.side, view: 'backSide', below: 6 })
    return rows.slice(EARED.back.length + 1).join('').replaceAll('.', '')
  }
  assert.equal(lowest('.__.........'), '')
  assert.equal(lowest('.HH.........').length, 10)
  assert.equal(lowest('..________..').length, 40)
})

test('a turned view keeps a beard whole at the front and shows no lines from under other parts', () => {
  const views = cardinal(standingViews('wizard'))
  const imported = importCharacter(marksOf(views), views)
  const lines = lineColours(imported)
  const [front, turned, side] = (['front', 'frontSide', 'side'] as ViewName[]).map(view => resting(imported, view))
  const cellsWhere = (image: Image, is: (x: number, y: number) => boolean): Point[] => {
    return Array.from({ length: image.width * image.height }, (_, i): Point => {
      return [i % image.width, Math.floor(i / image.width)]
    }).filter(([x, y]) => is(x, y))
  }
  const innerLines = (image: Image): number => cellsWhere(image, (x, y) => {
    return lines.has(getPixel(image, x, y)) && NEXT.every(([dx, dy]) => getPixel(image, x + dx, y + dy) !== TRANSPARENT)
  }).length
  assert.ok(innerLines(turned) <= Math.max(innerLines(front), innerLines(side)) + 10, `${innerLines(turned)} lines`)
  const tipOf = (image: Image): Point => cellsWhere(image, (x, y) => getPixel(image, x, y) >> 16 > 0xe8).at(-1) as Point
  const [drawnTip, tip] = [tipOf(front), tipOf(turned)]
  assert.ok(Math.abs(tip[1] - drawnTip[1]) <= 2 && tip[0] > drawnTip[0], `the beard ends at ${tip}, not ${drawnTip}`)
})

test('a long held item never refuses an import, whose guides import again', () => {
  for (const [name, height, slope] of [['dwarf', 64, 0.4], ['knight', 48, 0]] as [string, number, number][]) {
    const armed = cardinal(standingViews(name, height)).map(view => {
      const margin = 70
      const { width, height: tall } = view.image
      const image = crop(view.image, { left: -margin, top: -margin, right: width + margin, bottom: tall + margin })
      const points = Object.fromEntries(Object.entries(view.points).map(([joint, [x, y]]): [string, Point] => {
        return [joint, [x + margin, y + margin]]
      }))
      const way = view.name === 'front' ? -1 : 1
      const [x, y] = points.handR
      if (view.name !== 'side') {
        for (let i = 0; i < 60; i++) bar(image, x + way * i, y - 1 + Math.round(slope * i), 1, 3, 0x1a1a2a)
      }
      return { ...view, image, points }
    })
    const { redraw, views, guides } = importCharacter(marksOf(armed), armed)
    const again = Object.keys(redraw.views).map(view => {
      return { name: view, image: views[view as ViewName] ?? (guides[view as ViewName] as Guide).image }
    })
    assert.doesNotThrow(() => importCharacter(redraw, again), name)
  }
})

test('the guide of a turned view imports unpainted as that view', () => {
  inFolder(marksOf(CARDINAL), CARDINAL, dir => {
    const first = importedInto(dir, 'points.json', 'one')
    assert.match(first.said, /turned: view frontSide is made from front and side/)
    assert.doesNotMatch(first.said, /is missing/)
    const second = importedInto(join(dir, 'one', 'inputs'), 'points.json', 'two')
    assert.equal(second.code, 0, second.said)
    assert.doesNotMatch(second.said, /turned:|is missing/)
  })
})

test('input that cannot become a character is refused by name', () => {
  const tiny = [illustrated(KNIGHT[0], 1)]
  assert.throws(() => importCharacter({ ...marksOf(tiny), height: 60 }, tiny), /view front is only \d+ px tall/)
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

function widerArms ({ files }: Imported): string[] {
  const { style } = files['retarget.json'] as { style?: MotionStyle }
  return Object.entries(style?.swing ?? {}).filter(([, scale]) => scale > 1).map(([joint]) => joint).sort()
}

const armsOf = (...arms: string[]): string[] => ['elbow', 'shoulder'].flatMap(joint => arms.map(arm => joint + arm))

test('arms swing wider than the capture, except one that carries something', () => {
  const [both, left] = [armsOf('L', 'R'), armsOf('L')]
  for (const [name, height, wider] of [
    ['knight', 48, left], ['dwarf', 48, left], ['dwarf', 64, left], ['rogue', 48, both], ['wizard', 48, both],
    ['rogue', 32, both], ['wizard', 32, both]
  ] as [string, number, string[]][]) {
    const views = standingViews(name, height)
    assert.deepEqual(widerArms(importCharacter(marksOf(views), views)), wider, `${name} at ${height} px`)
  }
  const small = standingViews('knight', 32)
  assert.ok(widerArms(importCharacter(marksOf(small), small)).includes('shoulderL'), 'a short empty arm looks armed')
  const unseen = standingViews('dwarf', 64).filter(({ name }) => name !== 'front')
  assert.deepEqual(widerArms(importCharacter(marksOf(unseen), unseen)), left, 'an item only the back view shows')
  const side = standingViews('wizard').filter(({ name }) => name === 'side')
  assert.deepEqual(widerArms(importCharacter(marksOf(side), side)), both, 'a sleeve over the body looks like an item')
})

test('a wide cuff or a stray pixel is not something carried', () => {
  const paints: Record<string, (image: Image, at: Point) => void> = {
    cuff: (image, [x, y]) => bar(image, x - 7, y - 2, 15, 3),
    stray: (image, [x, y]) => setPixel(image, x - 11, y + 2, 0x1a1a2a)
  }
  for (const [name, paint] of Object.entries(paints)) {
    const views = cardinal(standingViews('rogue', 64)).map(view => {
      return view.name === 'front' ? edited(view, image => paint(image, view.points.handR)) : view
    })
    assert.deepEqual(widerArms(importCharacter(marksOf(views), views)), armsOf('L', 'R'), name)
  }
})

test('the points file overrules the guess of what is carried, and a second import keeps it', () => {
  for (const [carrying, wider] of [[[], armsOf('L', 'R')], [['handL'], armsOf('R')], [['handL', 'handR'], []]]) {
    const imported = importCharacter({ ...marksOf(CARDINAL), carrying }, CARDINAL)
    assert.deepEqual(widerArms(imported), wider)
    assert.deepEqual(imported.redraw.carrying, carrying)
  }
  const { errors } = validateMarks({ ...marksOf(CARDINAL), carrying: ['swordR'] })
  assert.deepEqual(errors.map(({ path }) => path), ['carrying'])
})

test('pinata import writes a package that loads, and never into a folder in use', () => {
  inFolder(marksOf(KNIGHT), KNIGHT, dir => {
    const { code, said } = importedInto(dir, 'points.json', 'out')
    assert.equal(code, 0, said)
    assert.deepEqual(loadCharacter(join(dir, 'out')).errors, [])
    assert.equal(importedInto(dir, 'points.json', 'out').code, 2)
  })
})

test('the points file asks for a floor shadow to be cleared, and the marked feet guard the shoes', () => {
  const [front] = KNIGHT
  const margin = 12
  const wide = crop(front.image, {
    left: -margin, top: -margin, right: front.image.width + margin, bottom: front.image.height + margin
  })
  const points = Object.fromEntries(Object.entries(front.points).map(([joint, [x, y]]): [string, Point] => {
    return [joint, [(x + margin) * 6 + 3, (y + margin) * 6 + 3]]
  }))
  const [middle, ground] = [wide.width * 3, (wide.height - margin - 6) * 6]
  const background = (x: number, y: number): number => {
    const near = 1 - Math.hypot((x - middle) / 110, (y - ground) / 16)
    return Math.round(255 - 80 * Math.min(1, 1.4 * Math.max(0, near))) * 0x010101
  }
  const image = damaged(wide, { factor: 6, background, blur: 3 })
  const marks = { name: 'shaded', views: { front: { image: 'front.png', points } } }
  const notesOf = (given: Marks): string => {
    return importCharacter(given, [{ name: 'front', image }]).normalised.views[0].notes.join()
  }
  assert.match(notesOf(marks), /"clearShadow": true/)
  assert.match(notesOf({ ...marks, clearShadow: true }), /shadow was cleared/)
  const inShadow: Record<string, Point> = { ...points, ankleL: [middle + 75, ground], toeL: [middle + 90, ground] }
  const guarded = { ...marks, clearShadow: true, views: { front: { image: 'front.png', points: inShadow } } }
  assert.match(notesOf(guarded), /covers a marked foot and was kept/)
  assert.deepEqual(validateMarks({ ...marks, clearShadow: 'yes' }).errors[0].path, 'clearShadow')
})

const CAPED = CARDINAL.map(view => ({ ...view, points: { ...view.points, ...view.cape } }))
const CAPE_IMPORT = importCharacter(marksOf(CAPED), CAPED)

type Shares = { own: number, body: number }

function sharesOf (name: string, isPart: RegExp, view: Standing, { look }: Imported): Shares {
  const { parts, joints } = look.skin.skin.views![view.name as ViewName]
  const { rows = [], pivotA = [0, 0] } = parts[name]
  const { a } = look.skin.mannequin.parts.find(part => part.name === name) as { a: string }
  const from = sub([...joints![a], 0] as Vec3, [...pivotA, 0] as Vec3)
  const sole = joints!.ankleR[1] - view.points.ankleR[1]
  const isCut = (x: number, y: number): boolean => {
    return ![undefined, '.'].includes(rows[y + sole - from[1]]?.[x - view.points.pelvis[0] - from[0]])
  }
  const counts = { own: [0, 0], body: [0, 0] }
  for (let i = 0; i < view.image.width * view.image.height; i++) {
    const [x, y] = [i % view.image.width, Math.floor(i / view.image.width)]
    const part = view.partAt(x, y)
    if (part === undefined) continue
    const count = counts[isPart.test(part) ? 'own' : 'body']
    count[0]++
    if (isCut(x, y)) count[1]++
  }
  return { own: counts.own[1] / counts.own[0], body: counts.body[1] / counts.body[0] }
}

test('a marked cape is cut from the side and the back, and every view stands as drawn', () => {
  for (const view of CAPED.filter(({ name }) => name !== 'front')) {
    const { own, body } = sharesOf('cape', /^cape/, view, CAPE_IMPORT)
    assert.ok(own >= 0.9 && body <= 0.35, `${view.name}: ${own} of the cape, ${body} of the body`)
  }
  for (const { view, changed } of CAPE_IMPORT.roundTrip) assert.ok(changed <= MOST_CHANGED, `${view}: ${changed}`)
})

test('the body behind a cape is whole in the back view', () => {
  const { parts } = CAPE_IMPORT.look.skin.skin.views!.back
  const front = CAPE_IMPORT.look.skin.skin.views!.front.parts
  for (const name of ['torso', 'thighL', 'thighR']) {
    assert.ok(inkOf(parts[name]) >= 0.7 * inkOf(front[name]), `${name}: ${inkOf(parts[name])} of ${inkOf(front[name])}`)
  }
})

test('the front view keeps its body when a cape hangs behind it', () => {
  const [caped, plain] = [CAPE_IMPORT, importCharacter(marksOf(CARDINAL), CARDINAL)]
  for (const [name, least] of [['torso', 0.98], ['thighL', 0.9], ['upperArmR', 0.9]] as const) {
    const [own, whole] = [caped, plain].map(({ look }) => {
      const { rows = [] } = look.skin.skin.views!.front.parts[name]
      return inkOf({ rows: name === 'torso' ? rows.slice(NECK_ROWS) : rows })
    })
    assert.ok(own >= least * whole, `${name}: ${own} of ${whole}`)
  }
})

function capeSwung (facing: number, metres: number): Image {
  const { look } = CAPE_IMPORT
  const yaw = facing * Math.PI / 2
  const joints = Object.fromEntries(Object.entries(look.skin.mannequin.joints).map(([joint, at]) => {
    return [joint, turnToWorld(at, yaw)]
  }))
  const [top, hem] = [joints.capeTop, joints.capeHem]
  const curve = [0, 0.5, 1].map((share): Vec3 => {
    return [0, 1, 2].map(k => top[k] + share * (hem[k] - top[k]) - (k === 0 ? facing * metres * share : 0)) as Vec3
  })
  const box = { ...camera, width: 160, height: 160, baseline: 140 }
  return paintSprite(look, freshPainting(), box, { joints, curves: { capeHem: curve }, anchor: [0, 0, 0], yaw }).image
}

test('the drawn cape follows its cloth row by row while the body stands still', () => {
  const [still, swung] = [capeSwung(1, 0), capeSwung(1, 0.15)]
  const hem = 140 + CAPE_IMPORT.look.skin.skin.views!.side.joints!.capeHem[1] - 2
  const moved = leftEdge(still, hem) - leftEdge(swung, hem)
  assert.ok(Math.abs(moved - 0.15 * camera.pixelsPerUnit) <= 1, `the hem moved ${moved} px`)
  const { left, top, right } = boxOf([still]) as Box
  const head = { left, top, right, bottom: top + 12 }
  assert.deepEqual(rowsOf(crop(swung, head)), rowsOf(crop(still, head)))
})

function leftEdge (image: Image, y: number): number {
  return rowsOf(image)[y].split(',').findIndex(rgb => Number(rgb) >= 0)
}

test('a cape swung to the left is the mirror of one swung to the right', () => {
  const [right, left] = [1, -1].map(facing => capeSwung(facing, 0.15))
  const shown = (image: Image): string[][] => {
    return rowsOf(crop(image, boxOf([image]) as Box)).map(row => row.split(','))
  }
  const [one, other] = [shown(right), shown(left).map(row => row.reverse())]
  const pixels = one.flat().length
  const differing = one.flat().filter((rgb, i) => rgb !== other.flat()[i]).length
  assert.ok(differing <= 0.03 * pixels, `${differing} of ${pixels} px differ`)
})

test('an imported cape swings in the walk and hangs behind the torso', () => {
  inFolder(marksOf(CAPED), CAPED, dir => {
    importedInto(dir, 'points.json', 'caped')
    const { frames } = takeOf(subjectFor(join(dir, 'caped')), 'walk')
    const behind = frames.map(({ curves, joints, yaw }) => {
      const [x, , z] = sub(curves.capeHem.at(-1) as Vec3, joints.pelvis)
      return (x * Math.sin(yaw) + z * Math.cos(yaw)) * camera.pixelsPerUnit
    })
    const travel = Math.max(...behind) - Math.min(...behind)
    assert.ok(travel >= 2, `the hem travels ${travel} px`)
  })
  const { joints, parts } = CAPE_IMPORT.look.skin.mannequin
  const torso = parts.find(({ name }) => name === 'torso') as { radiusA: number }
  assert.ok(joints.capeTop[2] < joints.chest[2] - torso.radiusA)
})

test('an imported cape does not stand out flat when the body dives into a blow', () => {
  inFolder(marksOf(CAPED), CAPED, dir => {
    importedInto(dir, 'points.json', 'caped')
    const path = join(dir, 'caped', 'character.json')
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), attack: 'swing' }))
    const { frames } = takeOf(subjectFor(join(dir, 'caped')), 'attack')
    const flattest = Math.min(...frames.map(({ joints }) => {
      const [x, y, z] = sub(joints.capeHem, joints.capeTop)
      return Math.atan2(-y, Math.hypot(x, z)) * 180 / Math.PI
    }))
    assert.ok(flattest >= 30, `the cape hangs ${flattest} degrees below the horizontal`)
  })
})

test('a built three-quarter view shows the cape on the side it hangs', () => {
  const { views } = CAPE_IMPORT.look.skin.skin
  for (const [view, flat] of [['frontSide', 'front'], ['backSide', 'back']] as const) {
    const [built, drawn] = [views![view], views![flat]].map(({ parts }) => parts.cape)
    const widest = ({ rows = [] }: SkinPart): number => rows[0].length
    assert.ok(widest(built) < widest(drawn), `${view}: ${widest(built)} px wide, ${widest(drawn)} in ${flat}`)
  }
})

test('a cape is cut wherever its corners are marked, and refused where it has no colours of its own', () => {
  const capedIn = (...names: string[]): Standing[] => {
    return CARDINAL.map(view => names.includes(view.name) ? CAPED.find(({ name }) => name === view.name)! : view)
  }
  const unseen = CAPED.filter(({ name }) => name !== 'back')
  const edge = unseen.filter(({ name }) => name === 'front').map(view => {
    const hems = ['capeHemL', 'capeHemR'].map(hem => [hem, [view.points[hem][0], view.points[hem][1] + 1]])
    return { ...view, points: { ...view.points, ...Object.fromEntries(hems) } }
  })
  const views = { front: capedIn('front'), side: capedIn('side'), 'no back': unseen, 'beside the hem': edge }
  for (const [marked, given] of Object.entries(views)) {
    const { parts } = importCharacter(marksOf(given), given).look.skin.skin.views!.front
    assert.ok(inkOf(parts.cape) > 0, `${marked}: the cape is empty`)
  }
  const plain = CAPED.filter(({ name }) => name === 'front').map(view => {
    return edited(view, image => {
      for (let i = 0; i < image.width * image.height; i++) {
        const [x, y] = [i % image.width, Math.floor(i / image.width)]
        if (getPixel(image, x, y) !== TRANSPARENT) setPixel(image, x, y, 0x808080)
      }
    })
  })
  assert.throws(() => importCharacter(marksOf(plain), plain), /no cape was found between its corners/)
})

test('hands hanging over the edges of a cape stay with the arms', () => {
  const SKIN = 0xf9d5ba
  const held = CAPED.map(view => {
    if (view.name === 'side') return view
    const { points } = view
    const corners = ['TopL', 'TopR', 'HemL', 'HemR'].map(corner => {
      return [`cape${corner}`, [points[`hand${corner.slice(-1)}`][0], points[`cape${corner}`][1]]]
    })
    const painted = edited(view, image => {
      for (const side of ['L', 'R']) bar(image, points[`hand${side}`][0] - 2, points[`hand${side}`][1] - 4, 5, 7, SKIN)
    })
    return view.name === 'back' ? { ...painted, points: { ...points, ...Object.fromEntries(corners) } } : painted
  })
  const { palette, views } = importCharacter(marksOf(held), held).look.skin.skin
  const key = Object.entries(palette).find(([, rgb]) => rgb === '#f9d5ba')![0]
  const inCape = [...views!.back.parts.cape.rows!.join('')].filter(one => one === key).length
  assert.equal(inCape, 0)
})

const TIPS = { knight: { itemTipR: 'swordTip' }, dwarf: { itemTipR: 'axeTop', itemEndR: 'axeBottom' } }

function holding (name: keyof typeof TIPS): Standing[] {
  return cardinal(standingViews(name)).map(view => {
    const at = view.pointsOf(Object.values(TIPS[name]))
    const marked = Object.entries(TIPS[name]).map(([point, joint]) => [point, at[joint]])
    return { ...view, points: { ...view.points, ...Object.fromEntries(marked) } }
  })
}

const HOLDING = { knight: holding('knight'), dwarf: holding('dwarf') }
const HELD = {
  knight: importCharacter(marksOf(HOLDING.knight), HOLDING.knight),
  dwarf: importCharacter(marksOf(HOLDING.dwarf), HOLDING.dwarf)
}

function reachOf ({ rows = [], pivotA = [0, 0], pivotB = pivotA }: SkinPart): number {
  const beyond = rows.flatMap((row, y) => [...row].flatMap((key, x) => {
    return key === '.' ? [] : [distanceToSegment([x, y, 0], [...pivotA, 0], [...pivotB, 0])]
  }))
  return Math.max(0, ...beyond)
}

test('no leg takes the blade that crosses it', () => {
  const plain = importCharacter(marksOf(CARDINAL), CARDINAL)
  const [held, cut] = [HELD.knight, plain].map(({ look }) => {
    const { parts } = look.skin.skin.views!.side
    return Math.max(...['shinL', 'shinR'].map(shin => reachOf(parts[shin])))
  })
  assert.ok(cut > 10, `unmarked, a shin reaches only ${cut} px`)
  assert.ok(held <= 7, `a shin reaches ${held} px`)
})

test('every view shows a held item', () => {
  for (const [name, { look }] of Object.entries(HELD)) {
    for (const [view, { parts }] of Object.entries(look.skin.skin.views!)) {
      assert.ok(inkOf(parts.itemR) > 0, `${name} ${view}: no item`)
    }
  }
})

test('a held item is cut whole from the front and the back, with little of the body and under the fist', () => {
  const parts = { knight: /^sword$/, dwarf: /^(blade|handle)$/ }
  for (const name of ['knight', 'dwarf'] as const) {
    for (const view of HOLDING[name].filter(({ name }) => name !== 'side')) {
      const { own, body } = sharesOf('itemR', parts[name], view, HELD[name])
      assert.ok(own >= 0.9 && body <= 0.06, `${name} ${view.name}: ${own} of the item, ${body} of the body`)
      const { itemR, forearmR } = HELD[name].look.skin.skin.views![view.name as ViewName].parts
      assert.ok(itemR.layer! < forearmR.layer!)
    }
  }
})

test('a waist covered by the arms and the item is filled in to the middle of the body', () => {
  for (const [name, { look }] of Object.entries(HELD)) {
    const { rows, pivotA } = look.skin.skin.views!.side.parts.torso
    const { chest, pelvis } = look.skin.skin.views!.side.joints!
    const [x, y] = pivotA!
    for (let up = 0; up <= pelvis[1] - chest[1]; up++) {
      const row = rows![y - up]
      assert.ok(row[x] !== '.', `${name}: no body ${up} px over the hips`)
    }
  }
})

test('a limb has pixels along its whole bone in every drawn view', () => {
  for (const [name, { look }] of Object.entries(HELD)) {
    for (const view of ['front', 'side', 'back'] as const) {
      const { parts } = look.skin.skin.views![view]
      for (const limb of ['upperArmL', 'upperArmR', 'forearmL', 'forearmR']) {
        const { rows = [], pivotA = [0, 0], pivotB = pivotA } = parts[limb]
        const bone = line(pivotA, pivotB)
        const bare = bone.filter(([x, y]) => (rows[y]?.[x] ?? '.') === '.').length
        assert.ok(bare < 0.25 * bone.length, `${name} ${view} ${limb}: ${bare} of ${bone.length} px bare`)
      }
    }
  }
})

test('a view with a held item stands as drawn', () => {
  for (const { roundTrip } of Object.values(HELD)) {
    for (const { view, changed } of roundTrip) assert.ok(changed <= MOST_CHANGED, `${view}: ${changed}`)
  }
})

function piecesOf ({ rows = [] }: SkinPart): number[] {
  const left = new Set(rows.flatMap((row, y) => [...row].flatMap((key, x) => key === '.' ? [] : [`${x},${y}`])))
  return [...left].flatMap(start => {
    if (!left.delete(start)) return []
    const piece = [start]
    for (const at of piece) {
      const [x, y] = at.split(',').map(Number)
      for (const next of [-1, 0, 1].flatMap(dy => [-1, 0, 1].map(dx => `${x + dx},${y + dy}`))) {
        if (left.delete(next)) piece.push(next)
      }
    }
    return [piece.length]
  })
}

test('a beard is cut with the head, down to its tip', () => {
  const BEARD = ['#c8501f', '#f08a3c']
  const { palette, views } = HELD.dwarf.look.skin.skin
  const keys = Object.entries(palette).filter(([, rgb]) => BEARD.includes(rgb)).map(([key]) => key)
  const beardIn = ({ rows = [] }: SkinPart): number => [...rows.join('')].filter(key => keys.includes(key)).length
  for (const view of ['front', 'frontSide', 'side'] as const) {
    const { head, torso } = views![view].parts
    assert.ok(beardIn(head) >= 10, `${view}: the head has ${beardIn(head)} px of beard`)
    assert.equal(beardIn(torso), 0, `${view}: beard left on the torso`)
  }
})

test('of the torso only a piece like a beard goes with the head', () => {
  const [HAIR, COAT, SHADE, PALE] = [0x3355aa, 0x557733, 0x4a6cc0, 0x8fb0ff]
  type Patch = { columns: [number, number], rows: [number, number], rgb?: number, part?: string }
  const movedBy = (...patches: Patch[]): number => {
    const image = createImage(10, 14)
    const owned: Owned = new Map([['head', new Set()], ['torso', new Set()], ['forearmL', new Set()]])
    const draw = ({ columns: [left, right], rows: [top, bottom], rgb = HAIR, part = 'torso' }: Patch): void => {
      for (let y = top; y < bottom; y++) {
        for (let x = left; x < right; x++) {
          setPixel(image, x, y, rgb)
          owned.get(part)!.add(y * 10 + x)
        }
      }
    }
    draw({ columns: [3, 7], rows: [0, 4], part: 'head' })
    draw({ columns: [0, 10], rows: [4, 12], rgb: COAT })
    patches.forEach(draw)
    const cut = { image, owned }
    const isLine = (): boolean => false
    return withHanging(cut, headColours([cut], isLine), isLine).get('head')!.size - 16
  }
  const beard: Patch = { columns: [3, 7], rows: [4, 7] }
  assert.equal(movedBy(beard), 12)
  assert.equal(movedBy(beard, { columns: [4, 6], rows: [7, 9], rgb: SHADE }), 16, 'with its highlight')
  assert.equal(movedBy(beard, { columns: [4, 6], rows: [7, 9], rgb: PALE }), 12, 'not a much paler buckle')
  assert.equal(movedBy({ columns: [0, 10], rows: [4, 6] }), 0, 'a collar wider than the head stays')
  assert.equal(movedBy({ columns: [3, 7], rows: [4, 14] }), 0, 'a robe stays')
  assert.equal(movedBy(beard, { columns: [0, 10], rows: [9, 11] }), 0, 'a tunic in the colour of the hood stays')
  assert.equal(movedBy(beard, { columns: [0, 3], rows: [12, 14], part: 'forearmL' }, {
    columns: [3, 6], rows: [12, 14], part: 'forearmL'
  }), 0, 'skin stays')
})

test('an item leaves no crumb of its outline with the body', () => {
  for (const [name, { look }] of Object.entries(HELD)) {
    for (const view of ['front', 'back'] as const) {
      for (const [part, sprite] of Object.entries(look.skin.skin.views![view].parts)) {
        const crumbs = piecesOf(sprite).filter(size => size <= 5)
        assert.deepEqual(crumbs, [], `${name} ${view} ${part}`)
      }
    }
  }
})

test('an axe gets an edge on the side its blade is drawn, a sword gets none', () => {
  const [knight, dwarf] = [HELD.knight, HELD.dwarf].map(({ look }) => look.skin.mannequin.joints)
  assert.equal(knight.itemEdgeR, undefined)
  const edge = sub(dwarf.itemEdgeR, dwarf.handR)
  assert.ok(edge[0] <= -0.2 && Math.abs(edge[2]) <= 0.1, `the edge is at ${edge} from the hand`)
})

const FACING = { right: 1, 'front-right': 1, left: -1, 'front-left': -1 } as const

function struck (name: keyof typeof HELD): Map<string, Image> {
  const found = new Map<string, Image>()
  inFolder(marksOf(HOLDING[name]), HOLDING[name], dir => {
    importedInto(dir, 'points.json', 'held')
    for (const { direction, frames } of record(subjectFor(join(dir, 'held')), ['attack']).tracks) {
      if (direction in FACING) found.set(direction, frames[STRUCK].image)
    }
  })
  return found
}

function shownPixels (image: Image): Point[] {
  return Array.from({ length: image.width * image.height }, (_, i): Point => {
    return [i % image.width, Math.floor(i / image.width)]
  }).filter(([x, y]) => getPixel(image, x, y) !== TRANSPARENT)
}

function reachedPixels (ink: Point[]): number {
  const waiting = new Set(ink.map(String))
  const next = [ink[0]]
  while (next.length > 0) {
    const [x, y] = next.pop() as Point
    if (!waiting.delete(String([x, y]))) continue
    for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) next.push([x + dx, y + dy])
  }
  return ink.length - waiting.size
}

test('an imported axe strikes with its blade hanging from the haft, ahead of the body and in one piece', () => {
  for (const [direction, image] of struck('dwarf')) {
    const ink = shownPixels(image)
    const ahead = FACING[direction as keyof typeof FACING]
    const end = Math.max(...ink.map(([x]) => x * ahead))
    const rows = ink.filter(([x]) => x * ahead > end - 8).map(([, y]) => y)
    const tall = Math.max(...rows) - Math.min(...rows) + 1
    assert.ok(tall >= 9, `${direction}: the blade is ${tall} px tall`)
    assert.ok(ink.length - reachedPixels(ink) <= 2, `${direction}: ${ink.length - reachedPixels(ink)} px are loose`)
  }
})

type Seen = { item: Point[], hand: Point, tip: Point }

function itemSeen (name: keyof typeof HELD, yaw: number): Seen {
  const { look } = HELD[name]
  let seen: Seen | undefined
  inFolder(marksOf(HOLDING[name]), HOLDING[name], dir => {
    importedInto(dir, 'points.json', 'held')
    const { member } = subjectFor(join(dir, 'held'))
    const frame = takeOf(subjectFor(join(dir, 'held')), 'attack').frames[STRUCK]
    const by = yaw - Math.PI / 2
    const joints = Object.fromEntries(Object.entries(frame.joints).map(([joint, at]) => [joint, turnToWorld(at, by)]))
    const box = spriteBox(look, 28)
    const anchor = turnToWorld(frame.position, by)
    const placed = { joints, curves: {}, anchor, yaw: frame.yaw + by }
    const roles = rolesOf(member.mannequin, member.rig)
    const { parts = [] } = paintSprite(look, freshPainting(), box, placed, {
      painter: 'strip', footprints: true, ...roles
    })
    const { footprint = [] } = parts.find(part => part.name === 'itemR')!
    const [hand, tip] = ['handR', 'itemTipR'].map((joint): Point => {
      const { x, y } = project(box, sub(joints[joint], anchor))
      return [x, y]
    })
    seen = { item: footprint.map((i): Point => [i % box.width, Math.floor(i / box.width)]), hand, tip }
  })
  return seen as Seen
}

test('a chest that turns to a view with a stub of the item keeps the whole of it', () => {
  inFolder(marksOf(HOLDING.knight), HOLDING.knight, dir => {
    importedInto(dir, 'points.json', 'held')
    const { member } = subjectFor(join(dir, 'held'))
    const look = structuredClone(HELD.knight.look)
    const { itemR } = look.skin.skin.views!.back.parts
    const [gripX, gripY] = itemR.pivotA!
    itemR.rows = itemR.rows!.map((row, y) => [...row].map((key, x) => {
      return Math.hypot(x - gripX, y - gripY) <= 3 ? key : '.'
    }).join(''))
    const options = { footprints: true, ...rolesOf(member.mannequin, member.rig) }
    const box = { ...camera, width: 160, height: 160, baseline: 140 }
    const { shoulderR, handR } = look.skin.mannequin.joints
    const thrust = (joint: string, at: Vec3): Vec3 => {
      if (!/^(elbow|wrist|hand|item).*R$/.test(joint)) return at
      const beyond = joint.startsWith('item') ? length(sub(at, handR)) * (joint === 'itemEndR' ? -1 : 1) : 0
      return add(shoulderR, [0, 0, beyond + length(sub(joint.startsWith('item') ? handR : at, shoulderR))])
    }
    const itemAt = (yaw: number, painting: Painting, degrees: number): number => {
      const joints = Object.fromEntries(Object.entries(look.skin.mannequin.joints).map(([joint, at]) => {
        return [joint, turnToWorld(twisted(degrees)(joint, thrust(joint, at)), yaw)]
      }))
      const { parts = [] } = paintSprite(look, painting, box, { joints, curves: {}, anchor: [0, 0, 0], yaw }, options)
      return parts.find(part => part.name === 'itemR')?.footprint?.length ?? 0
    }
    for (const [sector, way] of [[3, 1], [5, -1]]) {
      const yaw = sector * Math.PI / 4
      const turned = freshPainting()
      itemAt(yaw, turned, way * 40)
      const [still, now] = [itemAt(yaw, freshPainting(), way * 30), itemAt(yaw, turned, way * 30)]
      assert.ok(turned.view.chest !== undefined, 'the chest stays turned')
      assert.ok(now >= 0.6 * still, `sector ${sector}: ${now} px of the item, ${still} unturned`)
    }
  })
})

test('a painting set aside is not changed by the frames painted after it', () => {
  const painting = freshPainting()
  const paint = (into: Painting, degrees: number): Image => drawn(IMPORTED, 0, into, 160, twisted(degrees))
  paint(painting, 40)
  const aside = clonePainting(painting)
  const before = structuredClone(aside)
  for (const degrees of [50, 60, 70]) paint(painting, degrees)
  assert.deepEqual(aside, before)
})

test('an item drawn from another view has no hole where the fist held it', () => {
  const { item } = itemSeen('dwarf', Math.PI / 2)
  assert.equal(item.length - reachedPixels(item), 0)
})

test('an imported sword points where its tip is, facing left as facing right', () => {
  for (const yaw of [Math.PI / 2, -Math.PI / 2]) {
    const { item, hand, tip } = itemSeen('knight', yaw)
    const middle = [0, 1].map(k => item.reduce((sum, at) => sum + at[k], 0) / item.length)
    const awayFrom = ([x, y]: Point): number => Math.hypot(x - middle[0], y - middle[1])
    const far = item.reduce((most, at) => awayFrom(at) > awayFrom(most) ? at : most)
    const [drawn, real] = [[far, middle], [tip, hand]].map(([to, from]) => Math.atan2(to[1] - from[1], to[0] - from[0]))
    const off = Math.abs(Math.atan2(Math.sin(drawn - real), Math.cos(drawn - real))) * 180 / Math.PI
    assert.ok(off <= 20, `yaw ${yaw}: ${off} degrees off`)
  }
})

test('an item with a part that a view lacks is drawn from the views that have it all', () => {
  const { look } = HELD.dwarf
  const views = structuredClone(look.skin.skin.views!)
  for (const view of ['side', 'back', 'backSide'] as const) views[view].parts.blade = { ...views[view].parts.itemR }
  const mannequin = structuredClone(look.skin.mannequin)
  mannequin.parts.push({ ...mannequin.parts.find(({ name }) => name === 'itemR')!, name: 'blade' })
  const skinned = { ...look, skin: { mannequin, skin: { ...look.skin.skin, views } } }
  const carried = ['itemTipR', 'itemEndR', 'itemEdgeR']
  const held = [{ hand: 'handR', tip: 'itemTipR', carried, parts: ['itemR', 'blade'], hasEdge: true }]
  const { handR } = mannequin.joints
  const painting = freshPainting()
  for (const degrees of [0, 45, 90, 135, 180, -45, -90, -135]) {
    const turn = degrees * Math.PI / 180
    const spun = carried.map(joint => [joint, add(handR, turnToWorld(sub(mannequin.joints[joint], handR), turn))])
    const posed = Object.entries({ ...mannequin.joints, ...Object.fromEntries(spun) })
    const joints = Object.fromEntries(posed.map(([joint, at]) => [joint, turnToWorld(at as Vec3, Math.PI / 2)]))
    const placed = { joints, curves: {}, anchor: [0, 0, 0] as Vec3, yaw: Math.PI / 2 }
    const { parts = [] } = paintSprite(skinned, painting, spriteBox(skinned, 28), placed, { painter: 'strip', held })
    assert.ok(parts.some(({ name }) => name === 'itemR'), `${degrees}: the item is drawn`)
  }
})

test('the fist leaves no gap in the item it covers', () => {
  const { rows = [] } = HELD.dwarf.look.skin.skin.views!.side.parts.itemR
  const empty = rows.filter(row => /^\.*$/.test(row)).length
  assert.equal(empty, 0)
})

function anglesOf (dir: string, behaviour: 'idle' | 'walk' | 'run' | 'attack', rest: Vec3): number[] {
  return takeOf(subjectFor(dir), behaviour).frames.map(({ joints, yaw }) => {
    const at = sub(joints.itemTipR, joints.handR)
    const [size, whole] = [Math.hypot(...at), Math.hypot(...rest)]
    assert.ok(Math.abs(size / whole - 1) <= 0.01, `${behaviour}: ${size} of ${whole}`)
    const drawn = turnToWorld(rest, yaw)
    const cos = at.reduce((sum, v, k) => sum + v * drawn[k], 0) / size / whole
    return Math.acos(Math.min(1, cos)) * 180 / Math.PI
  })
}

test('a held item keeps its length and its drawn angle, and swings free in an attack', () => {
  for (const name of ['knight', 'dwarf'] as const) {
    const { joints } = HELD[name].look.skin.mannequin
    const rest = sub(joints.itemTipR, joints.handR)
    inFolder(marksOf(HOLDING[name]), HOLDING[name], dir => {
      importedInto(dir, 'points.json', 'held')
      for (const behaviour of ['idle', 'walk', 'run'] as const) {
        const most = Math.max(...anglesOf(join(dir, 'held'), behaviour, rest))
        assert.ok(most <= 25, `${name} ${behaviour}: ${most} degrees off`)
      }
      assert.ok(Math.max(...anglesOf(join(dir, 'held'), 'attack', rest)) >= 90, `${name}: the attack is held back`)
    })
  }
})

test('one view alone keeps the item in its hand, on the other side seen from behind', () => {
  for (const view of HOLDING.knight) {
    const { views } = importCharacter(marksOf([view]), [view]).look.skin.skin
    for (const [name, { parts, joints }] of Object.entries(views!)) {
      assert.ok(inkOf(parts.itemR) > 0, `${view.name} as ${name}: no item`)
      if (view.name !== 'front' || name !== 'back') continue
      const { front } = views!
      const [seen, drawn] = [joints!, front.joints!].map(at => at.itemTipR[0] - at.handR[0])
      assert.equal(seen, -drawn)
      assert.ok(joints!.handR[0] > 0 && front.joints!.handR[0] < 0)
    }
  }
})

test('the arm that holds an item reaches it and takes no more of the body than without one', () => {
  for (const name of ['knight', 'dwarf'] as const) {
    const bare = cardinal(standingViews(name))
    const plain = importCharacter(marksOf(bare), bare).look.skin.skin.views!.side.parts
    const { torso, forearmR, itemR } = HELD[name].look.skin.skin.views!.side.parts
    assert.ok(inkOf(torso) >= 0.7 * inkOf(plain.torso), `${name}: torso ${inkOf(torso)} of ${inkOf(plain.torso)}`)
    const drawnTo = forearmR.rows!.length - 1 - forearmR.pivotA![1]
    const { joints } = HELD[name].look.skin.skin.views!.side
    const itemFrom = joints!.handR[1] - joints!.elbowR[1] - itemR.pivotA![1]
    assert.ok(itemFrom - drawnTo <= 1, `${name}: ${itemFrom - drawnTo} rows between the arm and the item`)
  }
})

test('a staff on or beside the middle of the body leaves the torso and the head their own pixels', () => {
  const sideOf = (views: Standing[]): Record<string, SkinPart> => {
    return importCharacter(marksOf(views), views).look.skin.skin.views!.side.parts
  }
  const bare = sideOf(cardinal(standingViews('knight')))
  for (const beside of [-2, -1, 0, 1, 2]) {
    const [plain, marked] = [false, true].map(isMarked => sideOf(cardinal(standingViews('knight')).map(view => {
      const [x, y] = view.name === 'side' ? [view.points.pelvis[0] + beside, view.points.handR[1]] : view.points.handR
      const [top, end] = [3, view.points.ankleR[1]]
      const item: Record<string, Point> = isMarked ? { itemTipR: [x, top], itemEndR: [x, end] } : {}
      const points = { ...view.points, handR: [x, y] as Point, ...item }
      return { ...edited(view, image => bar(image, x, top, 1, end - top + 1, 0x20c040)), points }
    })))
    for (const part of ['torso', 'head']) {
      const own = Math.min(inkOf(plain[part]), inkOf(bare[part]))
      assert.ok(inkOf(marked[part]) >= 0.75 * own, `${beside} px, ${part}: ${inkOf(marked[part])} of ${own}`)
    }
  }
})

test('a piece drawn apart from the item, near its tip, goes with it', () => {
  const FLAME = 0xff8000
  const lit = HOLDING.knight.map(view => view.name !== 'front' ? view : edited(view, image => {
    const [x, y] = view.points.itemTipR
    bar(image, x - 8, y - 2, 4, 5, FLAME)
  }))
  const { palette, views } = importCharacter(marksOf(lit), lit).look.skin.skin
  const flameIn = (part: string): number => {
    return [...(views!.front.parts[part].rows ?? []).join('')].filter(key => palette[key] === '#ff8000').length
  }
  assert.equal(flameIn('itemR'), 20)
})

test('items in both hands keep their own pixels', () => {
  const DAGGER = 0xff00ff
  const both = HOLDING.knight.map(view => {
    const [x, y] = view.points.handL
    const points = { ...view.points, itemTipL: [x, y + 6] as Point }
    return { ...edited(view, image => bar(image, x, y, 2, 7, DAGGER)), points }
  })
  const { palette, views } = importCharacter(marksOf(both), both).look.skin.skin
  for (const [view, { parts }] of Object.entries(views!)) {
    const seen = new Set([...(parts.itemL.rows ?? []).join('')].filter(key => key !== '.').map(key => palette[key]))
    assert.ok(seen.has('#ff00ff') && seen.size <= 2, `${view}: ${[...seen].join()}`)
  }
})

test('the guide of a missing view shows the whole held item, with its ends where they were marked', () => {
  for (const name of ['knight', 'dwarf'] as const) {
    const [side] = HOLDING[name].filter(view => view.name === 'side')
    const fromHand = (points: Record<string, Point>, joint: string): Point => {
      return [Math.abs(points[joint][0] - points.handR[0]), points[joint][1] - points.handR[1]]
    }
    for (const [view, { points, image }] of Object.entries(importCharacter(marksOf([side]), [side]).guides)) {
      for (const joint of Object.keys(TIPS[name])) {
        assert.deepEqual(fromHand(points, joint), fromHand(side.points, joint), `${name} ${view}: ${joint}`)
        const [x, y] = points[joint]
        const near = [-1, 0, 1].flatMap(dy => [-1, 0, 1].map(dx => getPixel(image, x + dx, y + dy)))
        assert.ok(near.some(rgb => rgb !== TRANSPARENT), `${name} ${view}: nothing is drawn at ${joint}`)
      }
    }
  }
})

test('a tip marked on the hand is refused', () => {
  const none = HOLDING.knight.map(view => ({ ...view, points: { ...view.points, itemTipR: view.points.handR } }))
  assert.throws(() => importCharacter(marksOf(none), none), /mark the item's far end/)
})

test('a three-quarter view takes the item from the view that shows it longest', () => {
  const { views } = HELD.knight.look.skin.skin
  const [built, side] = [views!.backSide, views!.side].map(({ parts }) => inkOf(parts.itemR))
  assert.ok(built >= 0.9 * side, `${built} of ${side}`)
})

test('the other end of an item needs its tip', () => {
  const marks = marksOf(HOLDING.dwarf)
  for (const view of Object.values(marks.views)) delete view.points.itemTipR
  assert.match(validateMarks(marks).errors.map(({ message }) => message).join(), /'itemTipR' is marked in no view/)
})

test('a cape needs all four corners', () => {
  const marks = marksOf(CAPED)
  for (const view of Object.values(marks.views)) delete view.points.capeHemL
  assert.match(validateMarks(marks).errors.map(({ message }) => message).join(), /'capeHemL' is marked in no view/)
  assert.deepEqual(validateMarks(marksOf(CAPED)).errors, [])
})
