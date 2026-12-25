import { test } from 'node:test'
import assert from 'node:assert/strict'
import { legsOf } from '../src/formats/rig.ts'
import { closedCycle, cycleOf, mirrorOf, symmetricCycle } from '../src/mocap/cycle.ts'
import { buildDatabase, wholeLapSpeed } from '../src/mocap/database.ts'
import type { MotionDatabase } from '../src/mocap/database.ts'
import { createPlayer } from '../src/mocap/player.ts'
import type { Player } from '../src/mocap/player.ts'
import { aimedDirections, legLength, retargetRotations } from '../src/mocap/retarget.ts'
import { rawSamples, retargetedSamples, seriesReport } from '../src/export/measure.ts'
import { gapsOf, steadySamples, stepsOf, weightShift } from '../src/motion/measure.ts'
import type { Sample } from '../src/motion/measure.ts'
import { apply, IDENTITY } from '../src/math/matrix.ts'
import type { Matrix } from '../src/math/matrix.ts'
import { length, sub } from '../src/math/vec.ts'
import type { Vec3 } from '../src/math/vec.ts'
import type { MotionStyle } from '../src/mocap/style.ts'
import { assertClose } from './helpers.ts'
import { character, HUMANOIDS, loadClip, loadClips, retargetOptions } from './mocap-fixtures.ts'

const FPS = 24
const EAST = Math.PI / 2
const clips = loadClips()
const databases = new Map<string, MotionDatabase>()

function database (name: string): MotionDatabase {
  const known = databases.get(name) ?? buildDatabase(clips, retargetOptions(name))
  databases.set(name, known)
  return known
}

function player (name: string, idleLayer = true): Player {
  return createPlayer({ database: database(name), fps: FPS, ground: () => 0, idleLayer },
    { position: [0, 0, 0], yaw: EAST })
}

function gaitOf (name: string, clip: string): string | undefined {
  return database(name).entries.find(entry => entry.name === clip)?.gait
}

test('the chest follows the take\'s spine: the run leans the torso as the raw neck does, not the pelvis alone', () => {
  const clip = loadClip('run')
  const { rig } = character('knight')
  const raw = seriesReport(rawSamples(clip, { rig }), { rig }, FPS).chest
  const options = retargetOptions('knight')
  const spanned = seriesReport(retargetedSamples(clip, options), { rig }, FPS).chest
  const rigid = seriesReport(retargetedSamples(clip, { ...options, map: { ...options.map, span: {} } }), { rig }, FPS)
  assert.ok(Math.abs(spanned - raw) < 3, `chest ${spanned} against the raw neck ${raw}`)
  assert.ok(spanned - rigid.chest > 5, `the span adds the spine's bend: ${spanned} against ${rigid.chest}`)
})

test('a looping take is cut at one stride, closed, and its two steps mirror each other', () => {
  const options = retargetOptions('knight')
  const frames = retargetRotations(loadClip('run'), { ...options, style: undefined })
  const cycle = cycleOf(frames, FPS)
  const closed = closedCycle(frames, cycle, FPS)
  const last = closed.frames.length - 1
  for (const joint of Object.keys(closed.frames[0].rotations)) {
    closed.frames[0].rotations[joint].flat().forEach((v, i) => {
      assertClose(closed.frames[last].rotations[joint].flat()[i], v, 1e-9)
    })
  }
  const mirror = mirrorOf(options.rig, aimedDirections(options))
  assert.ok(mirror !== undefined)
  const even = symmetricCycle(closed, mirror, FPS).frames
  const half = (even.length - 1) / 2
  assert.ok(Number.isInteger(half))
  for (let k = 0; k < half; k++) assert.deepEqual(even[k].contact, [...even[k + half].contact].reverse(), `frame ${k}`)
  const samples: Sample[] = [...even, ...even.slice(1), ...even.slice(1)].map((frame, k) => ({
    joints: {}, yaw: frame.root.yaw, planted: frame.contact
  }))
  const steady = steadySamples(samples, 3)
  const durations = gapsOf(stepsOf(steady.map(s => ({ ...s, joints: { a: [0, 0, 0], b: [0, 0, 0] } })), ['a', 'b'],
    FPS)).map(gap => gap.duration)
  assert.ok(durations.length > 0 && durations.every(d => d === 0), `step durations differ: ${durations}`)
})

for (const name of HUMANOIDS) {
  test(`${name}: a steady run loops on the run take, and a stop then brakes into a stopping take`, () => {
    const p = player(name)
    p.command({ speed: database(name).speeds.run, heading: EAST })
    const running = Array.from({ length: 240 }, () => p.step().clip).slice(48)
    assert.deepEqual([...new Set(running)], ['run'])
    p.command({ speed: 0, heading: EAST })
    const stopping = Array.from({ length: 72 }, () => p.step().clip)
    assert.ok(stopping.some(clip => clip.endsWith('-stop')), stopping.join(' '))
  })

  test(`${name}: at its Froude walking speed the walk plays walk takes in at least 90% of frames`, () => {
    const p = player(name)
    p.command({ speed: database(name).speeds.walk, heading: EAST })
    const walking = Array.from({ length: 240 }, () => p.step().clip).slice(48)
    const share = walking.filter(clip => gaitOf(name, clip) === 'walk').length / walking.length
    assert.ok(share >= 0.9, `${share}: ${[...new Set(walking)].join(', ')}`)
  })
}

test('walk and run speeds scale with the square root of leg length, and the takes play dynamically similar', () => {
  const [knight, dwarf] = ['knight', 'dwarf'].map(database)
  const legs = ['knight', 'dwarf'].map(name => legLength(retargetOptions(name)))
  for (const gait of ['walk', 'run'] as const) {
    assertClose(knight.speeds[gait] / dwarf.speeds[gait], Math.sqrt(legs[0] / legs[1]), 1e-9)
  }
  assertClose(knight.pace / dwarf.pace, Math.sqrt(legs[1] / legs[0]), 1e-9)
  assert.ok(knight.speeds.walk < knight.speeds.run / 2)
})

function idleSeries (name: string, idleLayer: boolean): { spine: number[], share: number } {
  const options = retargetOptions(name)
  const p = player(name, idleLayer)
  p.perform('idle')
  const frames = Array.from({ length: 400 }, () => p.step()).slice(240)
  const ankles = legsOf(options.rig).map(leg => leg.ankle) as [string, string]
  const samples = frames.map(frame => ({ joints: frame.pose, yaw: 0, planted: frame.planted }))
  assert.ok(frames.every(frame => frame.planted.every(Boolean)), 'both feet stay planted')
  return {
    spine: frames.map(frame => Math.hypot(...sub(frame.pose.chest, frame.pose[options.rig.pelvis]))),
    share: weightShift(samples, options.rig.pelvis, ankles, 1).range
  }
}

test('an idle breathes and shifts its weight, feet planted; with the layer off it does neither', () => {
  const height = character('rogue').mannequin.height
  const alive = idleSeries('rogue', true)
  const still = idleSeries('rogue', false)
  const travel = (values: number[]): number => (Math.max(...values) - Math.min(...values)) / height
  assert.ok(travel(alive.spine) >= 0.003 && travel(alive.spine) <= 0.015, `breath ${travel(alive.spine)}`)
  assert.ok(travel(still.spine) < 0.001, `still ${travel(still.spine)}`)
  assert.ok(alive.share >= 0.2, `weight share range ${alive.share}`)
  assert.ok(still.share < 0.05, `still weight share range ${still.share}`)
})

test('an idle rests: no hand waves, and an empty hand hangs below its elbow', () => {
  for (const name of ['rogue', 'wizard']) {
    const p = player(name)
    p.perform('idle')
    const poses = Array.from({ length: 200 }, () => p.step().pose).slice(40)
    for (const side of ['L', 'R']) {
      const hangs = poses.map(pose => sub(pose[`wrist${side}`], pose.chest))
      for (const axis of [0, 1, 2]) {
        const along = hangs.map(at => at[axis])
        const moved = Math.max(...along) - Math.min(...along)
        assert.ok(moved <= 0.05, `${name}: the ${side} hand moves ${moved} m along axis ${axis}`)
      }
      assert.ok(poses.every(pose => pose[`wrist${side}`][1] < pose[`elbow${side}`][1]), `${name}: ${side} hand raised`)
    }
  }
})

test('an idle sets in and starts again without a jump, and sinks into the knees with each breath', () => {
  const p = player('rogue')
  const { height } = character('rogue').mannequin
  const pelvisOf = (): Vec3 => p.step().pose.pelvis
  let before = Array.from({ length: 48 }, pelvisOf).at(-1)!
  const follow = (steps: number): number[] => Array.from({ length: steps }, () => {
    const now = pelvisOf()
    const moved = length(sub(now, before))
    assert.ok(moved <= 0.012 * height, `the pelvis moves ${moved} m in one frame`)
    before = now
    return now[1]
  })
  p.perform('idle')
  const heights = follow(100).slice(40)
  assert.ok(Math.max(...heights) - Math.min(...heights) >= 0.012 * height, 'the body sinks and rises')
  p.command({ speed: 0.01, heading: EAST })
  follow(2)
  p.command({ speed: 0, heading: EAST })
  p.perform('idle')
  follow(20)
})

test('an idle on straight legs turns no shin or thigh far enough to be redrawn', () => {
  const options = retargetOptions('knight')
  const turned = (style: MotionStyle): number => {
    const p = createPlayer({ database: buildDatabase(clips, { ...options, style }), fps: FPS, ground: () => 0 },
      { position: [0, 0, 0], yaw: 0 })
    p.perform('idle')
    const poses = Array.from({ length: 220 }, () => p.step().pose).slice(40)
    const ranges = legsOf(options.rig).flatMap(({ joints }) => [0, 1].map(i => {
      const angles = poses.map(pose => {
        const [, down, ahead] = sub(pose[joints[i + 1]], pose[joints[i]])
        return Math.atan2(ahead, -down) * 180 / Math.PI
      })
      return Math.max(...angles) - Math.min(...angles)
    }))
    return Math.max(...ranges)
  }
  const [straight, usual] = [turned({ straightLegs: true }), turned({})]
  assert.ok(straight < 3, `${straight} degrees`)
  assert.ok(usual > 5.6, `${usual} degrees in the usual idle`)
})

test('an idle rests in a frame with both feet down', () => {
  const clips = loadClips().map(clip => {
    if (clip.kind !== 'idle') return clip
    const frames = clip.frames.map((frame, i) => i < 30 ? { ...frame, contact: [true, false] } : frame)
    return { ...clip, frames } as typeof clip
  })
  const { performances } = buildDatabase(clips, retargetOptions('rogue'), 'punch')
  const idle = performances.find(take => take.kind === 'idle')!
  assert.deepEqual(idle.frames[0].contact, [true, true])
  const { hipL, hipR, ankleL } = idle.frames[0].rotations
  const ahead = (rotation: Matrix): number => -apply(rotation, [0, -1, 0])[2]
  assert.ok(ahead(hipR) > 0.1 && ahead(hipL) < -0.1, 'one foot stands before the other')
  assert.deepEqual(ankleL, IDENTITY)
})

test('an idle keeps the turn the style gives the hips', () => {
  const pelvisOf = (style?: MotionStyle): Matrix => {
    const { performances } = buildDatabase(loadClips(), { ...retargetOptions('rogue'), style }, 'punch')
    return performances.find(take => take.kind === 'idle')!.frames[0].rotations.pelvis
  }
  const tip = (pelvis: Matrix): number => Math.asin(apply(pelvis, [0, 1, 0])[2]) * 180 / Math.PI
  assertClose(tip(pelvisOf({ offset: { pelvis: [15, 0, 0] } })) - tip(pelvisOf()), 15, 1e-6)
})

test('a lap takes whole frames at the whole-lap speed, and a shift adds or removes whole frames', () => {
  const walkers = database('dwarf')
  for (const gait of ['walk', 'run'] as const) {
    const laps = walkers.entries.flatMap(entry => {
      return entry.gait === gait && entry.travel !== undefined ? [Math.hypot(entry.travel[0], entry.travel[2])] : []
    })
    const framesAt = (shift: number): number[] => laps.map(lap => lap * FPS / wholeLapSpeed(walkers, gait, FPS, shift))
    const whole = framesAt(0).filter(frames => Math.abs(frames - Math.round(frames)) < 1e-9)
    assert.ok(whole.length > 0, `${gait}: some loop's lap takes whole frames`)
    for (const shift of [-2, -1, 1, 2]) {
      const shifted = framesAt(shift).some(frames => whole.some(base => Math.abs(frames - base - shift) < 1e-9))
      assert.ok(shifted, `${gait}: shift ${shift}`)
    }
  }
})
