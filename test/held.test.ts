import assert from 'node:assert/strict'
import test from 'node:test'
import { join } from 'node:path'
import { takeOf } from '../src/export/record.ts'
import { heldItems } from '../src/motion/held.ts'
import type { Held } from '../src/motion/held.ts'
import { freshPainting, paintSprite, spriteBox } from '../src/page/sprite.ts'
import { add, sub } from '../src/math/vec.ts'
import type { Vec3 } from '../src/math/vec.ts'
import { project } from '../src/raster/camera.ts'
import { gripFilled } from '../src/style/views.ts'
import { subjectFor } from '../src/tool/subject.ts'
import { turnToWorld } from '../src/world/yaw.ts'
import { character, struckFrame } from './mocap-fixtures.ts'

const PX = 28

const subject = subjectFor(join('examples', 'dwarf'))
const { frames, from } = takeOf(subject, 'attack')
const struck = from + struckFrame(subject)

type Drawn = { handle: number[][], blade: number[][], along: number[] }

function footprintsAt (yaw: number, held: Held, frame = frames[struck]): Drawn {
  const by = yaw - Math.PI / 2
  const about = (at: Vec3): Vec3 => turnToWorld(at, by)
  const joints = Object.fromEntries(Object.entries(frame.joints).map(([name, at]) => [name, about(at)]))
  const curves = Object.fromEntries(Object.entries(frame.curves).map(([name, at]) => [name, at.map(about)]))
  const box = spriteBox(subject.look, PX)
  const placed = { joints, curves, anchor: about(frame.position), yaw: frame.yaw + by }
  const { parts = [] } = paintSprite(subject.look, freshPainting(), box, placed, {
    painter: 'strip', footprints: true, held: [held]
  })
  const cells = (name: string): number[][] => {
    return parts.find(part => part.name === name)!.footprint!.map(i => [i % box.width, Math.floor(i / box.width)])
  }
  const [hand, tip] = [held.hand, held.tip].map(joint => project(box, sub(joints[joint], placed.anchor)))
  const reach = Math.hypot(tip.x - hand.x, tip.y - hand.y)
  return { handle: cells('handle'), blade: cells('blade'), along: [(tip.x - hand.x) / reach, (tip.y - hand.y) / reach] }
}

function middle (cells: number[][], k: number): number {
  return cells.reduce((sum, at) => sum + at[k], 0) / cells.length
}

test('the blade of a struck axe is drawn below its haft and at its end, from both sides', () => {
  const { mannequin, rig } = character('dwarf')
  const [held] = heldItems(mannequin, rig)
  for (const yaw of [Math.PI / 2, Math.PI / 4, -Math.PI / 2, -Math.PI / 4]) {
    const { handle, blade, along } = footprintsAt(yaw, held)
    assert.ok(middle(blade, 1) > middle(handle, 1) + 1.5, `yaw ${yaw}: the blade is not below the haft`)
    const reachOf = ([x, y]: number[]): number => x * along[0] + y * along[1]
    const [haftEnd, bladeEnd] = [handle, blade].map(cells => Math.max(...cells.map(reachOf)))
    assert.ok(Math.abs(haftEnd - bladeEnd) <= 3, `yaw ${yaw}: the haft ends at ${haftEnd}, the blade at ${bladeEnd}`)
  }
})

test('an axe that points at the camera keeps its blade at the end of its haft', () => {
  const { mannequin, rig } = character('dwarf')
  const [held] = heldItems(mannequin, rig)
  for (const at of [struck - 2, struck, struck + 2]) {
    const { handle, blade } = footprintsAt(0, held, frames[at])
    const [haftEnd, bladeEnd] = [handle, blade].map(cells => Math.max(...cells.map(([, y]) => y)))
    assert.ok(haftEnd - bladeEnd <= 3, `frame ${at}: the haft ends at row ${haftEnd}, the blade at ${bladeEnd}`)
  }
})

test('the tip of an item is the end of the part in the fist, even where a blade reaches further', () => {
  const { mannequin, rig } = character('dwarf')
  const joints = { ...mannequin.joints, bladeB: add(mannequin.joints.bladeB, [0, 0.1, 0]) }
  assert.equal(heldItems({ ...mannequin, joints }, rig)[0].tip, 'axeTop')
})

test('the hole a fist left in a drawn haft is filled with the haft', () => {
  const rows = ['.h.', '.h.', '.a.', '...', '...', '.a.', '.h.']
  const { rows: filled } = gripFilled({ rows, pivotA: [1, 6], pivotB: [1, 0] })
  assert.deepEqual(filled, ['.h.', '.h.', '.h.', '.h.', '.h.', '.h.', '.h.'])
})
