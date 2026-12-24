import { test } from 'node:test'
import assert from 'node:assert/strict'
import { attackOf } from '../src/formats/attack.ts'
import { armsOf } from '../src/formats/rig.ts'
import { buildDatabase } from '../src/mocap/database.ts'
import { createPlayer } from '../src/mocap/player.ts'
import { dot, length, sub } from '../src/math/vec.ts'
import type { Vec3 } from '../src/math/vec.ts'
import { assertClose } from './helpers.ts'
import { character, loadClips, retargetOptions } from './mocap-fixtures.ts'
import { takeOf } from '../src/export/record.ts'
import { subjectFor } from '../src/tool/subject.ts'
import { turnToWorld } from '../src/world/yaw.ts'

const EAST = Math.PI / 2

test('the default attack follows what the hands carry, and a named attack wins', () => {
  const knight = character('knight')
  const rogue = character('rogue')
  assert.equal(attackOf(knight.rig, knight.mannequin).attack, 'swing')
  assert.equal(attackOf(rogue.rig, rogue.mannequin).attack, 'punch')
  const staffed = {
    ...knight.mannequin,
    parts: knight.mannequin.parts.map(part => part.name === 'sword' ? { ...part, name: 'oakStaff' } : part)
  }
  const cast = { attack: 'cast', reason: "the default: it carries a staff ('oakStaff')" }
  assert.deepEqual(attackOf(knight.rig, staffed), cast)
  assert.equal(attackOf(rogue.rig, rogue.mannequin, 'cast').attack, 'cast')
})

test('the database keeps one attack: a captured one where it exists, else one composed from the idle', () => {
  const clips = loadClips()
  const attacks = (kind: 'swing' | 'cast'): string[] => buildDatabase(clips, retargetOptions('wizard'), kind)
    .performances.filter(take => take.kind === 'attack').map(take => take.name)
  assert.deepEqual(attacks('swing'), ['attack-swing'])
  assert.deepEqual(attacks('cast'), ['attack-cast'])
})

test('a composed cast draws the hands back, thrusts them forward past the shoulders and comes back', () => {
  const options = retargetOptions('wizard')
  const database = buildDatabase(loadClips(), options, 'cast')
  const player = createPlayer({ database, fps: 24, ground: () => 0 }, { position: [0, 0, 0], yaw: EAST })
  for (let i = 0; i < 24; i++) player.step()
  assert.equal(player.perform('attack'), true)
  const arms = armsOf(options.rig)
  const forward: number[] = []
  while (player.performing()) {
    const { pose } = player.step()
    forward.push(Math.min(...arms.map(arm => sub(pose[arm.joints[arm.joints.length - 1]], pose[arm.shoulder])[2])))
  }
  const most = Math.max(...forward)
  const peak = forward.indexOf(most)
  assert.ok(Math.min(...forward.slice(0, peak)) < 0, 'the hands draw back behind the shoulders first')
  const [arm] = arms
  const reach = Math.hypot(...sub(options.rest[arm.joints[arm.joints.length - 1]], options.rest[arm.shoulder]))
  assert.ok(most > 0.6 * reach, `both hands reach forward, ${most} against an arm of ${reach}`)
  assert.ok(forward[forward.length - 1] < 0.5 * most, 'and come back')
  const take = database.performances.find(own => own.kind === 'attack')!
  const idle = database.performances.find(own => own.kind === 'idle')!
  const end = take.frames.length - 1
  const base = idle.frames[end % (idle.frames.length - 1)]
  for (const [joint, rotation] of Object.entries(take.frames[end].rotations)) {
    rotation.flat().forEach((v, i) => assertClose(v, base.rotations[joint].flat()[i], 1e-9))
  }
})

test('a swing raises the weapon over the hand, brings it down before the body and turns it smoothly', () => {
  for (const [name, tip] of [['knight', 'swordTip'], ['dwarf', 'axeTop']]) {
    const frames = takeOf(subjectFor(`examples/${name}`), 'attack').frames.map(({ joints, yaw }) => {
      const from = (joint: string, base: string): Vec3 => turnToWorld(sub(joints[joint], joints[base]), -yaw)
      return { hand: from('handR', 'pelvis'), item: from(tip, 'handR') }
    })
    const size = length(frames[0].item)
    const highest = Math.max(...frames.map(({ hand }) => hand[1]))
    const top = frames.findIndex(({ hand }) => hand[1] === highest)
    const strike = frames.slice(top, top + 13)
    const end = strike.reduce((far, one) => one.hand[2] > far.hand[2] ? one : far)
    assert.ok(frames[top].item[1] > 0, `${name}: the weapon hangs under the raised hand`)
    assert.ok(end.item[2] >= 0.5 * size, `${name}: ${end.item[2]} ahead of the hand, of ${size}`)
    const steps = frames.slice(1).map(({ item }, i) => Math.acos(Math.min(1, dot(item, frames[i].item) / size ** 2)))
    assert.ok(Math.max(...steps) <= Math.PI / 3, `${name}: turns ${Math.max(...steps)} in one frame`)
  }
})
