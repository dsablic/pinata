import { MAX_SPRITE_SIZE, VIEWS } from '../formats/skin.ts'
import type { ViewName } from '../formats/skin.ts'
import { checkKnownKeys, isFiniteNumber, isNonEmptyString, isRecord } from '../formats/validate.ts'
import type { Validated, ValidationError } from '../formats/validate.ts'
import { biped } from '../formats/starter.ts'
import { CAPE_JOINTS, hasCape } from './cape.ts'
import { ITEM_JOINTS } from './item.ts'

export type Point = [number, number]
export type MarkedView = { image: string, points: Record<string, Point>, widths?: Record<string, number> }
export type Marks = {
  name: string, height?: number, carrying?: string[], clearShadow?: boolean,
  views: Partial<Record<ViewName, MarkedView>>
}

const LIMB_JOINTS = ['hip', 'knee', 'ankle', 'toe', 'shoulder', 'elbow', 'wrist', 'hand']
export const JOINTS = [
  'pelvis', 'chest', 'head', 'headTop', ...LIMB_JOINTS.flatMap(joint => [`${joint}L`, `${joint}R`])
]
export const KNOWN = [...JOINTS, ...CAPE_JOINTS, ...ITEM_JOINTS]
const PARTS = biped().parts.map(({ name }) => name)
const NEEDED = ['pelvis', 'chest', 'head', 'headTop']
const HANDS = ['handL', 'handR']
const LEAST_HEIGHT = 16
const FORM = '{ "image": "front.png", "points": { "pelvis": [32, 49] } }'

function validateView (view: string, input: unknown, errors: ValidationError[]): void {
  const path = `views.${view}`
  if (!isRecord(input) || !isRecord(input.points)) {
    errors.push({ path, message: `expected a view like ${FORM}` })
    return
  }
  checkKnownKeys(input, ['image', 'points', 'widths'], path, errors)
  if (!isNonEmptyString(input.image)) errors.push({ path: `${path}.image`, message: 'expected a PNG file name' })
  for (const [name, at] of Object.entries(input.points)) {
    if (!KNOWN.includes(name)) {
      errors.push({ path: `${path}.points.${name}`, message: `unknown joint; joints: ${KNOWN.join(', ')}` })
    } else if (!Array.isArray(at) || at.length !== 2 || !at.every(isFiniteNumber)) {
      errors.push({ path: `${path}.points.${name}`, message: 'expected [x, y] in pixels of the image' })
    }
  }
  for (const name of NEEDED) {
    if (input.points[name] === undefined) errors.push({ path: `${path}.points.${name}`, message: 'mark this joint' })
  }
  if (input.widths === undefined) return
  if (isRecord(input.widths)) checkKnownKeys(input.widths, PARTS, `${path}.widths`, errors)
  if (!isRecord(input.widths) || !Object.values(input.widths).every(v => isFiniteNumber(v) && v > 0)) {
    errors.push({ path: `${path}.widths`, message: 'expected part names mapped to widths in pixels of the image' })
  }
}

function tipsNeeded (marked: Record<string, unknown>[]): string[] {
  const ends = ['L', 'R'].filter(arm => marked.some(points => points[`itemEnd${arm}`] !== undefined))
  return ends.map(arm => `itemTip${arm}`)
}

export function validateMarks (input: unknown): Validated<Marks> {
  if (!isRecord(input)) return { errors: [{ path: '', message: 'expected a JSON object' }] }
  const errors: ValidationError[] = []
  checkKnownKeys(input, ['name', 'height', 'carrying', 'clearShadow', 'views'], '', errors)
  if (!isNonEmptyString(input.name)) errors.push({ path: 'name', message: 'expected a non-empty string' })
  const { height } = input
  const fits = Number.isInteger(height) && Number(height) >= LEAST_HEIGHT && Number(height) <= MAX_SPRITE_SIZE
  if (height !== undefined && !fits) {
    errors.push({ path: 'height', message: `expected a whole number of pixels, ${LEAST_HEIGHT} to ${MAX_SPRITE_SIZE}` })
  }
  const { carrying } = input
  if (carrying !== undefined && !(Array.isArray(carrying) && carrying.every(hand => HANDS.includes(hand)))) {
    errors.push({ path: 'carrying', message: 'expected the hands that carry something: ["handR"], or [] for none' })
  }
  if (input.clearShadow !== undefined && typeof input.clearShadow !== 'boolean') {
    errors.push({ path: 'clearShadow', message: 'expected true to cut off a soft shadow under the feet, or false' })
  }
  if (!isRecord(input.views) || Object.keys(input.views).length === 0) {
    errors.push({ path: 'views', message: `expected at least one view: { "front": ${FORM} }` })
    return { errors }
  }
  const { views } = input
  checkKnownKeys(views, VIEWS, 'views', errors)
  for (const [view, marked] of Object.entries(views)) validateView(view, marked, errors)
  const marked = Object.values(views).flatMap(view => isRecord(view) && isRecord(view.points) ? [view.points] : [])
  for (const joint of [...JOINTS, ...(hasCape(marked) ? CAPE_JOINTS : []), ...tipsNeeded(marked)]) {
    if (marked.some(points => points[joint] !== undefined)) continue
    errors.push({ path: 'views', message: `joint '${joint}' is marked in no view; mark it in at least one` })
  }
  return errors.length > 0 ? { errors } : { value: input as Marks, errors }
}
