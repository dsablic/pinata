import { test } from 'node:test'
import assert from 'node:assert/strict'
import { attackOf } from '../src/formats/attack.ts'
import { armsOf } from '../src/formats/rig.ts'
import { buildDatabase } from '../src/mocap/database.ts'
import { createPlayer } from '../src/mocap/player.ts'
import { add, dot, length, sub } from '../src/math/vec.ts'
import type { Vec3 } from '../src/math/vec.ts'
import { assertClose } from './helpers.ts'
import { character, loadClip, loadClips, retargetOptions } from './mocap-fixtures.ts'
import { assemble, retargetRotations } from '../src/mocap/retarget.ts'
import type { RetargetOptions } from '../src/mocap/retarget.ts'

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

type Swung = { hand: Vec3, item: Vec3 }
const SWING_CLIPS = [loadClip('walk'), loadClip('attack-swing')]

function swungBy (options: RetargetOptions, tip: string, side = 'R'): Swung[] {
  const { performances, hierarchy } = buildDatabase(SWING_CLIPS, options, 'swing')
  const take = performances.find(own => own.kind === 'attack')!
  return take.frames.map(frame => {
    const { pose } = assemble(frame, options, hierarchy)
    const hand = pose[`hand${side}`]
    return { hand: sub(hand, pose[options.rig.pelvis]), item: sub(pose[tip], hand) }
  })
}

function turned (from: Vec3, to: Vec3): number {
  return Math.acos(Math.min(1, dot(from, to) / length(from) / length(to))) * 180 / Math.PI
}

function assertSwings (name: string, frames: Swung[]): void {
  const size = length(frames[0].item)
  const highest = Math.max(...frames.map(({ hand }) => hand[1]))
  const top = frames.findIndex(({ hand }) => hand[1] === highest)
  const strike = frames.slice(top, top + 13)
  const end = strike.reduce((far, one) => one.hand[2] > far.hand[2] ? one : far)
  assert.ok(frames[top].item[1] >= 0.25 * size, `${name}: ${frames[top].item[1]} above the raised hand, of ${size}`)
  assert.ok(end.item[2] >= 0.5 * size, `${name}: ${end.item[2]} ahead of the hand, of ${size}`)
  const swept = turned([0, ...frames[top].item.slice(1)] as Vec3, [0, ...end.item.slice(1)] as Vec3)
  assert.ok(swept >= 60, `${name}: sweeps ${swept} degrees`)
}

function assertSmooth (name: string, frames: Swung[]): void {
  const most = Math.max(...frames.slice(1).map(({ item }, i) => turned(frames[i].item, item)))
  assert.ok(most <= 60, `${name}: turns ${most} degrees in one frame`)
}

const WEAPONS = [['knight', 'swordTip'], ['dwarf', 'axeTop']]

test('a swing raises the weapon over the hand, brings it down before the body and turns it smoothly', () => {
  for (const [name, tip] of WEAPONS) {
    const frames = swungBy(retargetOptions(name), tip)
    assertSwings(name, frames)
    assertSmooth(name, frames)
  }
})

test('a swing starts and ends with the weapon as it is carried', () => {
  for (const [name, tip] of WEAPONS) {
    const options = retargetOptions(name)
    const { hierarchy } = buildDatabase(SWING_CLIPS, options, 'swing')
    const frames = swungBy({ ...options, style: undefined }, tip)
    const bare = retargetRotations(SWING_CLIPS[1], { ...options, style: undefined })
    for (const at of [0, bare.length - 1]) {
      const { pose } = assemble(bare[at], options, hierarchy)
      assert.ok(turned(frames[at].item, sub(pose[tip], pose.handR)) <= 1, `${name}: frame ${at}`)
    }
  }
})

test('a weapon in the left hand is swung as one in the right', () => {
  for (const [name, tip] of WEAPONS) {
    const options = retargetOptions(name)
    const limbs = options.rig.limbs.map(limb => limb.kind !== 'arm'
      ? limb
      : { ...limb, carried: limb.side === 'left' ? [tip] : undefined })
    const rest = { ...options.rest, [tip]: [-options.rest[tip][0], options.rest[tip][1], options.rest[tip][2]] as Vec3 }
    const frames = swungBy({ ...options, rig: { ...options.rig, limbs }, rest, style: undefined }, tip, 'L')
    assertSwings(name, frames)
    assertSmooth(name, frames)
  }
})

test('a weapon carried at any angle turns into the swing without a flip', () => {
  for (const [name, tip] of WEAPONS) {
    const options = retargetOptions(name)
    const { handR } = options.rest
    for (let degrees = -180; degrees < 180; degrees += 15) {
      const at = degrees * Math.PI / 180
      const rest = { ...options.rest, [tip]: add(handR, [0, 0.4 * Math.sin(at), 0.4 * Math.cos(at)]) }
      assertSmooth(`${name} at ${degrees}`, swungBy({ ...options, rest }, tip))
    }
  }
})

test('an arm with a joint beyond the hand swings what it holds', () => {
  const options = retargetOptions('knight')
  const { handR } = options.rest
  const limbs = options.rig.limbs.map(limb => {
    return limb.kind === 'arm' && limb.side === 'right' ? { ...limb, joints: [...limb.joints, 'finger'] } : limb
  })
  const rest = { ...options.rest, finger: add(handR, [0, -0.03, 0]) }
  assertSwings('finger', swungBy({ ...options, rig: { ...options.rig, limbs }, rest }, 'swordTip'))
})
