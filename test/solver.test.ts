import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Mannequin } from '../src/formats/mannequin.ts'
import type { Chain, SimMaterial, Wind } from '../src/formats/sim.ts'
import { createRootTrack } from '../src/motion/script.ts'
import type { Pose } from '../src/motion/pose.ts'
import { restPose } from '../src/motion/pose.ts'
import type { RootState, Script } from '../src/motion/script.ts'
import type { Vec3 } from '../src/math/vec.ts'
import { anchorWorld, bodyCollider, toWorld } from '../src/sim/body.ts'
import { buildChain } from '../src/sim/cloth.ts'
import type { System } from '../src/sim/cloth.ts'
import { step, windAt } from '../src/sim/solver.ts'
import type { Environment } from '../src/sim/solver.ts'
import { assertClose } from './helpers.ts'
import { ball, rootAt } from './rendering-fixtures.ts'

const DT = 1 / 240
const env: Environment = { gravity: [0, -9.81, 0], particleRadius: 0.02 }
const still: RootState = rootAt()
const stillTrack = (): RootState => still

const body: Mannequin = {
  name: 'test',
  height: 2,
  joints: { top: [0, 2, 0], origin: [0, 0, 0] },
  parts: [ball('ball', 'origin', 0.5)],
  decals: []
}

const rope: SimMaterial = {
  name: 'rope', particleMass: 0.05, stretchCompliance: 0, bendCompliance: 1e-4, damping: 1, drag: 0
}

type Track = (t: number) => RootState

function run (system: System, options: Partial<Environment>, seconds: number, track: Track = stillTrack): void {
  const steps = Math.round(seconds / DT)
  for (let k = 1; k <= steps; k++) {
    step(system, { env: { ...env, ...options }, body, exclude: [], track, t: k * DT, dt: DT })
  }
}

function chain (links: number, direction: [number, number, number], material: SimMaterial): System {
  return buildChain({ anchor: 'top', links, linkLength: 0.1, direction, material: material.name }, body, material)
}

function linkLengths (system: System): number[] {
  const p = system.particles.position
  return system.constraints.slice(0, system.particles.count - 1).map(c => (
    Math.hypot(p[3 * c.a] - p[3 * c.b], p[3 * c.a + 1] - p[3 * c.b + 1], p[3 * c.a + 2] - p[3 * c.b + 2])
  ))
}

test('a 10-link chain pinned horizontally settles hanging down from its pins with links near rest length', () => {
  const system = chain(10, [1, 0, 0], { ...rope, damping: 2 })
  run(system, {}, 5)
  const p = system.particles.position
  for (let i = 3; i <= 10; i++) {
    assertClose(p[3 * i], 0.22, 0.02)
    assertClose(p[3 * i + 1], 1.84 - 0.1 * (i - 3), 0.02)
  }
  for (const length of linkLengths(system).slice(3)) assert.ok(Math.abs(length - 0.1) <= 0.002, `link ${length}`)
})

test('a free particle dropped on a sphere ends outside it', () => {
  const system = chain(1, [0, 1, 0], rope)
  system.pins.length = 0
  system.particles.inverseMass.fill(1 / 0.05)
  system.constraints.length = 0
  system.particles.position.set([0.1, 1.5, 0, 0.3, 1.5, 0])
  system.particles.previous.set(system.particles.position)
  run(system, {}, 2)
  const collider = bodyCollider(body, [], still)
  for (let i = 0; i < 2; i++) {
    const p = system.particles.position
    const d = collider.distance([p[3 * i], p[3 * i + 1], p[3 * i + 2]])
    assert.ok(d >= env.particleRadius - 1e-6, `distance ${d}`)
    assert.ok(p[3 * i + 1] < 1.5)
  }
})

function pendulumEnergy (damping: number, length: number, dt: number): number {
  const material = { ...rope, damping }
  const pendulum: Chain = { anchor: 'top', links: 2, linkLength: length, direction: [1, 0, 0], material: 'rope' }
  const system = buildChain(pendulum, body, material)
  system.constraints.splice(2)
  const steps = Math.round(1 / dt)
  for (let k = 1; k <= steps; k++) {
    step(system, { env, body, exclude: [], track: stillTrack, t: k * dt, dt })
  }
  const p = system.particles
  const v = Math.hypot(
    p.position[6] - p.previous[6], p.position[7] - p.previous[7], p.position[8] - p.previous[8]
  ) / dt
  const mass = 0.05
  const total = 0.5 * mass * v * v + mass * 9.81 * (p.position[7] - (2 - length))
  return total / (mass * 9.81 * length)
}

test('an undamped pendulum keeps most of its energy over a second and a damped one loses most', () => {
  const free = pendulumEnergy(0, 1, DT)
  const damped = pendulumEnergy(2, 1, DT)
  assert.ok(free > 0.9 && free < 1.05, `undamped ${free}`)
  assert.ok(damped < 0.5, `damped ${damped}`)
})

test('a 0.05 m pendulum with 40 substeps per 24 fps frame keeps its energy', () => {
  const energy = pendulumEnergy(0, 0.05, 1 / 960)
  assert.ok(energy > 0.6 && energy < 1.05, `energy ${energy}`)
})

test('wind pushes free particles toward the wind direction through drag', () => {
  const system = chain(3, [0, -1, 0], { ...rope, drag: 0.05 })
  run(system, { wind: { direction: [1, 0, 0], speed: 5, gust: 0 }, gravity: [0, -9.81, 0] }, 2)
  assert.ok(system.particles.position[9] > 0.05, `x = ${system.particles.position[9]}`)
})

test('windAt is zero without wind, normalises the direction and gusts within its share of the speed', () => {
  assert.deepEqual(windAt(undefined, 1), [0, 0, 0])
  const steady = windAt({ direction: [3, 0, 4], speed: 10, gust: 0 }, 2)
  assertClose(steady[0], 6, 1e-9)
  assertClose(steady[2], 8, 1e-9)
  const speeds = Array.from({ length: 50 }, (_, i) => windAt({ direction: [0, 0, 2], speed: 4, gust: 0.5 }, i / 10)[2])
  assert.ok(speeds.every(speed => speed >= 2 && speed <= 6), `speeds ${Math.min(...speeds)}..${Math.max(...speeds)}`)
  assert.ok(Math.max(...speeds) - Math.min(...speeds) > 1)
})

test('two identical systems step to identical bytes', () => {
  const wind: Wind = { direction: [1, 0, 0.5], speed: 4, gust: 0.5 }
  const a = chain(6, [1, 0, 0], { ...rope, drag: 0.02 })
  const b = chain(6, [1, 0, 0], { ...rope, drag: 0.02 })
  run(a, { wind }, 1)
  run(b, { wind }, 1)
  assert.ok(Buffer.from(a.particles.position.buffer).equals(Buffer.from(b.particles.position.buffer)))
  assert.ok(a.particles.position.every(Number.isFinite))
})

test('pinned particles follow a moving root', () => {
  const walk: Script = {
    segments: [{ action: 'move', speed: 1, duration: 1 }, { action: 'hold', duration: 1 }],
    accelSeconds: 0.2
  }
  const turn: Script = {
    segments: [{ action: 'turn', degrees: 90, duration: 1 }, { action: 'hold', duration: 1 }],
    accelSeconds: 0.2
  }
  for (const t of [createRootTrack(walk), createRootTrack(turn)]) {
    const system = chain(3, [0, -1, 0], rope)
    system.pins[0].offset = [0.1, 0, 0.05]
    run(system, {}, 1.5, t)
    const root = t(1.5)
    const expected = toWorld([0.1, 2, 0.05], root)
    const p = system.particles.position
    assertClose(p[0], expected[0], 1e-9)
    assertClose(p[1], expected[1], 1e-9)
    assertClose(p[2], expected[2], 1e-9)
    assertClose(anchorWorld(body, 'top', root)[1], 2, 1e-9)
  }
})

function freeParticle (mass: number, material: Partial<SimMaterial>): System {
  const system = chain(1, [0, 1, 0], { ...rope, particleMass: mass, ...material })
  system.pins.length = 0
  system.particles.inverseMass.fill(1 / mass)
  system.constraints.length = 0
  system.particles.position.set([2, 5, 0, 3, 5, 0])
  system.particles.previous.set(system.particles.position)
  return system
}

test('drag on a very light particle stays stable and approaches the wind speed', () => {
  const system = freeParticle(0.001, { damping: 0, drag: 1 })
  const wind: Wind = { direction: [1, 0, 0], speed: 5, gust: 0 }
  run(system, { wind, gravity: [0, 0, 0] }, 1)
  const p = system.particles
  const speed = Math.hypot(p.position[0] - p.previous[0], p.position[1] - p.previous[1]) / DT
  assert.ok(Number.isFinite(speed))
  assertClose(speed, 5, 0.1)
})

test('damping acts on the velocity relative to the moving body only', () => {
  const moving: RootState = { position: [0, 0, 0], yaw: 0, velocity: [1, 0, 0], angularVelocity: 0.5 }
  const system = freeParticle(0.05, { damping: 120, drag: 0 })
  system.particles.position.set([2, 5, 0, 2, 5, 0])
  system.particles.previous.set([2 - DT, 5, DT, 2, 5, 0])
  step(system, { env: { ...env, gravity: [0, 0, 0] }, body, exclude: [], track: () => moving, t: DT, dt: DT })
  const p = system.particles.position
  assertClose((p[0] - 2) / DT, 1, 1e-9)
  assertClose(p[2] / DT, -1, 1e-9)
  assertClose((p[3] - 2) / DT, 0.5, 1e-9)
  assertClose(p[5] / DT, -0.5, 1e-9)
})

function frozen (pose: Pose): (t: number) => Pose {
  return () => pose
}

test('a rest pose function gives byte-identical results to no pose function', () => {
  const wind: Wind = { direction: [1, 0, 0.5], speed: 4, gust: 0.5 }
  const a = chain(6, [1, 0, 0], { ...rope, drag: 0.02 })
  const b = chain(6, [1, 0, 0], { ...rope, drag: 0.02 })
  run(a, { wind }, 1)
  const pose = frozen(restPose(body))
  for (let k = 1; k <= Math.round(1 / DT); k++) {
    step(b, { env: { ...env, wind }, body, exclude: [], track: stillTrack, pose, t: k * DT, dt: DT })
  }
  assert.ok(Buffer.from(a.particles.position.buffer).equals(Buffer.from(b.particles.position.buffer)))
})

test('a pin on a joint that the pose moves follows it', () => {
  const system = chain(2, [0, -1, 0], rope)
  const moved: Pose = { ...restPose(body), top: [0.3, 2.5, -0.2] }
  step(system, { env, body, exclude: [], track: stillTrack, pose: frozen(moved), t: DT, dt: DT })
  const p = system.particles.position
  assertClose(p[0], 0.3, 1e-9)
  assertClose(p[1], 2.5, 1e-9)
  assertClose(p[2], -0.2, 1e-9)
})

test('a particle resting on a part that the pose moves is pushed with it', () => {
  const system = freeParticle(0.05, { damping: 1000, drag: 0 })
  system.particles.position.set([0.55, 0, 0, 5, 5, 5])
  system.particles.previous.set(system.particles.position)
  const frame = (t: number): number => Math.ceil(t / (1 / 24) - 1e-9)
  const poses = Array.from({ length: 25 }, (_, i) => ({ ...restPose(body), origin: [0.3 * i / 24, 0, 0] as Vec3 }))
  const pose = (t: number): Pose => poses[frame(t)]
  for (let k = 1; k <= 240; k++) {
    step(system, { env: { ...env, gravity: [0, 0, 0] }, body, exclude: [], track: stillTrack, pose, t: k * DT, dt: DT })
  }
  assertClose(system.particles.position[0], 0.3 + 0.5 + env.particleRadius, 1e-3)
})

test('a lifted weight brings a chain thrown level down sooner and leaves a hanging one alone', () => {
  const tipAfter = (seconds: number, direction: [number, number, number], liftedWeight?: number): number[] => {
    const system = chain(6, direction, { ...rope, liftedWeight })
    run(system, {}, seconds)
    return [...system.particles.position.slice(-3)]
  }
  const [light, heavy] = [undefined, 6].map(weight => tipAfter(0.15, [1, 0, 0], weight)[1])
  assert.ok(heavy < light - 0.1, `the tip is at ${heavy} m, ${light} m without the weight`)
  assert.deepEqual(tipAfter(0.5, [0.2, -1, 0], 6), tipAfter(0.5, [0.2, -1, 0]))
})
