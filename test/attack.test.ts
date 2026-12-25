import { test } from 'node:test'
import assert from 'node:assert/strict'
import { attackOf } from '../src/formats/attack.ts'
import { armsOf } from '../src/formats/rig.ts'
import { buildDatabase } from '../src/mocap/database.ts'
import { fastestJab } from '../src/mocap/phases.ts'
import { standing } from '../src/mocap/idle.ts'
import { loopedFrames } from '../src/mocap/performance.ts'
import { createPlayer } from '../src/mocap/player.ts'
import { add, dot, length, normalize, sub } from '../src/math/vec.ts'
import type { Vec3 } from '../src/math/vec.ts'
import { assertClose } from './helpers.ts'
import { character, loadClip, loadClips, retargetOptions } from './mocap-fixtures.ts'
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

function attackPoses (name: string, attack: AttackKind): Array<Record<string, Vec3>> {
  const options = retargetOptions(name)
  const { performances, hierarchy } = buildDatabase(loadClips(), options, attack)
  const { frames } = performances.find(own => own.kind === 'attack')!
  return frames.map(frame => assemble(frame, options, hierarchy).pose)
}

test('a thrust points the weapon ahead, drawn back and struck', () => {
  for (const [name, tip] of WEAPONS) {
    const poses = attackPoses(name, 'thrust')
    const reach = poses.map(pose => pose.wristR[2] - pose.shoulderR[2])
    for (const most of [Math.min(...reach), Math.max(...reach)]) {
      const pose = poses[reach.indexOf(most)]
      const weapon = normalize(sub(pose[tip], pose.handR))
      assert.ok(weapon[2] >= 0.95, `${name}: the weapon points ${weapon}`)
    }
  }
})

test('a punch is the fastest jab of the capture alone: drawn back, one blow, held', () => {
  const poses = attackPoses('rogue', 'punch')
  const steps = ['wristL', 'wristR'].map(wrist => poses.slice(1).map((pose, i) => {
    return { by: length(sub(pose[wrist], poses[i][wrist])), ahead: pose[wrist][2] - poses[i][wrist][2] }
  }))
  const fastest = Math.max(...steps.flat().filter(({ ahead }) => ahead > 0).map(({ by }) => by))
  const [left, right] = steps.map(own => own.flatMap(({ by, ahead }, i) => ahead > 0 && by > fastest / 2 ? [i] : []))
  assert.equal(left.length, 0, 'the other fist strikes too')
  assert.equal(right[right.length - 1] - right[0], right.length - 1, `blows at ${right}`)
  const { wristR: struck } = poses[right[right.length - 1] + 1]
  assert.ok(poses[right[0]].wristR[2] <= poses[0].wristR[2] - 0.05, 'the fist is drawn back')
  const held = poses.slice(right[right.length - 1] + 1).filter(({ wristR }) => length(sub(wristR, struck)) <= 0.1)
  assert.ok(held.length >= 4, `the blow is held for ${held.length} frames`)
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
  const idle = loopedFrames(retargetRotations(loadClips().find(clip => clip.kind === 'idle')!, options))
  const end = take.frames.length - 1
  const base = standing({ ...take, frames: idle }, options).frames[end % (idle.length - 1)]
  for (const [joint, rotation] of Object.entries(take.frames[end].rotations)) {
    rotation.flat().forEach((v, i) => assertClose(v, base.rotations[joint].flat()[i], 1e-9))
  }
})

test('a cast after an idle moves no foot', () => {
  for (const name of ['wizard', 'rogue']) {
    const database = buildDatabase(loadClips(), retargetOptions(name), 'cast')
    const player = createPlayer({ database, fps: 24, ground: () => 0 }, { position: [0, 0, 0], yaw: EAST })
    player.perform('idle')
    for (let i = 0; i < 24; i++) player.step()
    player.cancelPerformance()
    const feet = (pose: Record<string, Vec3>): Vec3[] => [pose.ankleL, pose.ankleR]
    const before = feet(player.step().pose)
    player.perform('attack')
    let most = 0
    while (player.performing()) most = Math.max(most, farthest(feet(player.step().pose), before))
    assert.ok(most <= 0.02, `${name}: a foot moves ${most}`)
  }
})

type Swung = { hand: Vec3, reach: number, item: Vec3, pose: Record<string, Vec3> }
const SWING_CLIPS = [loadClip('walk'), loadClip('attack-swing')]

function swungBy (options: RetargetOptions, tip: string, side = 'R'): Swung[] {
  const { performances, hierarchy } = buildDatabase(SWING_CLIPS, options, 'swing')
  const take = performances.find(own => own.kind === 'attack')!
  return take.frames.map(frame => {
    const { pose } = assemble(frame, options, hierarchy)
    const hand = pose[`hand${side}`]
    const [own, wrist] = [hand, pose[`wrist${side}`]].map(at => sub(at, pose[options.rig.pelvis]))
    return { hand: own, reach: wrist[2], item: sub(pose[tip], hand), pose }
  })
}

function mirrorAcross ([x, y, z]: Vec3): Vec3 {
  return [-x, y, z]
}

function turned (from: Vec3, to: Vec3): number {
  return Math.acos(Math.min(1, dot(from, to) / length(from) / length(to))) * 180 / Math.PI
}

function strikeEnd (frames: Swung[]): Swung {
  const highest = Math.max(...frames.map(({ hand }) => hand[1]))
  const top = frames.findIndex(({ hand }) => hand[1] === highest)
  return frames.slice(top, top + 13).reduce((far, one) => one.reach > far.reach ? one : far)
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

type Step = { feet: Vec3[], pitches: number[] }
const HOLDING = [['rogue', 'punch'], ['rogue', 'swing'], ['dwarf', 'thrust'], ['knight', 'thrust']] as const

function stepsThrough (name: string, attack: AttackKind, speed: number, before: number, heading = EAST): Step[] {
  const database = buildDatabase(loadClips(), retargetOptions(name), attack)
  const player = createPlayer({ database, fps: 24, ground: () => 0 }, { position: [0, 0, 0], yaw: EAST })
  player.command({ speed, heading: EAST })
  for (let i = 0; i < before; i++) player.step()
  player.command({ speed, heading })
  assert.equal(player.perform('attack'), true)
  const steps: Step[] = []
  while (player.performing()) {
    const { pose, root } = player.step()
    const pitches = ['L', 'R'].map(side => {
      const [, up, ahead] = sub(pose[`toe${side}`], pose[`ankle${side}`])
      return Math.abs(Math.atan2(up, ahead) - Math.atan2(...levelOf(database.options, side))) * 180 / Math.PI
    })
    steps.push({ feet: ['ankleL', 'ankleR'].map(at => add(turnToWorld(pose[at], root.yaw), root.position)), pitches })
  }
  return steps
}

function levelOf ({ rest }: RetargetOptions, side: string): [number, number] {
  const [, up, ahead] = sub(rest[`toe${side}`], rest[`ankle${side}`])
  return [up, ahead]
}

function farthest (feet: Vec3[], from: Vec3[]): number {
  return Math.max(...feet.map((at, k) => length(sub(at, from[k]))))
}

test('empty hands slash with one arm that ends ahead of the body, the other at rest', () => {
  const poses = attackPoses('rogue', 'swing')
  const from = (joint: string): Vec3[] => poses.map(pose => sub(pose[joint], pose.chest))
  const travel = (path: Vec3[]): number => Math.max(...path.map(at => length(sub(at, path[0]))))
  assert.ok(travel(from('wristL')) < 0.5 * travel(from('wristR')), 'the other arm hangs')
  const highest = Math.max(...poses.map(pose => pose.wristR[1] - pose.shoulderR[1]))
  assert.ok(highest > 0, 'the fist is raised over the shoulder')
  const struck = poses.reduce((best, pose) => pose.wristR[2] > best.wristR[2] ? pose : best)
  assert.ok(struck.shoulderR[2] > struck.shoulderL[2] + 0.1, 'the shoulder turns into the blow')
})

test('the feet hold where they stand through a punch and a thrust, and stay free in a swing', () => {
  const strayed = (name: string, attack: AttackKind, heading = EAST): number => {
    const steps = stepsThrough(name, attack, 0, 24, heading)
    return Math.max(...steps.map(({ feet }) => farthest(feet, steps[0].feet)))
  }
  for (const [name, attack] of HOLDING) {
    const [ahead, turned] = [strayed(name, attack), strayed(name, attack, -EAST)]
    assert.ok(Math.max(ahead, turned) <= 0.03, `${name}: a foot strays ${ahead} m, ${turned} m when told to turn`)
  }
  assert.ok(strayed('knight', 'swing') >= 0.1, 'the swing keeps its step into the blow')
})

test('an attack begun in a walk neither snaps a foot nor leaves it on its toe', () => {
  for (const [name, attack] of HOLDING) {
    for (let walked = 40; walked < 56; walked += 2) {
      const steps = stepsThrough(name, attack, 1.4, walked)
      const most = Math.max(...steps.slice(1).map(({ feet }, i) => farthest(feet, steps[i].feet)))
      assert.ok(most <= 0.2, `${name} after ${walked} steps: a foot moves ${most} m in one frame`)
      const tipped = Math.max(...steps[Math.floor(steps.length / 2)].pitches)
      assert.ok(tipped <= 20, `${name} after ${walked} steps: a foot is still tipped ${tipped} degrees`)
    }
  }
})

test('attacks last as long as a game attack', () => {
  const secondsOf = (name: string, attack: AttackKind): number => stepsThrough(name, attack, 0, 24).length / 24
  assert.ok(secondsOf('rogue', 'punch') <= 1.2)
  for (const attack of ['cast', 'thrust'] as const) assert.ok(secondsOf('wizard', attack) <= 1.6, attack)
})

test('a jab is found whole past a repeated frame', () => {
  const wrist = [0.5, 0, 0, 0.3, 0.3, 0.8, 0.5].map((ahead): Vec3 => [0, 0, ahead])
  assert.deepEqual(fastestJab(wrist), { drawn: 2, reached: 5, speed: 0.5 })
})
