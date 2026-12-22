import type { Mannequin } from './mannequin.ts'
import { checkKnownKeys, isHexColour, isNonEmptyString, isRecord } from './validate.ts'
import type { Validated, ValidationError } from './validate.ts'

export type SkinPart = {
  rows?: string[]
  pivotA?: [number, number]
  pivotB?: [number, number]
  hidden?: boolean
  upright?: boolean
  layer?: number
  from?: string
}

export const VIEWS = ['front', 'frontSide', 'side', 'backSide', 'back'] as const
export type ViewName = typeof VIEWS[number]

export type SkinView = { parts: Record<string, SkinPart>, joints?: Record<string, [number, number]> }

export type Arm = { root: string, body: string, carries: string[] }

export type Skin = {
  name: string
  view?: 'side-right'
  asDrawn?: boolean
  arms?: Arm[]
  lines?: string[]
  palette: Record<string, string>
  parts: Record<string, SkinPart>
  views?: Record<ViewName, SkinView>
}

export const TRANSPARENT_CHAR = '.'
export const MAX_COLOURS = 16
export const MAX_DRAWN_COLOURS = 32
export const MAX_SPRITE_SIZE = 64

const SPRITE_FORM = '{ "rows": ["bb", "bb"], "pivotA": [0, 0] }'
export const ONE_VIEW_FORM = `"view": "side-right", "parts": { "torso": ${SPRITE_FORM} }`
export const FIVE_VIEW_FORM = `"views": { "front": { "parts": { "torso": ${SPRITE_FORM} } }, ` +
  '"frontSide": { "parts": {} }, "side": { "parts": {} }, "backSide": { "parts": {} }, "back": { "parts": {} } }'

const SKIN_FIELDS = ['name', 'view', 'asDrawn', 'arms', 'lines', 'palette', 'parts', 'views'] as const
const PART_FIELDS = ['rows', 'pivotA', 'pivotB', 'hidden', 'upright', 'layer', 'from'] as const

export function validateSkin (input: unknown): Validated<Skin> {
  if (!isRecord(input)) return { errors: [{ path: '', message: 'expected a JSON object' }] }
  const errors: ValidationError[] = []
  checkKnownKeys(input, SKIN_FIELDS, '', errors)
  if (!isNonEmptyString(input.name)) errors.push({ path: 'name', message: 'expected a non-empty string' })
  if (input.asDrawn !== undefined && typeof input.asDrawn !== 'boolean') {
    errors.push({ path: 'asDrawn', message: 'expected true or false' })
  }
  if (input.asDrawn === true && input.views === undefined) {
    errors.push({ path: 'asDrawn', message: `needs the eight-direction form: ${FIVE_VIEW_FORM}` })
  }
  validateArms(input, errors)
  validateLines(input, errors)
  const palette = validatePalette(input.palette, input.asDrawn === true ? MAX_DRAWN_COLOURS : MAX_COLOURS, errors)
  if (input.views !== undefined) {
    if (input.view !== undefined || input.parts !== undefined) {
      errors.push({
        path: 'views',
        message: `an eight-direction skin has 'views' only, its sprites inside views.<view>.parts; drop 'view' and ` +
          `'parts': ${FIVE_VIEW_FORM}`
      })
    }
    if (!isRecord(input.views)) {
      errors.push({ path: 'views', message: `expected an object with ${VIEWS.join(', ')}: ${FIVE_VIEW_FORM}` })
    } else {
      checkKnownKeys(input.views, VIEWS, 'views', errors)
      const views = structuredClone(input.views) as Record<string, unknown>
      const drawnViews = VIEWS.filter(view => {
        const drawn = views[view]
        if (!isRecord(drawn) || !isRecord(drawn.parts)) {
          errors.push({
            path: `views.${view}`,
            message: `expected { "parts": { partName: sprite } }, the sprites inside 'parts': ` +
              `"${view}": { "parts": { "torso": ${SPRITE_FORM} } }`
          })
          return false
        }
        checkKnownKeys(drawn, input.asDrawn === true ? ['parts', 'joints'] : ['parts'], `views.${view}`, errors)
        validateJoints(drawn.joints, `views.${view}.joints`, errors)
        return true
      })
      if (errors.length > 0) return { errors }
      const partsOf: PartsOf = view => (views[view] as { parts: Record<string, unknown> }).parts
      for (const view of drawnViews) resolveFrom(partsOf, view, errors)
      for (const view of drawnViews) {
        for (const [name, part] of Object.entries(partsOf(view))) {
          const path = `views.${view}.parts.${name}`
          validatePart(part, path, palette, errors)
          if (input.asDrawn === true && isRecord(part) && part.upright !== undefined) {
            errors.push({ path: `${path}.upright`, message: 'an asDrawn sprite already stands as drawn; drop upright' })
          }
          if (isRecord(part) && part.upright === true && errors.every(e => !e.path.startsWith(path))) {
            partsOf(view)[name] = laidDown(part as SkinPart, path, errors)
          }
        }
      }
      if (errors.length > 0) return { errors }
      const skin = { ...(structuredClone(input) as unknown as Skin), views: views as Skin['views'] }
      return { value: { ...skin, parts: skin.views!.side.parts }, errors }
    }
    if (errors.length > 0) return { errors }
  }
  const misplaced = VIEWS.filter(view => input[view] !== undefined)
  if (misplaced.length > 0) {
    errors.push({
      path: misplaced[0],
      message: `${misplaced.join(', ')} ${misplaced.length === 1 ? 'goes' : 'go'} inside 'views' of an ` +
        `eight-direction skin, not at the top level: ${FIVE_VIEW_FORM}`
    })
  } else if (input.view !== 'side-right') {
    errors.push({
      path: 'view',
      message: `expected 'side-right' for a one-view skin (${ONE_VIEW_FORM}), or 'views' for an ` +
        `eight-direction skin (${FIVE_VIEW_FORM})`
    })
  }
  if (!isRecord(input.parts)) {
    errors.push({ path: 'parts', message: `expected an object mapping part name to a sprite: ${ONE_VIEW_FORM}` })
  } else {
    for (const [name, part] of Object.entries(input.parts)) validatePart(part, `parts.${name}`, palette, errors)
  }
  if (errors.length > 0) return { errors }
  return { value: structuredClone(input) as unknown as Skin, errors }
}

function validatePalette (palette: unknown, limit: number, errors: ValidationError[]): Set<string> {
  const known = new Set<string>()
  if (!isRecord(palette)) {
    errors.push({ path: 'palette', message: "expected an object mapping one character to '#rrggbb'" })
    return known
  }
  const entries = Object.entries(palette)
  if (entries.length === 0) errors.push({ path: 'palette', message: 'expected at least one colour' })
  if (entries.length > limit) {
    errors.push({ path: 'palette', message: `has ${entries.length} colours; use at most ${limit}` })
  }
  for (const [key, value] of entries) {
    if ([...key].length !== 1) {
      errors.push({ path: `palette.${key}`, message: 'palette keys must be a single character' })
    } else if (key === TRANSPARENT_CHAR) {
      errors.push({ path: `palette.${key}`, message: "'.' is reserved for transparent pixels; pick another character" })
    } else if (!isHexColour(value)) {
      errors.push({ path: `palette.${key}`, message: "expected a colour like '#a1b2c3'" })
    } else {
      known.add(key)
    }
  }
  return known
}

function validatePart (part: unknown, path: string, palette: Set<string>, errors: ValidationError[]): void {
  if (!isRecord(part)) {
    errors.push({ path, message: `expected a sprite object like ${SPRITE_FORM}, or { "hidden": true }` })
    return
  }
  if (VIEWS.some(view => part[view] !== undefined) || isRecord(part.parts)) {
    errors.push({
      path,
      message: `a part is one sprite, not a set of views; views go under 'views' in the eight-direction form: ` +
        `${FIVE_VIEW_FORM}`
    })
    return
  }
  checkKnownKeys(part, PART_FIELDS, path, errors)
  if (part.hidden !== undefined && typeof part.hidden !== 'boolean') {
    errors.push({ path: `${path}.hidden`, message: 'expected true or false' })
  }
  if (part.layer !== undefined && !Number.isInteger(part.layer)) {
    errors.push({ path: `${path}.layer`, message: 'expected a whole number; higher layers draw over lower ones' })
  }
  if (part.upright !== undefined && typeof part.upright !== 'boolean') {
    errors.push({ path: `${path}.upright`, message: 'expected true or false' })
  }
  if (part.hidden === true) return
  const size = validateRows(part.rows, `${path}.rows`, palette, errors)
  for (const key of ['pivotA', 'pivotB'] as const) {
    if (key === 'pivotB' && part.pivotB === undefined) continue
    validatePivot(part[key], `${path}.${key}`, size, errors)
  }
}

type Size = { width: number, height: number } | undefined

function validateRows (rows: unknown, path: string, palette: Set<string>, errors: ValidationError[]): Size {
  if (!Array.isArray(rows) || rows.length === 0 || !rows.every(isNonEmptyString)) {
    errors.push({ path, message: 'expected a non-empty array of non-empty strings, one per pixel row: ["bb", "b."]' })
    return undefined
  }
  const lines = rows.map(row => [...row])
  const width = lines[0].length
  if (lines.some(line => line.length !== width)) {
    errors.push({ path, message: `all rows must have the same length; row lengths are ${lines.map(l => l.length)}` })
    return undefined
  }
  if (width > MAX_SPRITE_SIZE || lines.length > MAX_SPRITE_SIZE) {
    errors.push({
      path,
      message: `sprite is ${width}x${lines.length}; the maximum is ${MAX_SPRITE_SIZE}x${MAX_SPRITE_SIZE}`
    })
    return undefined
  }
  let opaque = 0
  lines.forEach((line, y) => {
    line.forEach((char, x) => {
      if (char === TRANSPARENT_CHAR) return
      if (palette.has(char)) {
        opaque++
        return
      }
      errors.push({
        path: `${path}[${y}]`,
        message: `character '${char}' at column ${x} is not in the palette; known: ${[...palette].join('') || '(none)'}`
      })
    })
  })
  if (opaque === 0 && errors.every(e => !e.path.startsWith(path))) {
    errors.push({ path, message: 'the sprite has no opaque pixels' })
  }
  return { width, height: lines.length }
}

function validatePivot (pivot: unknown, path: string, size: Size, errors: ValidationError[]): void {
  const ok = Array.isArray(pivot) && pivot.length === 2 && pivot.every(Number.isInteger)
  if (!ok) {
    errors.push({ path, message: 'expected [x, y] as integer pixel coordinates in the sprite, such as [2, 5]' })
    return
  }
  if (size === undefined) return
  const [x, y] = pivot as [number, number]
  if (x < 0 || y < 0 || x >= size.width || y >= size.height) {
    errors.push({
      path,
      message: `[${x}, ${y}] is outside the ${size.width}x${size.height} sprite; ` +
        `x is 0..${size.width - 1}, y is 0..${size.height - 1}`
    })
  }
}

function validateArms ({ arms, asDrawn }: Record<string, unknown>, errors: ValidationError[]): void {
  if (arms === undefined) return
  const isArm = (arm: unknown): boolean => {
    return isRecord(arm) && Array.isArray(arm.carries) && [arm.root, arm.body, ...arm.carries].every(isNonEmptyString)
  }
  if (asDrawn !== true || !Array.isArray(arms) || !arms.every(isArm)) {
    const form = '[{ "root": "shoulderL", "body": "chest", "carries": ["elbowL", "wristL"] }]'
    errors.push({ path: 'arms', message: `expected, in an asDrawn skin only: ${form}` })
  }
}

function validateLines ({ lines, asDrawn, palette }: Record<string, unknown>, errors: ValidationError[]): void {
  if (lines === undefined) return
  const isKey = (key: unknown): boolean => typeof key === 'string' && isRecord(palette) && Object.hasOwn(palette, key)
  if (asDrawn !== true || !Array.isArray(lines) || lines.length === 0 || !lines.every(isKey)) {
    errors.push({ path: 'lines', message: 'expected, in an asDrawn skin only, the palette keys of the outline: ["b"]' })
  }
}

function validateJoints (joints: unknown, path: string, errors: ValidationError[]): void {
  if (joints === undefined) return
  const isPixel = (at: unknown): boolean => Array.isArray(at) && at.length === 2 && at.every(Number.isInteger)
  if (!isRecord(joints) || !Object.values(joints).every(isPixel)) {
    const form = '{ "shoulderL": [6, -25] }'
    errors.push({ path, message: `expected joint names mapped to whole pixels from the ground's middle: ${form}` })
  }
}

export function checkSkin (skin: Skin, mannequin: Mannequin): ValidationError[] {
  if (skin.views === undefined) return checkParts(skin.parts, mannequin, 'parts')
  const lying = skin.asDrawn !== true
  const armJoints = (skin.arms ?? []).flatMap(({ root, body, carries }) => [root, body, ...carries])
  const lost = armJoints.filter(joint => !Object.hasOwn(mannequin.joints, joint))
  const strays = lost.map(joint => ({ path: 'arms', message: `unknown joint '${joint}'` }))
  return [...strays, ...VIEWS.flatMap(view => {
    const { parts, joints = {} } = skin.views![view]
    const at = `views.${view}.joints`
    const unknown = Object.keys(joints).filter(joint => !Object.hasOwn(mannequin.joints, joint))
    const used = lying ? [] : [...new Set(mannequin.parts.flatMap(({ a, b }) => [a, b]))]
    return [
      ...checkParts(parts, mannequin, `views.${view}.parts`, lying),
      ...unknown.map(joint => ({ path: `${at}.${joint}`, message: 'unknown joint' })),
      ...used.filter(joint => !Object.hasOwn(joints, joint)).map(joint => {
        return { path: `${at}.${joint}`, message: 'missing: where the art shows this joint, from the ground\'s middle' }
      })
    ]
  })]
}

function checkParts (
  parts: Record<string, SkinPart>, mannequin: Mannequin, at: string, lying = true
): ValidationError[] {
  const errors: ValidationError[] = []
  const names = new Set(mannequin.parts.map(p => p.name))
  for (const part of mannequin.parts) {
    const sprite = Object.hasOwn(parts, part.name) ? parts[part.name] : undefined
    if (sprite === undefined) {
      errors.push({
        path: `${at}.${part.name}`,
        message: `no sprite for part '${part.name}'; draw it, or add { "hidden": true } if it is not visible`
      })
    } else if (sprite.hidden !== true && part.a !== part.b) {
      checkTwoJoint(sprite, `${at}.${part.name}`, lying, errors)
    }
  }
  for (const name of Object.keys(parts)) {
    if (names.has(name)) continue
    errors.push({ path: `${at}.${name}`, message: `unknown part '${name}'; mannequin parts: ${[...names].join(', ')}` })
  }
  return errors
}

function checkTwoJoint (sprite: SkinPart, path: string, lying: boolean, errors: ValidationError[]): void {
  const { pivotA, pivotB } = sprite
  if (pivotA === undefined) return
  if (pivotB === undefined) {
    if (!lying) return
    errors.push({ path: `${path}.pivotB`, message: 'this part spans two joints; add pivotB, the pixel at joint b' })
  } else if (lying && (pivotB[1] !== pivotA[1] || pivotB[0] <= pivotA[0])) {
    errors.push({
      path: `${path}.pivotB`,
      message: `pivotB [${pivotB}] must be on the same row as pivotA [${pivotA}] and to its right ` +
        '(the bone points along +x in the sprite)'
    })
  }
}

type PartsOf = (view: string) => Record<string, unknown>

function resolveFrom (partsOf: PartsOf, view: string, errors: ValidationError[]): void {
  const parts = partsOf(view)
  for (const [name, part] of Object.entries(parts)) {
    if (!isRecord(part) || part.from === undefined) continue
    const path = `views.${view}.parts.${name}.from`
    let target: unknown = part
    const seen = new Set<string>()
    while (isRecord(target) && target.from !== undefined) {
      const ref = String(target.from)
      const [refView, refPart] = ref.includes('.') ? ref.split('.', 2) : [view, ref]
      if (seen.has(`${refView}.${refPart}`) || !(VIEWS as readonly string[]).includes(refView)) {
        target = undefined
        break
      }
      seen.add(`${refView}.${refPart}`)
      target = partsOf(refView)[refPart]
    }
    if (!isRecord(target)) {
      const message = `'${String(part.from)}' is not a sprite (expected 'part' or 'view.part', no loops)`
      errors.push({ path, message })
      continue
    }
    const { from, ...copied } = target
    parts[name] = { ...structuredClone(copied), ...(part.layer === undefined ? {} : { layer: part.layer }) }
  }
}

function laidDown (part: SkinPart, path: string, errors: ValidationError[]): SkinPart {
  const rows = (part.rows ?? []).map(row => [...row])
  const { pivotA, pivotB } = part
  if (pivotA === undefined || pivotB === undefined || pivotB[0] !== pivotA[0] || pivotB[1] <= pivotA[1]) {
    errors.push({
      path: `${path}.pivotB`,
      message: 'an upright sprite needs pivotB in the same column as pivotA and below it (the bone points down)'
    })
    return part
  }
  const width = rows[0].length
  const turned = Array.from({ length: width }, (_, y) => rows.map(row => row[width - 1 - y]).join(''))
  const turn = (p: [number, number]): [number, number] => [p[1], width - 1 - p[0]]
  return { ...part, rows: turned, pivotA: turn(pivotA), pivotB: turn(pivotB) }
}
