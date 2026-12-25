import type { Mannequin } from '../formats/mannequin.ts'
import {
  checkSkin, MAX_DRAWN_COLOURS, MAX_SPRITE_SIZE, TRANSPARENT_CHAR, validateSkin, VIEWS
} from '../formats/skin.ts'
import type { Skin, SkinPart, ViewName } from '../formats/skin.ts'
import type { StarterFiles } from '../formats/starter.ts'
import { getPixel, TRANSPARENT } from '../image.ts'
import type { Image } from '../image.ts'
import { boxOf, crop } from '../benchmark/frames.ts'
import type { Box } from '../benchmark/frames.ts'
import { canvasOf } from '../export/record.ts'
import { formatErrors } from '../formats/validate.ts'
import { freshPainting, paintSprite } from '../page/sprite.ts'
import type { Skinned } from '../page/sprite.ts'
import type { Camera } from '../raster/camera.ts'
import { turnToWorld } from '../world/yaw.ts'
import { bodyColours, bodyOf, CAPE, capeColours, withCape, withMiddles } from './cape.ts'
import type { CapeLook } from './cape.ts'
import { bonesOf, cutParts, layerOf, nearFirst, widthsOf } from './cut.ts'
import { figuresOf } from './figures.ts'
import {
  camera, facingOf, fitJoints, fittedPackage, groundUnder, restPixel, swappedSides, worstHeight, yawOf
} from './fit.ts'
import type { Bone, Owned } from './cut.ts'
import { headColours, withHanging } from './hanging.ts'
import type { Joints, Placed, Views } from './fit.ts'
import { HUE_WEIGHT, LINE_LIGHTNESS, recoloured } from './convert.ts'
import { conversionOf, DEFAULT_HEIGHT } from './conversion.ts'
import type { Conversion } from './conversion.ts'
import { guideOf, onDrawn } from './guides.ts'
import type { Guide } from './guides.ts'
import { fillHidden, keyOf, lineOf, pointOf } from './hidden.ts'
import type { Filled, Pixels } from './hidden.ts'
import { MOST_HEIGHT_GAP, normalise, OTHER_HEIGHT } from './normalise.ts'
import type { Normalised, NormalisedView, Source } from './normalise.ts'
import { coloursIn, okLab, paletteOf } from './palette.ts'
import { KNOWN } from './points.ts'
import type { Marks, MarkedView, Point } from './points.ts'
import { medianOf } from './samples.ts'
import { holdingArms, isItem, ITEM_JOINTS, itemColours, withEdges, withItemSeeds } from './item.ts'
import type { ItemColours } from './item.ts'
import { counterpart, mirroredAsDrawn } from '../style/views.ts'
import { carries, swingStyle } from './swing.ts'
import type { Arm } from './swing.ts'
import { heldTogether, turnedFrom, turnedView } from './turned.ts'
import type { Bones, Drawn, Turned } from './turned.ts'

export type Hidden = { view: ViewName, part: string, invented: number, seen: number }
export type RoundTrip = { view: ViewName, changed: number }
export type Imported = {
  files: StarterFiles
  look: Skinned
  conversion?: Conversion
  views: Partial<Record<ViewName, Image>>
  normalised: Normalised
  hidden: Hidden[]
  carrying: Arm[]
  holding: Arm[]
  copied: Partial<Record<ViewName, ViewName>>
  turned: Partial<Record<ViewName, Turned>>
  guides: Partial<Record<ViewName, Guide>>
  redraw: Marks
  roundTrip: RoundTrip[]
  misfit: { joint: string, view: string, pixels: number }
}

const KEYS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'
const SIDE = VIEWS.indexOf('side')
const TOO_THIN = 'the art there is too thin for this height; set a larger "height" or draw that part wider'
const OUTLINED_SHARE = 0.7
const SOLE_REACH = 3
const SIDES: Arm[] = ['L', 'R']
const ARMS = SIDES.map(side => {
  return { root: `shoulder${side}`, body: 'chest', carries: [`elbow${side}`, `wrist${side}`, `hand${side}`] }
})
const SOLE_SHARE = 0.1
const GUIDE_MARGIN = 6
const UPRIGHT = 'head'
const NECK_ROWS = 3

type Art = { image: Image, unreduced: Image, placed: Placed, widths: Record<string, number>, tall: number }

function soleUnder (image: Image, [cx, cy]: Point, deepest: number): number {
  const columns = Array.from({ length: 2 * SOLE_REACH + 1 }, (_, i) => cx + i - SOLE_REACH)
  const soles = columns.map(x => {
    let y = cy
    while (getPixel(image, x, y + 1) !== TRANSPARENT) y++
    return y
  })
  return Math.max(cy, ...soles.filter(y => y - cy <= deepest))
}

function groundOf (image: Image, points: Record<string, Point>): number {
  const feet = ['ankleL', 'toeL', 'ankleR', 'toeR'].filter(joint => points[joint] !== undefined)
  const deepest = SOLE_SHARE * (Math.max(...feet.map(joint => points[joint][1])) - points.headTop[1])
  if (feet.length > 0) return 1 + Math.max(...feet.map(joint => soleUnder(image, points[joint], deepest)))
  return 1 + Math.max(...figuresOf(image).regions[0].map(at => Math.floor(at / image.width)))
}

function artOf (marked: MarkedView, { image, unreduced, scale, origin }: NormalisedView): Art {
  const toArt = ([x, y]: Point): Point => {
    return [Math.floor((x - origin[0]) / scale), Math.floor((y - origin[1]) / scale)]
  }
  const points = Object.fromEntries(Object.entries(marked.points).map(([joint, at]) => [joint, toArt(at)]))
  const ground = groundOf(image, points)
  const tall = ground - points.headTop[1]
  const given = Object.entries(marked.widths ?? {}).map(([part, width]) => [part, width / scale])
  const widths = { ...widthsOf(points, tall), ...Object.fromEntries(given) }
  return { image, unreduced, placed: { points, centre: points.pelvis[0], ground }, widths, tall }
}

function spriteOf ({ own, invented }: Filled, pivots: Point[], letters: Map<number, string>, layer: number): SkinPart {
  const cells = new Map([...invented, ...own])
  if (cells.size === 0) return { hidden: true }
  const at = [...[...cells.keys()].map(pointOf), ...pivots]
  const [left, top] = [0, 1].map(k => Math.min(...at.map(p => p[k])))
  const [right, bottom] = [0, 1].map(k => Math.max(...at.map(p => p[k])))
  const rows = Array.from({ length: bottom - top + 1 }, (_, y) => {
    return Array.from({ length: right - left + 1 }, (_, x) => {
      const rgb = cells.get(keyOf(left + x, top + y))
      return rgb === undefined ? TRANSPARENT_CHAR : letters.get(rgb) as string
    }).join('')
  })
  const [pivotA, pivotB] = pivots.map(([x, y]): Point => [x - left, y - top])
  return { rows, pivotA, pivotB, layer }
}

function edgesOf (image: Image): Map<number, number> {
  const counts = new Map<number, number>()
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const rgb = getPixel(image, x, y)
      if (rgb === TRANSPARENT) continue
      const beside = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dy]) => getPixel(image, x + dx, y + dy))
      if (beside.includes(TRANSPARENT)) counts.set(rgb, (counts.get(rgb) ?? 0) + 1)
    }
  }
  return counts
}

function outlineOf (counts: Map<number, number>): number {
  const dark = new Map([...counts].filter(([rgb]) => okLab(rgb)[0] <= LINE_LIGHTNESS))
  return commonest(dark.size > 0 ? dark : counts)
}

function commonest (counts: Map<number, number>): number {
  return [...counts].reduce((best, one) => one[1] > best[1] ? one : best)[0]
}

function isDark (rgb: number): boolean {
  return okLab(rgb)[0] <= LINE_LIGHTNESS
}

function edgesIn (arts: Art[]): Map<number, number> {
  const counts = new Map<number, number>()
  const edges = arts.flatMap(({ image }) => [...edgesOf(image)])
  for (const [rgb, count] of edges) counts.set(rgb, (counts.get(rgb) ?? 0) + count)
  return counts
}

function linesOf (arts: Art[], letters: Map<number, string>): string[] {
  const counts = edgesIn(arts)
  const outline = outlineOf(counts)
  if (!isDark(outline)) return []
  const isLine = lineOf(outline)
  const drawn = [...counts].reduce((sum, [rgb, count]) => isLine(rgb) ? sum + count : sum, 0)
  if (drawn < OUTLINED_SHARE * [...counts.values()].reduce((sum, count) => sum + count, 0)) return []
  const others = [...letters.keys()].filter(rgb => rgb !== outline && isLine(rgb))
  return [outline, ...others].map(rgb => letters.get(rgb) as string)
}

type CutView = Drawn & { hidden: Hidden[], carrying: Arm[], pixels: Record<string, Pixels> }
type Boned = { bones: Bone[], owned: Owned }
type Colours = { joints: Joints, cape: CapeLook, items: ItemColours }
type Cutting = Boned & { joints: Joints, letters: Map<number, string>, front?: CutView, fillsHollow: boolean }

const LEG_JOINT = /^(hip|knee|ankle|toe)[LR]$/

function fittedPoints (view: ViewName, { placed }: Art, joints: Joints): Record<string, Point> {
  const { points, centre, ground } = placed
  return withMiddles(Object.fromEntries(Object.keys(joints).map((joint): [string, Point] => {
    if (points[joint] !== undefined) return [joint, points[joint]]
    const [u, v] = restPixel(joints, joint, view)
    const other = LEG_JOINT.test(joint) ? points[counterpart(joint)] : undefined
    if (other === undefined) return [joint, [u + centre, v + ground]]
    const [x, y] = restPixel(joints, counterpart(joint), view)
    return [joint, [other[0] + u - x, other[1] + v - y]]
  })), Math.floor)
}

function capeLook (arts: Map<ViewName, Art>, joints: Joints): CapeLook {
  const outline = outlineOf(edgesIn([...arts.values()]))
  if (joints.capeTopL === undefined) return { colours: [], body: [], outline }
  const front = arts.get('front')
  const body = front === undefined ? [] : bodyColours(front.image, fittedPoints('front', front, joints), outline)
  const shown = [...arts].map(([view, art]) => ({ view, image: art.image, points: fittedPoints(view, art, joints) }))
  return { colours: capeColours(shown, body, outline), body, outline }
}

function refuseLost (cuts: Map<ViewName, CutView>, part: string, said: string): void {
  const seen = [...cuts.values()].map(({ pixels, guessed }) => (pixels[part]?.size ?? 1) - (guessed[part]?.size ?? 0))
  if (seen.every(count => count <= 0)) throw new Error(said)
}

function downToSole (bone: Bone): Bone {
  const { name, a: [, ankle], b: [x, toe] } = bone
  return name.startsWith('foot') && toe < ankle ? { ...bone, b: [x, 2 * ankle - toe] } : bone
}

function bonesIn (view: ViewName, art: Art, joints: Joints): Bone[] {
  const bones = bonesOf(bodyOf(joints).parts, fittedPoints(view, art, joints), art.widths).map(downToSole)
  return nearFirst(bones.sort((a, b) => layerOf(a.name, view) - layerOf(b.name, view)), view)
}

function itemsIn (arts: Map<ViewName, Art>, joints: Joints): ItemColours {
  const shown = [...arts].map(([view, art]) => {
    const bones = withItemSeeds(bonesIn(view, art, joints), fittedPoints(view, art, joints), art.tall)
    return { image: art.image, bones: bones.filter(({ name }) => name !== CAPE) }
  })
  return itemColours(holdingArms([joints]).length === 0 ? [] : shown, holdingArms([joints]))
}

function bonedView (view: ViewName, art: Art, { joints, cape, items }: Colours): Boned {
  const fitted = fittedPoints(view, art, joints)
  const held = withItemSeeds(bonesIn(view, art, joints), fitted, art.tall, items)
  const bones = withCape(held, art.image, fitted, view, cape, art.tall)
  return { bones, owned: cutParts(art.image, bones) }
}

function bonedViews (arts: Map<ViewName, Art>, colours: Colours): Map<ViewName, Boned> {
  const boned = [...arts].map(([view, art]) => ({ view, image: art.image, ...bonedView(view, art, colours) }))
  const outline = outlineOf(edgesIn([...arts.values()]))
  const isLine = (rgb: number): boolean => isDark(outline) && lineOf(outline)(rgb)
  const own = headColours(boned, isLine)
  return new Map(boned.map(({ view, bones, ...cut }) => [view, { bones, owned: withHanging(cut, own, isLine) }]))
}

function cutView (view: ViewName, art: Art, { joints, letters, bones, owned, front, fillsHollow }: Cutting): CutView {
  const { image, placed: { centre, ground } } = art
  const fitted = fittedPoints(view, art, joints)
  const { parts } = bodyOf(joints)
  const keys = Array.from({ length: image.width * image.height }, (_, i) => {
    return keyOf(i % image.width - centre, Math.floor(i / image.width) - ground)
  })
  const colours = new Map(keys.map((key, i) => [key, getPixel(image, i % image.width, Math.floor(i / image.width))]))
  const local = (p: Point): Point => [p[0] - centre, p[1] - ground]
  const placed = bones.map(bone => {
    return { ...bone, a: local(bone.a), b: local(bone.b), ...(bone.area ? { area: bone.area.map(local) } : {}) }
  })
  const outline = outlineOf(edgesOf(image))
  const donors = Object.fromEntries(placed.flatMap(({ name, a: [x, y] }): [string, Pixels][] => {
    const behind = name === CAPE ? undefined : front?.pixels[name]
    if (behind === undefined) return []
    return [[name, new Map([...behind].map(([key, rgb]) => {
      const [dx, dy] = pointOf(key)
      return [keyOf(x - dx, y + dy), rgb]
    }))]]
  }))
  const line = isDark(outline) ? outline : undefined
  const filled = fillHidden(owned, colours, placed, view, keys, line, { donors, fillsHollow })
  const sprites = filled.map((part): [string, SkinPart] => {
    const { a, b } = parts.find(({ name }) => name === part.name) as { a: string, b: string }
    const pivots = [local(fitted[a]), local(fitted[b])]
    const { pivotB, ...sprite } = spriteOf(part, pivots, letters, layerOf(part.name, view))
    return [part.name, part.name === UPRIGHT || pivotB === undefined ? sprite : { ...sprite, pivotB }]
  })
  const hidden = filled.filter(part => part.invented.size > 0 || part.own.size === 0).map(part => {
    return { view, part: part.name, invented: part.invented.size, seen: part.own.size }
  })
  const drawnAt = Object.fromEntries(Object.entries(fitted).map(([joint, at]) => [joint, local(at)]))
  const pixels = Object.fromEntries(filled.map(({ name, own, invented }): [string, Pixels] => {
    const { a: [x, y] } = placed.find(bone => bone.name === name) as Bone
    return [name, new Map([...invented, ...own].map(([key, rgb]) => {
      const [px, py] = pointOf(key)
      return [keyOf(px - x, py - y), rgb]
    }))]
  }))
  const guessed = Object.fromEntries(filled.map(({ name, invented }): [string, Set<string>] => {
    const { a } = parts.find(part => part.name === name) as { a: string }
    const [x, y] = local(fitted[a])
    return [name, new Set([...invented.keys()].map(pointOf).map(at => keyOf(at[0] - x, at[1] - y)))]
  }))
  const carrying = SIDES.filter(arm => {
    const forearm = filled.find(({ name }) => name === `forearm${arm}`) as Filled
    return carries([...forearm.own.keys()].map(pointOf), drawnAt, arm)
  })
  return { parts: Object.fromEntries(sprites), hidden, joints: drawnAt, guessed, carrying, pixels }
}

type Placeable = Pick<CutView, 'parts' | 'joints'>

function withNeck ({ parts, joints }: Placeable): Record<string, SkinPart> {
  const { torso, [UPRIGHT]: head } = parts
  const { rows, pivotA } = torso
  if (rows === undefined || pivotA === undefined || head.rows === undefined || head.pivotA === undefined) return parts
  if (rows.length + NECK_ROWS > MAX_SPRITE_SIZE) return parts
  const [dx, dy] = [0, 1].map(k => {
    return joints.pelvis[k] - (pivotA as Point)[k] - joints.head[k] + (head.pivotA as Point)[k]
  })
  const isUnderHead = (x: number, y: number): boolean => {
    return (head.rows?.[y + dy]?.[x + dx] ?? TRANSPARENT_CHAR) !== TRANSPARENT_CHAR
  }
  const collar = [...rows[Math.min(1, rows.length - 1)]]
  const top = [...rows[0]].map((key, x) => key === TRANSPARENT_CHAR && isUnderHead(x, 0) ? collar[x] : key)
  const neck = [top]
  for (let y = -1; y >= -NECK_ROWS; y--) {
    const [under] = neck
    neck.unshift(collar.map((key, x) => {
      return under[x] !== TRANSPARENT_CHAR && isUnderHead(x, y) ? key : TRANSPARENT_CHAR
    }))
  }
  const lowered = ([x, y]: Point): Point => [x, y + NECK_ROWS]
  const pivotB = torso.pivotB === undefined ? {} : { pivotB: lowered(torso.pivotB) }
  const taller = [...neck.map(row => row.join('')), ...rows.slice(1)]
  const longer = { ...torso, rows: taller, pivotA: lowered(pivotA), ...pivotB }
  return { ...parts, torso: longer }
}

function grounded (joints: Joints, { parts, joints: drawnAt }: Placeable, view: ViewName): Record<string, Point> {
  const lowered = ['L', 'R'].flatMap((side): [string, Point][] => {
    const { rows, pivotA } = parts[`foot${side}`]
    if (rows === undefined || pivotA === undefined) return []
    const [ankle, toe] = [`ankle${side}`, `toe${side}`]
    const last = rows.reduce((found, row, y) => [...row].some(key => key !== TRANSPARENT_CHAR) ? y : found, 0)
    const sole = drawnAt[ankle][1] + last - pivotA[1] + 1
    const down = Math.max(...[ankle, toe].map(joint => groundUnder(joints, joint, view))) - sole
    return [ankle, toe].map(joint => [joint, [drawnAt[joint][0], drawnAt[joint][1] + down]])
  })
  return { ...drawnAt, ...Object.fromEntries(lowered) }
}

function otherSide<T> (named: Record<string, T>): Record<string, T> {
  const swapped = (name: string): string => name.replace(/[LR]$/, side => side === 'L' ? 'R' : 'L')
  return Object.fromEntries(Object.entries(named).map(([name, value]) => [swapped(name), value]))
}

function seenFrom (cut: CutView, from: ViewName, view: ViewName): CutView {
  if (facingOf(from) * facingOf(view) !== -1) return cut
  const limbs = Object.fromEntries(Object.entries(cut.parts).filter(([name]) => !isItem(name)))
  const [parts, joints] = [otherSide(limbs), otherSide(cut.joints)]
  for (const joint of ITEM_JOINTS) delete joints[joint]
  for (const arm of holdingArms([cut.joints])) {
    const [name, hand] = [`item${arm}`, `hand${arm}`]
    parts[name] = mirroredAsDrawn(cut.parts[name])
    for (const joint of ITEM_JOINTS.filter(joint => joint.endsWith(arm) && cut.joints[joint] !== undefined)) {
      const [dx, dy] = [0, 1].map(k => cut.joints[joint][k] - cut.joints[hand][k])
      joints[joint] = [joints[hand][0] - dx, joints[hand][1] + dy]
    }
  }
  return { ...cut, parts, joints }
}

function nearestView (view: ViewName, drawn: ViewName[]): ViewName {
  const at = VIEWS.indexOf(view)
  const away = (other: ViewName): [number, number] => {
    return [Math.abs(VIEWS.indexOf(other) - at), Math.abs(VIEWS.indexOf(other) - SIDE)]
  }
  return drawn.reduce((best, other) => {
    const [a, b] = [away(other), away(best)]
    return a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]) ? other : best
  })
}

function layered (parts: Record<string, SkinPart>, view: ViewName): Record<string, SkinPart> {
  return Object.fromEntries(Object.entries(parts).map(([name, part]) => {
    return [name, part.hidden === true ? part : { ...part, layer: layerOf(name, view) }]
  }))
}

export function restImage (look: Skinned, view: ViewName, box: Camera): Image {
  const yaw = yawOf(view)
  const rest = Object.entries(look.skin.mannequin.joints)
  const joints = Object.fromEntries(rest.map(([name, at]) => [name, turnToWorld(at, yaw)]))
  return paintSprite(look, freshPainting(), box, { joints, curves: {}, anchor: [0, 0, 0], yaw }).image
}

function guideFrom (image: Image, joints: Record<string, Point>, box: Camera): Guide {
  const found = boxOf([image]) as Box
  const [left, top] = [found.left - GUIDE_MARGIN, found.top - GUIDE_MARGIN]
  const area = { left, top, right: found.right + GUIDE_MARGIN, bottom: found.bottom + GUIDE_MARGIN }
  const middle = Math.floor(box.width / 2)
  const shape = Array.from({ length: image.width * image.height }, (_, i): Point => {
    return [i % image.width, Math.floor(i / image.width)]
  }).filter(([x, y]) => getPixel(image, x, y) !== TRANSPARENT)
  return {
    image: crop(image, area),
    points: Object.fromEntries(Object.entries(joints).map(([joint, [x, y]]): [string, Point] => {
      const at = onDrawn(shape, [middle + x, box.baseline + y])
      return [joint, [at[0] - left, at[1] - top]]
    }))
  }
}

export function changedShare (art: Art, drawn: Image, box: Camera): number {
  const { unreduced, placed: { centre, ground } } = art
  const [left, top] = [Math.floor(box.width / 2) - centre, box.baseline - ground]
  let [changed, opaque] = [0, 0]
  for (let y = Math.min(0, top); y < Math.max(box.height, top + unreduced.height); y++) {
    for (let x = Math.min(0, left); x < Math.max(box.width, left + unreduced.width); x++) {
      const source = getPixel(unreduced, x - left, y - top)
      if (source !== TRANSPARENT) opaque++
      if (source !== getPixel(drawn, x, y)) changed++
    }
  }
  return changed / opaque
}

function refuseUnloadable (input: unknown, mannequin: Mannequin): Skin {
  const { value, errors } = validateSkin(input)
  const all = value === undefined ? errors : checkSkin(value, mannequin)
  if (value === undefined || all.length > 0) throw new Error(formatErrors('the cut skin', all))
  return value
}

function refuseMisplaced (arts: Map<ViewName, Art>, remedy: string): void {
  const problems = [...arts].flatMap(([view, { image, placed, tall }]) => {
    const reach = Math.max(1, Math.round(tall / MAX_SPRITE_SIZE))
    const swapped = swappedSides(view, placed.points).map(joint => {
      return `view ${view}: ${joint}L and ${joint}R are swapped or on one column: L is the character's own left`
    })
    const off = Object.entries(placed.points).filter(([, at]) => !isOnFigure(image, at, reach)).map(([joint]) => {
      return `view ${view}: point '${joint}' is off the figure: ${remedy}`
    })
    return [...swapped, ...off]
  })
  if (problems.length > 0) throw new Error(problems.join('\n'))
}

function isOnFigure (image: Image, [cx, cy]: Point, reach: number): boolean {
  const near = Array.from({ length: 2 * reach + 1 }, (_, i) => i - reach)
  return near.some(dy => near.some(dx => getPixel(image, cx + dx, cy + dy) !== TRANSPARENT))
}

function artsOf (marks: Marks, { views }: Normalised, remedy = 'move it onto the art'): Map<ViewName, Art> {
  const arts = new Map(VIEWS.flatMap((view): [ViewName, Art][] => {
    const marked = marks.views[view]
    const found = views.find(({ name }) => name === view)
    return marked === undefined || found === undefined ? [] : [[view, artOf(marked, found)]]
  }))
  refuseMisplaced(arts, remedy)
  return arts
}

function refuseEnlarging (arts: Map<ViewName, Art>, names: string[], height: number): void {
  const small = [...arts].filter(([view, { tall }]) => names.includes(view) && tall < (1 - MOST_HEIGHT_GAP) * height)
  if (small.length === 0) return
  const said = small.map(([view, { tall }]) => {
    return `view ${view} is only ${tall} px tall and ${height} px are asked for: give larger art or a lower "height"`
  })
  throw new Error(said.join('\n'))
}

type Sizing = { height: number, chosen: NormalisedView[] }

function sizingOf ({ views }: Normalised, arts: Map<ViewName, Art>, asked: number | undefined): Sizing {
  const tall = ({ name }: NormalisedView): number => (arts.get(name as ViewName) as Art).tall
  const unread = views.filter(({ kind }) => kind === 'no grid')
  const gridded = views.filter(({ kind }) => kind !== 'no grid').map(tall)
  const natural = Math.max(0, ...gridded)
  const lower = asked !== undefined && asked < (1 - MOST_HEIGHT_GAP) * natural
  const whole = gridded.length === 0 || natural > MAX_SPRITE_SIZE || lower
  if (asked !== undefined) refuseEnlarging(arts, views.map(({ name }) => name), asked)
  const chosen = whole ? views : unread
  const wanted = whole ? asked ?? DEFAULT_HEIGHT : medianOf(gridded)
  if (!whole) refuseEnlarging(arts, chosen.map(({ name }) => name), wanted)
  return { chosen, height: Math.min(wanted, ...chosen.map(tall)) }
}

function sized (marks: Marks, normalised: Normalised): { normalised: Normalised, conversion?: Conversion } {
  const arts = artsOf(marks, normalised)
  const { height, chosen } = sizingOf(normalised, arts, marks.height)
  if (chosen.length === 0) return { normalised }
  const subjects = chosen.map(view => {
    const { placed: { ground }, tall } = arts.get(view.name as ViewName) as Art
    const { points } = marks.views[view.name as ViewName] as MarkedView
    return { view, points, figure: { image: view.image, ground, tall } }
  })
  const { views: made, conversion } = conversionOf(subjects, height)
  const views = normalised.views.map(view => made.find(({ name }) => name === view.name) ?? view)
  const counts = views.map(({ image }) => ({ counts: coloursIn(image), same: 0 }))
  const colours = paletteOf(counts, MAX_DRAWN_COLOURS, HUE_WEIGHT)
  const shared = views.map(view => ({ ...view, image: recoloured(view.image, colours.nearest) }))
  return {
    normalised: { views: shared, palette: colours.colours, coloursFound: colours.found, height },
    conversion
  }
}

export const guideName = (view: string): string => `guide-${view}.png`

function heightsCompared (views: NormalisedView[], arts: Map<ViewName, Art>): NormalisedView[] {
  const tall = (name: string): number => (arts.get(name as ViewName) as Art).tall
  return views.map(view => {
    const others = views.filter(({ name }) => name !== view.name).map(({ name }) => tall(name))
    const shared = medianOf(others)
    const own = tall(view.name)
    const off = others.length > 0 && Math.abs(own - shared) > MOST_HEIGHT_GAP * shared
    const problems = view.problems.filter(problem => !problem.includes(OTHER_HEIGHT))
    return { ...view, problems: off ? [...problems, `is ${own} px tall ${OTHER_HEIGHT} ${shared} px`] : problems }
  })
}

type Guides = Partial<Record<ViewName, Guide>>

function redrawOf (marks: Marks, arts: Map<ViewName, Art>, guides: Guides, given: Record<string, number>): Marks {
  const own = Object.keys(given).length > 0 ? { widths: given } : {}
  const drawn = [...arts].map(([view, { placed: { points } }]) => [view, { image: `${view}.png`, points, ...own }])
  const guided = Object.entries(guides).map(([view, { points }]) => {
    const marked = Object.fromEntries(Object.entries(points).filter(([joint]) => KNOWN.includes(joint)))
    return [view, { image: guideName(view), points: marked, ...own }]
  })
  const { name, carrying } = marks
  const held = carrying === undefined ? {} : { carrying }
  return { name, ...held, views: Object.fromEntries([...drawn, ...guided]) }
}

type Sized = ReturnType<typeof sized>

function assembled (marks: Marks, { normalised, conversion }: Sized, turnable: ViewName[]): Imported {
  const drawn = VIEWS.filter(view => marks.views[view] !== undefined)
  const arts = artsOf(marks, normalised, conversion && TOO_THIN)
  const views: Views = Object.fromEntries([...arts].map(([view, { placed }]) => [view, placed]))
  const joints = fitJoints(views)
  const [first] = arts.values()
  const given = [...arts].flatMap(([view, { widths }]) => {
    return Object.keys(marks.views[view]?.widths ?? {}).map((part): [string, number] => [part, widths[part]])
  })
  const widths = { ...first.widths, ...Object.fromEntries(given) }
  const radii = Object.fromEntries(Object.entries(widths).map(([part, width]) => [part, width / 2]))
  const letters = new Map(normalised.palette.map((rgb, i) => [rgb, KEYS[i]]))
  const isCaped = joints.capeTopL !== undefined
  const cape = capeLook(arts, joints)
  const items = itemsIn(arts, joints)
  const holding = holdingArms([joints])
  const boned = bonedViews(arts, { joints, cape, items })
  const cutWith = (fillsHollow: boolean): Map<ViewName, CutView> => {
    const done = new Map<ViewName, CutView>()
    for (const [view, art] of arts) {
      const front = isCaped && view === 'back' ? done.get('front') : undefined
      done.set(view, cutView(view, art, { joints, letters, front, fillsHollow, ...boned.get(view) as Boned }))
    }
    return done
  }
  const [cuts, seenCuts] = [cutWith(true), cutWith(false)]
  refuseLost(cuts, CAPE, 'no cape was found between its corners: mark the hem corners on the cape\'s own colours, ' +
    'not on its outline or on the body, or give a back view')
  for (const arm of holding) {
    refuseLost(cuts, `item${arm}`, `nothing was found from hand${arm} to itemTip${arm}: mark the item\'s far end`)
  }
  const flat = [...cuts].filter(([view]) => view === 'front' || view === 'back').map(([, cut]) => cut)
  const carrying = SIDES.filter(arm => {
    if (holding.includes(arm)) return true
    return marks.carrying?.includes(`hand${arm}`) ?? flat.some(cut => cut.carrying.includes(arm))
  })
  const free = SIDES.filter(arm => !carrying.includes(arm))
  const seen = [...cuts].map(([view, { parts }]) => ({ yaw: yawOf(view), parts }))
  const files = fittedPackage(marks.name, withEdges(joints, seen, camera), radii, swingStyle(free, holding))
  const missing = VIEWS.filter(view => !arts.has(view))
  const lines = linesOf([...arts.values()], letters)
  const turned: Imported['turned'] = Object.fromEntries(missing.flatMap(view => {
    const from = turnable.includes(view) ? turnedFrom(view, drawn) : undefined
    return from === undefined ? [] : [[view, from]]
  }))
  const copied: Imported['copied'] = Object.fromEntries(missing.filter(view => turned[view] === undefined).map(view => {
    return [view, nearestView(view, drawn)]
  }))
  const mannequin = files['mannequin.json'] as Mannequin
  const bones: Bones = Object.fromEntries(mannequin.parts.map(({ name, a, b }) => [name, [a, b]]))
  const tones = new Map([...letters].map(([rgb, key]) => [key, okLab(rgb)]))
  const apart = (one: string, other: string): number => {
    const [a, b] = [one, other].map(key => tones.get(key) as number[])
    return Math.hypot(...a.map((v, i) => v - b[i]))
  }
  const skinViews = Object.fromEntries(VIEWS.map(view => {
    const sources = turned[view]
    if (sources !== undefined) {
      const [flat, side] = [sources.flat, sources.side].map(name => seenCuts.get(name) as CutView)
      const made = turnedView(flat, side, { view, bones, look: { lines, apart } })
      const placed = { parts: layered(made.parts, view), joints: grounded(joints, made, view) }
      return [view, { ...placed, parts: withNeck({ ...placed, parts: heldTogether(placed, bones, lines) }) }]
    }
    const from = copied[view] ?? view
    const cut = seenFrom(cuts.get(from) as CutView, from, view)
    const drawnAt = copied[view] === undefined ? cut.joints : grounded(joints, cut, view)
    return [view, { parts: withNeck({ parts: layered(cut.parts, view), joints: drawnAt }), joints: drawnAt }]
  }))
  const palette = Object.fromEntries([...letters].map(([rgb, key]) => [key, `#${rgb.toString(16).padStart(6, '0')}`]))
  const outlined = lines.length > 0 ? { lines } : {}
  const rgbOf = new Map([...letters].map(([rgb, key]) => [key, rgb]))
  const banded = Object.keys(copied).map((name): [ViewName, Guide] => {
    const view = name as ViewName
    const from = copied[view] as ViewName
    const at = withMiddles(Object.fromEntries(Object.keys(joints).map(joint => {
      return [joint, restPixel(joints, joint, view)]
    })), Math.floor)
    const { parts, joints: drawnAt } = cuts.get(from) as CutView
    const source = { view: from, parts, joints: drawnAt, colours: rgbOf }
    return [view, guideOf(view, { joints: at, widths, source, outline: rgbOf.get(lines[0]) })]
  })
  const file = { name: marks.name, asDrawn: true, arms: ARMS, ...outlined, palette, views: skinViews }
  const skin = refuseUnloadable(file, mannequin)
  const look: Skinned = { mannequin, style: files['style.json'] as Skinned['style'], skin: { skin, mannequin } }
  const box = canvasOf({ look })
  const shown = Object.keys(turned).map((name): [ViewName, Guide] => {
    const view = name as ViewName
    return [view, guideFrom(restImage(look, view, box), skinViews[view].joints, box)]
  })
  const guides: Guides = Object.fromEntries([...banded, ...shown])
  return {
    files: { ...files, 'skin.json': file },
    views: Object.fromEntries([...arts].map(([view, { image }]) => [view, image])),
    normalised: { ...normalised, views: heightsCompared(normalised.views, arts) },
    hidden: [...cuts.values()].flatMap(cut => cut.hidden),
    carrying,
    holding,
    copied,
    turned,
    guides,
    redraw: redrawOf(marks, arts, guides, Object.fromEntries(given)),
    conversion,
    look,
    roundTrip: [...arts].map(([view, art]) => ({ view, changed: changedShare(art, restImage(look, view, box), box) })),
    misfit: worstHeight(joints, views)
  }
}

function isRepaintable ({ redraw, views, guides }: Imported): boolean {
  const images = VIEWS.map(name => ({ name, image: views[name] ?? (guides[name] as Guide).image }))
  try {
    importCharacter(redraw, images)
    return true
  } catch {
    return false
  }
}

function withTurned (marks: Marks, art: Sized, turnable: ViewName[]): Imported | undefined {
  try {
    const imported = assembled(marks, art, turnable)
    return isRepaintable(imported) ? imported : undefined
  } catch {
    return undefined
  }
}

export function importCharacter (marks: Marks, images: Source[]): Imported {
  const sources = images.map(source => {
    const points = marks.views[source.name as ViewName]?.points ?? {}
    const feet = SIDES.flatMap((side): [Point, Point][] => {
      const [ankle, toe] = [points[`ankle${side}`], points[`toe${side}`]]
      return ankle === undefined || toe === undefined ? [] : [[ankle, toe]]
    })
    return { ...source, floor: { clear: marks.clearShadow === true, feet } }
  })
  const art = sized(marks, normalise(sources, { colours: MAX_DRAWN_COLOURS }))
  const drawn = VIEWS.filter(view => marks.views[view] !== undefined)
  const both = VIEWS.filter(view => !drawn.includes(view) && turnedFrom(view, drawn) !== undefined)
  const choices = both.length > 1 ? [both, ...both.map(view => [view])] : [both]
  for (const turnable of choices.filter(views => views.length > 0)) {
    const imported = withTurned(marks, art, turnable)
    if (imported !== undefined) return imported
  }
  return assembled(marks, art, [])
}
