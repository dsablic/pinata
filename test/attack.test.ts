import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { takeOf } from '../src/export/record.ts'
import { subjectFor } from '../src/tool/subject.ts'
import { attackOf } from '../src/formats/attack.ts'
import { armsOf } from '../src/formats/rig.ts'
import { buildDatabase } from '../src/mocap/database.ts'
import { fastestJab, phasedSwing, swingPhases } from '../src/mocap/phases.ts'
import { createPlayer } from '../src/mocap/player.ts'
import { add, dot, length, normalize, scale, sub } from '../src/math/vec.ts'
import type { Vec3 } from '../src/math/vec.ts'
import { assertClose } from './helpers.ts'
import { character, HUMANOIDS, loadClip, loadClips, retargetOptions } from './mocap-fixtures.ts'
import type { AttackKind } from '../src/mocap/clip.ts'
import { assemble, retargetRotations } from '../src/mocap/retarget.ts'
import type { RetargetOptions } from '../src/mocap/retarget.ts'
import { edgeOf } from '../src/motion/held.ts'
import { turnToWorld } from '../src/world/yaw.ts'
import type { ArmLimb } from '../src/formats/limbs.ts'

const EAST = Math.PI / 2
const WEAPONS = [['knight', 'swordTip'], ['dwarf', 'axeTop']]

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

function strikeOf (options: RetargetOptions, attack: AttackKind): Record<'drawn' | 'struck', Record<string, Vec3>> {
  const { performances, hierarchy } = buildDatabase(loadClips(), options, attack)
  const { frames, strike } = performances.find(own => own.kind === 'attack')!
  const [drawn, struck] = [strike!.from, strike!.to].map(at => assemble(frames[at], options, hierarchy).pose)
  return { drawn, struck }
}

test('a thrust points the weapon ahead, drawn back and struck', () => {
  for (const [name, tip] of WEAPONS) {
    for (const pose of Object.values(strikeOf(retargetOptions(name), 'thrust'))) {
      const weapon = normalize(sub(pose[tip], pose.handR))
      assert.ok(weapon[2] >= 0.95, `${name}: the weapon points ${weapon}`)
    }
  }
})

test('a punch is the fastest jab of the capture alone: drawn back, one blow, held', () => {
  const options = retargetOptions('rogue')
  const { performances, hierarchy } = buildDatabase(loadClips(), options, 'punch')
  const { frames, fps, strike } = performances.find(own => own.kind === 'attack')!
  const { from, to, settled } = strike!
  const poses = frames.map(frame => assemble(frame, options, hierarchy).pose)
  const steps = ['wristL', 'wristR'].map(wrist => poses.slice(1).map((pose, i) => {
    return { by: length(sub(pose[wrist], poses[i][wrist])), ahead: pose[wrist][2] - poses[i][wrist][2] }
  }))
  const fastest = Math.max(...steps.flat().filter(({ ahead }) => ahead > 0).map(({ by }) => by))
  const blows = steps.flatMap(own => own.flatMap(({ by, ahead }, i) => ahead > 0 && by > fastest / 2 ? [i] : []))
  assert.ok(blows.length > 0 && blows.every(i => i >= from && i < to), `blows at ${blows}, the strike at ${from}-${to}`)
  assert.ok(frames.length / fps <= 1.2, `lasts ${frames.length / fps} s`)
  assert.ok(poses[from].wristR[2] <= poses[0].wristR[2] - 0.05, 'the fist is drawn back')
  assert.ok(length(sub(poses[settled].wristR, poses[to].wristR)) <= 0.1, 'the blow is held')
})

test('a composed cast gathers with one hand, sweeps it forward while the other stays low, and ends in the idle', () => {
  const options = retargetOptions('wizard')
  const database = buildDatabase(loadClips(), options, 'cast')
  const take = database.performances.find(own => own.kind === 'attack')!
  const idle = database.performances.find(own => own.kind === 'idle')!
  const end = take.frames.length - 1
  const { drawn, struck } = strikeOf(options, 'cast')
  const [lead, other] = ['wristR', 'wristL']
  assert.ok(drawn[lead][2] < drawn.shoulderR[2] && drawn[lead][1] > drawn.shoulderR[1], 'the hand gathers high behind')
  assert.ok(struck[lead][2] - struck.shoulderR[2] > 0.4, `the hand sweeps ${struck[lead][2] - struck.shoulderR[2]} m`)
  assert.ok(struck[lead][1] - struck[other][1] >= 0.3, 'the other hand stays low')
  const base = idle.frames[end % (idle.frames.length - 1)]
  for (const [joint, rotation] of Object.entries(take.frames[end].rotations)) {
    rotation.flat().forEach((v, i) => assertClose(v, base.rotations[joint].flat()[i], 1e-9))
  }
})

type Swung = { hand: Vec3, struck: boolean, item: Vec3, pose: Record<string, Vec3> }
const SWING_CLIPS = [loadClip('walk'), loadClip('attack-swing')]

function swungBy (options: RetargetOptions, tip: string, side = 'R'): Swung[] {
  const { performances, hierarchy } = buildDatabase(SWING_CLIPS, options, 'swing')
  const take = performances.find(own => own.kind === 'attack')!
  return take.frames.map((frame, i) => {
    const { pose } = assemble(frame, options, hierarchy)
    const hand = pose[`hand${side}`]
    const struck = i === take.strike!.to
    return { hand: sub(hand, pose[options.rig.pelvis]), struck, item: sub(pose[tip], hand), pose }
  })
}

function mirrorAcross ([x, y, z]: Vec3): Vec3 {
  return [-x, y, z]
}

function turned (from: Vec3, to: Vec3): number {
  return Math.acos(Math.min(1, dot(from, to) / length(from) / length(to))) * 180 / Math.PI
}

function strikeEnd (frames: Swung[]): Swung {
  return frames.find(({ struck }) => struck)!
}

function assertSwings (name: string, frames: Swung[]): void {
  const size = length(frames[0].item)
  const highest = Math.max(...frames.map(({ hand }) => hand[1]))
  const top = frames.findIndex(({ hand }) => hand[1] === highest)
  const end = strikeEnd(frames)
  assert.ok(frames[top].item[1] >= 0.25 * size, `${name}: ${frames[top].item[1]} above the raised hand, of ${size}`)
  assert.ok(end.item[2] >= 0.5 * size, `${name}: ${end.item[2]} ahead of the hand, of ${size}`)
  const swept = turned([0, ...frames[top].item.slice(1)] as Vec3, [0, ...end.item.slice(1)] as Vec3)
  assert.ok(swept >= 60, `${name}: sweeps ${swept} degrees`)
}

function assertSmooth (name: string, frames: Swung[]): void {
  const most = Math.max(...frames.slice(1).map(({ item }, i) => turned(frames[i].item, item)))
  assert.ok(most <= 60, `${name}: turns ${most} degrees in one frame`)
}

test('a swing raises the weapon over the hand, brings it down before the body and turns it smoothly', () => {
  for (const [name, tip] of WEAPONS) {
    const frames = swungBy(retargetOptions(name), tip)
    assertSwings(name, frames)
    assertSmooth(name, frames)
  }
})

test('the edge of an axe leads the swing and turns steadily, in either hand', () => {
  const options = retargetOptions('dwarf')
  const { carried } = options.rig.limbs.find(limb => limb.kind === 'arm' && limb.side === 'right') as ArmLimb
  const limbs = options.rig.limbs.map(limb => limb.kind !== 'arm'
    ? limb
    : { ...limb, carried: limb.side === 'left' ? carried : undefined })
  const across = Object.fromEntries(carried!.map(joint => [joint, mirrorAcross(options.rest[joint])]))
  const rest = { ...options.rest, ...across }
  const mannequin = { ...options.mannequin, joints: { ...options.mannequin.joints, ...across } }
  const left = { ...options, rig: { ...options.rig, limbs }, rest, mannequin }
  for (const [side, own] of [['R', options], ['L', left]] as const) {
    const frames = swungBy(own, 'axeTop', side)
    const edge = ({ pose }: Swung): Vec3 => normalize(edgeOf(pose, `hand${side}`, 'axeTop', carried!))
    const end = edge(strikeEnd(frames))
    assert.ok(end[1] <= -0.7, `${side}: the edge points ${end} at the end of the strike`)
    const most = Math.max(...frames.slice(1).map((frame, i) => turned(edge(frames[i]), edge(frame))))
    assert.ok(most <= 60, `${side}: the edge turns ${most} degrees in one frame`)
  }
})

test('a swing starts and ends with the weapon as it is carried', () => {
  for (const [name, tip] of WEAPONS) {
    const options = retargetOptions(name)
    const { hierarchy } = buildDatabase(SWING_CLIPS, options, 'swing')
    const frames = swungBy({ ...options, style: undefined }, tip)
    const captured = retargetRotations(SWING_CLIPS[1], { ...options, style: undefined })
    const ungripped = { name, kind: 'attack' as const, fps: SWING_CLIPS[1].fps, frames: captured }
    const { frames: bare } = phasedSwing(ungripped, options)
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
    const rest = { ...options.rest, [tip]: mirrorAcross(options.rest[tip]) }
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

test('a swing is one wind-up, a held top, a fast strike, a held blow and a straight recovery', () => {
  for (const [name] of WEAPONS) {
    const options = retargetOptions(name)
    const { performances, hierarchy } = buildDatabase(SWING_CLIPS, options, 'swing')
    const { frames, fps, strike } = performances.find(own => own.kind === 'attack')!
    const wrist = frames.map(frame => assemble(frame, options, hierarchy).pose.wristR)
    const step = wrist.slice(1).map((at, i) => length(sub(at, wrist[i])))
    const heights = wrist.map(at => at[1])
    const rise = Math.max(...heights) - heights[0]
    const { from, to, settled } = strike!
    const fastest = Math.max(...step.slice(from, to))
    assert.ok(frames.length / fps <= 1.5, `${name}: lasts ${frames.length / fps} s`)
    const third = heights[0] + rise / 3
    const lifts = heights.slice(1, from + 1).filter((height, i) => heights[i] <= third && height > third).length
    assert.equal(lifts, 1, `${name}: lifts ${lifts} times`)
    const held = step.slice(0, to).filter((by, i) => heights[i + 1] > heights[0] + 0.8 * rise && by < fastest / 5)
    assert.ok(held.length >= 2, `${name}: held at the top for ${held.length} frames`)
    assert.ok(fastest >= 3 * Math.max(...step.slice(0, from)), `${name}: the strike is no faster than the wind-up`)
    const strayed = Math.max(...wrist.slice(to, to + 5).map(at => length(sub(at, wrist[to]))))
    assert.ok(strayed <= 0.1, `${name}: the blow drifts ${strayed} m`)
    const travelled = step.slice(settled).reduce((sum, by) => sum + by, 0)
    const straight = length(sub(wrist[wrist.length - 1], wrist[settled]))
    assert.ok(travelled <= 1.3 * straight, `${name}: recovers over ${travelled} m for ${straight} m`)
  }
})

test('a struck weapon has come down past the hand and stays there through the held blow', () => {
  for (const [name, tip] of WEAPONS) {
    const frames = swungBy(retargetOptions(name), tip)
    const at = frames.findIndex(({ struck }) => struck)
    for (const { item } of frames.slice(at + 1, at + 6)) {
      assert.ok(item[1] <= -0.25 * length(item), `${name}: the weapon ends ${item[1]} over the hand`)
    }
  }
})

test('a weapon too long for the blow stays above the ground', () => {
  const options = retargetOptions('dwarf')
  const { carried } = options.rig.limbs.find(limb => limb.kind === 'arm' && limb.side === 'right') as ArmLimb
  const { handR } = options.rest
  const longer = carried!.map(joint => [joint, add(handR, scale(sub(options.rest[joint], handR), 1.6))])
  const rest = { ...options.rest, ...Object.fromEntries(longer) }
  const frames = swungBy({ ...options, rest }, 'axeTop')
  const at = frames.findIndex(({ struck }) => struck)
  for (const { pose } of frames.slice(at, at + 6)) {
    const lowest = Math.min(...carried!.map(joint => pose[joint][1]))
    assert.ok(lowest >= -0.02, `the weapon is ${-lowest} m in the ground`)
  }
})

test('the phases of a swing are found past a repeated frame and before a hand that ends high', () => {
  const pathOf = (heights: number[]): Vec3[] => heights.map(height => [0, height, 0])
  const repeated = swingPhases(pathOf([1, 0.5, 1, 1.5, 2, 1, 1, 0.3, 0.3, 0.3]), 24)
  assert.deepEqual(repeated, { load: 1, top: 4, impact: 7 })
  const high = swingPhases(pathOf([1, 0.5, 1, 1.5, 2, 1.3, 0.2, 0.2, 0.2, 0.9, 1.6, 2.1, 2.1]), 24)
  assert.deepEqual(high, { load: 1, top: 4, impact: 6 })
})

test('both feet stay where they stand while a character attacks', () => {
  for (const name of HUMANOIDS) {
    const subject = subjectFor(join('examples', name))
    const { frames, from } = takeOf(subject, 'attack')
    const take = subject.member.capture!.performances.find(own => own.kind === 'attack')!
    const swung = frames.slice(from, from + take.frames.length - 1)
    for (const ankle of ['ankleL', 'ankleR']) {
      const most = Math.max(...swung.map(({ joints }) => length(sub(joints[ankle], swung[0].joints[ankle]))))
      assert.ok(most <= 0.03, `${name}: ${ankle} moves ${most} m`)
    }
  }
})

test('a foot does not jump when an attack starts in a walk', () => {
  for (const name of ['dwarf', 'knight']) {
    const database = buildDatabase(loadClips(), retargetOptions(name), 'swing')
    for (let walked = 40; walked < 56; walked += 3) {
      const player = createPlayer({ database, fps: 24, ground: () => 0 }, { position: [0, 0, 0], yaw: EAST })
      player.command({ speed: 1.4, heading: EAST })
      for (let i = 0; i < walked; i++) player.step()
      assert.equal(player.perform('attack'), true)
      let before: Vec3[] | undefined
      while (player.performing()) {
        const { pose, root } = player.step()
        const feet = ['ankleL', 'ankleR'].map(ankle => add(turnToWorld(pose[ankle], root.yaw), root.position))
        const most = Math.max(...feet.map((at, k) => before === undefined ? 0 : length(sub(at, before[k]))))
        assert.ok(most <= 0.2, `${name} after ${walked} steps: a foot moves ${most} m in one frame`)
        before = feet
      }
    }
  }
})

test('a jab is found whole past a repeated frame', () => {
  const wrist = [0.5, 0, 0, 0.3, 0.3, 0.8, 0.5].map((ahead): Vec3 => [0, 0, ahead])
  assert.deepEqual(fastestJab(wrist), { drawn: 2, reached: 5, speed: 0.5 })
})
