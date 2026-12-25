import { test } from 'node:test'
import assert from 'node:assert/strict'
import { REACTIONS } from '../src/mocap/clip.ts'
import type { Reaction } from '../src/mocap/clip.ts'
import { buildDatabase } from '../src/mocap/database.ts'
import { createPlayer } from '../src/mocap/player.ts'
import { length, sub } from '../src/math/vec.ts'
import type { Pose } from '../src/motion/pose.ts'
import { character, HUMANOIDS, loadClips, retargetOptions } from './mocap-fixtures.ts'

const FPS = 24
const MOST_AWAY = 0.07
const BODY = ['chest', 'head', 'elbowL', 'elbowR', 'wristL', 'wristR', 'kneeL', 'kneeR', 'ankleL', 'ankleR']
const clips = loadClips()
const databases = new Map(HUMANOIDS.map(name => [name, buildDatabase(clips, retargetOptions(name))]))

function played (name: string, kind: Reaction, settling = 0): Pose[] {
  const database = databases.get(name)!
  const p = createPlayer({ database, fps: FPS, ground: () => 0 }, { position: [0, 0, 0], yaw: 0 })
  const poses = Array.from({ length: 48 }, () => p.step().pose).slice(-1)
  assert.ok(p.perform(kind))
  while (p.performing()) poses.push(p.step().pose)
  return [...poses, ...Array.from({ length: settling }, () => p.step().pose)]
}

function apart (a: Pose, b: Pose, name: string): number {
  const { height } = character(name).mannequin
  return BODY.reduce((sum, joint) => sum + length(sub(a[joint], b[joint])), 0) / BODY.length / height
}

function furthest (poses: Pose[], name: string): number {
  const away = poses.map(pose => apart(pose, poses[0], name))
  return away.indexOf(Math.max(...away))
}

test('the reactions to a blow come at once and look unlike each other', () => {
  for (const name of HUMANOIDS) {
    const peaks = REACTIONS.map(kind => {
      const poses = played(name, kind)
      const at = furthest(poses, name)
      assert.ok(at <= 0.45 * FPS, `${name}: the ${kind} is at its furthest in frame ${at}`)
      return poses[at]
    })
    for (const [i, j] of [[0, 1], [0, 2], [1, 2]]) {
      const far = apart(peaks[i], peaks[j], name)
      assert.ok(far >= 0.08, `${name}: ${REACTIONS[i]} and ${REACTIONS[j]} are ${far} of the height apart`)
    }
  }
})

test('a flinch and a fold keep both feet in place, a stagger steps back with one and both return', () => {
  for (const name of HUMANOIDS) {
    const moved = (kind: Reaction, settling?: number): number[][] => {
      const poses = played(name, kind, settling)
      return ['ankleL', 'ankleR'].map(foot => poses.map(pose => length(sub(pose[foot], poses[0][foot]))))
    }
    for (const kind of ['flinch', 'fold'] as const) {
      const most = Math.max(...moved(kind).flat())
      assert.ok(most <= 0.03, `${name}: a foot moves ${most} m in the ${kind}`)
    }
    const feet = moved('stagger', FPS)
    const step = Math.max(...feet[1]) / character(name).mannequin.height
    assert.ok(step >= 0.1, `${name}: the step is ${step} of the height`)
    for (const foot of feet) assert.ok(foot.at(-1)! <= MOST_AWAY, `${name}: a foot ends ${foot.at(-1)} m away`)
  }
})

test('in a fold the empty hand goes to the belly and a hand that carries something stays clear of it', () => {
  const poses = played('knight', 'fold')
  const { pelvis, chest, wristL, wristR } = poses[furthest(poses, 'knight')]
  const belly = [0, 1, 2].map(k => (pelvis[k] + chest[k]) / 2) as Pose[string]
  const [free, armed] = [wristL, wristR].map(at => length(sub(at, belly)))
  assert.ok(free < 0.7 * armed, `the empty hand is ${free} m from the belly, the sword hand ${armed} m`)
})
