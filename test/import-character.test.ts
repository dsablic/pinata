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
import type { ViewName } from '../src/formats/skin.ts'
import { bonesOf, cutParts, nearFirst, widthsOf } from '../src/import/cut.ts'
import { figuresOf } from '../src/import/figures.ts'
import { camera } from '../src/import/fit.ts'
import type { Guide } from '../src/import/guides.ts'
import { validateMarks } from '../src/import/points.ts'
import type { Marks, Point } from '../src/import/points.ts'
import { add, sub } from '../src/math/vec.ts'
import type { Vec3 } from '../src/math/vec.ts'
import { freshPainting, paintSprite } from '../src/page/sprite.ts'
import { encodePng } from '../src/png/encode.ts'
import { project } from '../src/raster/camera.ts'
import { runImport } from '../src/tool/import.ts'
import { turnToWorld } from '../src/world/yaw.ts'
import { damaged, EYE, illustrated, standingViews } from './import-fixtures.ts'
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

function bar (image: Image, x0: number, y0: number, width: number, height: number, rgb = 0x808080): void {
  for (let y = y0; y < y0 + height; y++) for (let x = x0; x < x0 + width; x++) setPixel(image, x, y, rgb)
}

const IMPORTED = importCharacter(marksOf(KNIGHT), KNIGHT)
const CARDINAL = KNIGHT.filter(({ name }) => ['front', 'side', 'back'].includes(name))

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
  const lines = ({ look: { skin: { skin } } }: Imported): string[] => (skin.lines ?? []).map(key => skin.palette[key])
  assert.ok(!lines(importCharacter(marksOf([armed]), [armed])).includes('#c08040'))
})

test('a view copied to the other side of the body has the limbs on their own sides', () => {
  for (const view of KNIGHT.slice(0, 2)) {
    const { look } = importCharacter(marksOf([view]), [view])
    const { front, back } = look.skin.skin.views as Record<string, { joints: Record<string, Point> }>
    assert.ok(front.joints.shoulderL[0] > front.joints.shoulderR[0])
    assert.ok(back.joints.shoulderL[0] < back.joints.shoulderR[0])
  }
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

test('pinata import writes a package that loads, and never into a folder in use', () => {
  inFolder(marksOf(KNIGHT), KNIGHT, dir => {
    const { code, said } = importedInto(dir, 'points.json', 'out')
    assert.equal(code, 0, said)
    assert.deepEqual(loadCharacter(join(dir, 'out')).errors, [])
    assert.equal(importedInto(dir, 'points.json', 'out').code, 2)
  })
})
