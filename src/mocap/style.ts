import { check } from '../formats/schema.ts'
import type { Schema } from '../formats/schema.ts'
import type { Validated, ValidationError } from '../formats/validate.ts'
import { eulerXyz, fromQuaternion, interpolate, IDENTITY, multiply, toQuaternion } from '../math/matrix.ts'
import type { Matrix } from '../math/matrix.ts'
import { random } from '../world/terrain.ts'
import type { BodyFrame } from './retarget.ts'
import { isSpanKey } from './span.ts'

export type MotionStyle = {
  amplitude?: Record<string, number>
  swing?: Record<string, number>
  steady?: Record<string, number>
  offset?: Record<string, [number, number, number]>
  variation?: number
  seed?: number
  rate?: number
  stride?: number
  straightLegs?: boolean
}

const DEGREES = Math.PI / 180

const STYLE_SCHEMA: Schema = {
  kind: 'object',
  fields: {
    amplitude: { kind: 'map', of: { kind: 'number', min: 0, max: 3 }, note: 'joint to a scale of its movement' },
    swing: { kind: 'map', of: { kind: 'number', min: 0, max: 3 }, note: 'the same, in walks, runs and turns only' },
    steady: { kind: 'map', of: { kind: 'number', min: 0, max: 1 }, note: 'joint held at rest: 0 free, 1 fixed' },
    offset: { kind: 'map', of: { kind: 'vec3' }, note: 'joint to a fixed turn [x, y, z] in degrees' },
    variation: { kind: 'number', min: 0, max: 20, note: 'degrees of seeded offset on every joint' },
    seed: { kind: 'number', integer: true },
    rate: { kind: 'number', min: 0.5, max: 2, note: 'playback speed' },
    stride: { kind: 'number', min: 0.5, max: 2, note: 'scale of the path' },
    straightLegs: { kind: 'boolean', note: 'an idle stands with straight legs and level hips' }
  },
  optional: ['amplitude', 'swing', 'steady', 'offset', 'variation', 'seed', 'rate', 'stride', 'straightLegs']
}

export function validateStyle (input: unknown): Validated<MotionStyle> {
  const errors: ValidationError[] = []
  check(input, STYLE_SCHEMA, '', errors)
  return errors.length > 0 ? { errors } : { value: input as MotionStyle, errors }
}

export function meanRotation (rotations: Matrix[]): Matrix {
  const sum = [0, 0, 0, 0]
  const first = toQuaternion(rotations[0])
  for (const rotation of rotations) {
    const q = toQuaternion(rotation)
    const sign = q.reduce((dot, v, i) => dot + v * first[i], 0) < 0 ? -1 : 1
    q.forEach((v, i) => { sum[i] += sign * v })
  }
  return fromQuaternion(sum)
}

export function applyStyle (frames: BodyFrame[], style: MotionStyle, kind?: string): void {
  if (frames.length === 0) return
  const joints = Object.keys(frames[0].rotations).filter(key => !isSpanKey(key)).sort()
  const next = random(style.seed ?? 1)
  const spread = (style.variation ?? 0) * DEGREES
  const turns = new Map(joints.map(joint => {
    const [x, y, z] = style.offset?.[joint] ?? [0, 0, 0]
    const fixed = eulerXyz(x * DEGREES, y * DEGREES, z * DEGREES)
    const varied = spread === 0 ? IDENTITY : eulerXyz((2 * next() - 1) * spread, 0, (2 * next() - 1) * spread)
    return [joint, multiply(varied, fixed)]
  }))
  for (const joint of joints) {
    const amplitude = (style.amplitude?.[joint] ?? 1) * (style.swing?.[joint] ?? 1)
    const mean = amplitude === 1 ? undefined : meanRotation(frames.map(frame => frame.rotations[joint]))
    const turn = turns.get(joint) as Matrix
    const held = kind === 'attack' ? 0 : style.steady?.[joint] ?? 0
    for (const frame of frames) {
      const scaled = mean === undefined ? frame.rotations[joint] : interpolate(mean, frame.rotations[joint], amplitude)
      frame.rotations[joint] = multiply(turn, held === 0 ? scaled : interpolate(scaled, IDENTITY, held))
    }
  }
}
