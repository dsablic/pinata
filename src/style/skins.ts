import { createImage, getPixel, parseHex, setPixel, TRANSPARENT } from '../image.ts'
import type { Image } from '../image.ts'
import type { Mannequin, Part } from '../formats/mannequin.ts'
import type { Arm, Skin, SkinPart, ViewName } from '../formats/skin.ts'
import { TRANSPARENT_CHAR } from '../formats/skin.ts'
import { length as lengthOf, sub } from '../math/vec.ts'
import type { Vec3 } from '../math/vec.ts'
import { project } from '../raster/camera.ts'
import type { Camera } from '../raster/camera.ts'
import type { Pose } from '../motion/pose.ts'
import { cleanRotation, toGrid } from './rotsprite.ts'
import {
  chooseView, viewAt, counterpart, facingAngle, fitted, fittedAsDrawn, gripFilled, mirrored, mirroredAsDrawn, spanOf
} from './views.ts'
import { VIEW_BY_SECTOR } from './views.ts'
import type { ViewChoice } from './views.ts'
import { edgeShown } from '../motion/held.ts'
import type { Held } from '../motion/held.ts'
import type { Rotated } from './rotsprite.ts'
import { drawOrder } from './order.ts'
import { turnBetween, turnToWorld } from '../world/yaw.ts'
import { endOf, paintStrip } from './strip.ts'
import { endOnAngle, isEndOnView, soleDrop } from './feet.ts'

export type SkinnedOptions = {
  mannequin: Mannequin
  pose: Pose
  skin: Skin
  camera: Camera
  rotation?: 'nearest' | 'clean'
  angles?: Map<string, number>
  lengths?: Map<string, number>
  anchors?: Map<string, [number, number]>
  curves?: Record<string, Vec3[]>
  footprints?: boolean
  feet?: readonly string[]
  painter?: 'strip'
  order?: string[]
  yaw?: number
  view?: { sector?: number, chest?: TurnedChest, held?: Record<string, HeldLook> }
  held?: readonly Held[]
}

export type Steadied = Required<Pick<SkinnedOptions, 'angles' | 'lengths' | 'anchors'>>
type TurnedChest = Steadied & { sector: number }

export type HeldLook = Pick<ViewChoice, 'view' | 'mirror'>

type Screen = { x: number, y: number, depth: number }
type Placement = {
  name: string
  layer?: number
  joints: [string, string]
  far?: boolean
  unmirrored?: { rows: string[], pivot: [number, number] }
  rows: string[]
  pivot: [number, number]
  anchor: [number, number]
  angle: number
  depth: number
  curve?: { points: Array<[number, number]>, span: number }
  hang?: { shifts: Array<[number, number]>, span: number }
  points?: Array<[number, number]>
  lay?: { length: number, heading: [number, number], joint: [number, number], rigid?: boolean }
  drawn: number
  shown?: number
  missed?: number
}

export const ANGLE_STEP = Math.PI / 8
export const CLEAN_STEP = Math.PI / 16
const HYSTERESIS = 0.25
const LEAST_TURNING_BONE_PX = 1.5
const CROSSING = 0.05
const CROSSING_BACK = 0.02
const BACK_SHARE = 0.25
const BACK_SLACK = 0.04
const LEAST_CROSSING_PX = 0.5
const LEAVING_PX = 1
const MOST_OFF_GROUND_PX = 0.5
const MOST_ANKLE_SHIFT_PX = 2
const RESTING_PX = 1e-6
export const NEAR_ARM_LAYER = 10
export const ARM_LAYERS = 40
const SNAP = 1e-9
const BODY_VIEW_SLACK = 0.4
const HELD_VIEW_SLACK = 0.5
const SECTOR_ANGLE = Math.PI / 4
const REST_YAW = Math.PI / 2
const CHEST_TURNS = 34 * Math.PI / 180
const CHEST_RETURNS = 25 * Math.PI / 180
const MOST_ARMPIT_PX = 12
const RAISED_ARM = Math.PI / 4
const MOST_SHOULDER_DROP_PX = 1
const LEAST_SHARED_COLOURS = 0.8
const NEIGHBOURS: Array<[number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1]]

export function snapAngle (radians: number, previous?: number): number {
  return steadyStep(radians, ANGLE_STEP, previous)
}

export function snapAbout (radians: number, rest: number, previous?: number): number {
  const kept = previous === undefined ? undefined : turnBetween(rest, previous)
  return rest + steadyStep(turnBetween(rest, radians), ANGLE_STEP, kept)
}

function restYaw (o: SkinnedOptions, choice: ViewChoice | undefined): number {
  if (choice === undefined || o.yaw === undefined) return REST_YAW
  return o.yaw - (facingAngle(o.camera, o.yaw) - choice.sector * SECTOR_ANGLE)
}

function heldLook (o: SkinnedOptions, name: string, choice: ViewChoice): HeldLook | undefined {
  const held = o.held?.find(({ parts }) => parts.includes(name))
  if (held === undefined || !held.hasEdge) return undefined
  const own = { view: choice.view, mirror: choice.mirror }
  const views = o.skin.views as NonNullable<Skin['views']>
  const toCamera = o.camera.forward.map(v => -v) as Vec3
  const shownAt = (sector: number): number => {
    const yaw = restYaw(o, { ...choice, sector })
    const joints = [held.hand, ...held.carried].map(joint => [joint, turnToWorld(o.mannequin.joints[joint], yaw)])
    return edgeShown(Object.fromEntries(joints), held, toCamera)
  }
  const isPaired = choice.mirror && views[choice.view].parts[counterpart(name)] !== undefined
  const drawnAs = ({ view, mirror }: HeldLook): number => (mirror ? -1 : 1) * shownAt(VIEW_BY_SECTOR.indexOf(view))
  const now = edgeShown({ ...o.mannequin.joints, ...o.pose }, held, toCamera)
  const errorOf = (look: HeldLook): number => Math.abs(drawnAs(look) - now)
  const nearest = VIEW_BY_SECTOR
    .filter(view => held.parts.every(part => {
      const sprite = views[view].parts[part]
      return sprite?.rows !== undefined && sprite.hidden !== true
    }))
    .sort((a, b) => stepsBetween(a, choice.view) - stepsBetween(b, choice.view))
  const looks = nearest.flatMap(view => [choice.mirror, !choice.mirror].map((mirror): HeldLook => ({ view, mirror })))
  if (looks.length === 0) return undefined
  const best = looks.reduce((least, look) => errorOf(look) < errorOf(least) - SNAP ? look : least)
  const ownError = isPaired ? Math.abs(shownAt(choice.sector) - now) : errorOf(own)
  const previous = o.view?.held?.[held.tip]
  const kept = previous !== undefined && errorOf(previous) <= errorOf(best) + HELD_VIEW_SLACK ? previous : best
  const look = ownError <= errorOf(best) + BODY_VIEW_SLACK ? own : kept
  if (o.view !== undefined) o.view.held = { ...o.view.held, [held.tip]: look }
  return look.view === own.view && look.mirror === own.mirror ? undefined : look
}

function stepsBetween (a: ViewName, b: ViewName): number {
  return Math.abs(VIEW_BY_SECTOR.indexOf(a) - VIEW_BY_SECTOR.indexOf(b))
}

function restAngle (o: SkinnedOptions, part: Part, choice: ViewChoice | undefined): number {
  const yaw = restYaw(o, choice)
  const at = (joint: string): Screen => project(o.camera, turnToWorld(o.mannequin.joints[joint], yaw))
  const [a, b] = [at(part.a), at(part.b)]
  return Math.atan2(b.y - a.y, b.x - a.x)
}

function exactTrig (angle: number): { cos: number, sin: number } {
  const clean = (v: number): number => Math.abs(v) < SNAP ? 0 : Math.abs(Math.abs(v) - 1) < SNAP ? Math.sign(v) : v
  return { cos: clean(Math.cos(angle)), sin: clean(Math.sin(angle)) }
}

function jointOf (m: Mannequin, pose: Pose, name: string): Vec3 {
  return pose[name] ?? m.joints[name]
}

type Shown = { sprite: SkinPart | undefined, unmirrored?: SkinPart, span: number }

function spriteFor (
  o: SkinnedOptions,
  name: string,
  single: boolean,
  choice: ViewChoice | undefined,
  length?: number
): Shown {
  if (choice === undefined || o.skin.views === undefined) {
    return { sprite: o.skin.parts[name], span: spanOf(o.skin.parts[name]) }
  }
  const parts = o.skin.views[choice.view].parts
  const drawn = parts[choice.mirror ? counterpart(name) : name] ?? parts[name]
  if (drawn === undefined) return { sprite: undefined, span: 0 }
  const look = drawn.hidden === true ? undefined : heldLook(o, name, choice)
  if (look === undefined) return dressed(drawn, single, choice.mirror, length)
  const { layer: _, ...turned } = o.skin.views[look.view].parts[name]
  const layered = drawn.layer === undefined ? turned : { ...turned, layer: drawn.layer }
  return dressed(layered, single, look.mirror, length)
}

function dressed (drawn: SkinPart, single: boolean, mirror: boolean, length?: number): Shown {
  const sized = single || length === undefined ? drawn : fitted(drawn, length)
  const span = spanOf(drawn)
  if (!mirror) return { sprite: sized, span }
  return { sprite: mirrored(sized, !single), ...(single ? {} : { unmirrored: sized }), span }
}

function chosenView (o: SkinnedOptions): ViewChoice | undefined {
  if (o.skin.views === undefined) return undefined
  if (o.yaw === undefined) throw new Error(`skin '${o.skin.name}' has eight directions: pass the character's yaw`)
  const choice = chooseView(facingAngle(o.camera, o.yaw), o.view?.sector)
  const kept = o.skin.asDrawn === true ? [o.angles, o.anchors, o.lengths] : [o.angles]
  if (o.view !== undefined) {
    if (o.view.sector !== undefined && o.view.sector !== choice.sector) {
      for (const map of kept) map?.clear()
      delete o.view.held
    }
    o.view.sector = choice.sector
  }
  return choice
}

function shadeFar (found: Placement[]): void {
  const byName = new Map(found.map(p => [p.name, p]))
  for (const p of found) {
    const other = byName.get(counterpart(p.name))
    if (other !== undefined && other !== p && p.depth - other.depth > FAR_DEPTH) p.far = true
  }
}

function snapped (o: SkinnedOptions, at: Vec3, key: string): Snapped {
  const screen = project(o.camera, at)
  return { ...screen, pixel: steadyAnchor(screen, o.anchors, key) }
}

function turned (
  o: SkinnedOptions, name: string, a: Snapped, b: Screen, length: number, rest: number, endOn: number | undefined
): Array<[number, number]> {
  const angle = endOn ?? snapAbout(Math.atan2(b.y - a.y, b.x - a.x), rest, o.angles?.get(name))
  o.angles?.set(name, angle)
  const { cos, sin } = exactTrig(angle)
  return [a.pixel, [a.pixel[0] + cos * Math.max(1, length), a.pixel[1] + sin * Math.max(1, length)]]
}

type Footing = { endOn: number | undefined, drop: number }

function footingOf (
  o: SkinnedOptions, part: Part, length: number | undefined, shown: Shown, choice: ViewChoice | undefined
): Footing {
  const { sprite, unmirrored } = shown
  const none = { endOn: undefined, drop: 0 }
  if (length === undefined || sprite === undefined || !o.feet?.includes(part.name)) return none
  const endOn = choice !== undefined && isEndOnView(choice.view) ? endOnAngle(sprite) : undefined
  return { endOn, drop: sprite.upright === true ? 0 : soleDrop(unmirrored ?? sprite) }
}

function lowered (points: Array<[number, number]> | undefined, drop: number): Array<[number, number]> | undefined {
  return points?.map(([x, y]) => [x, y + drop])
}

type Snapped = Screen & { pixel: [number, number] }

function layOf (
  length: number, a: Snapped, b: Snapped, curve: Vec3[] | undefined, points: Array<[number, number]>
): NonNullable<Placement['lay']> {
  const joint = curve === undefined ? b.pixel : points[points.length - 1]
  return { length, heading: [b.x - a.x, b.y - a.y], joint }
}

type Standing = { art: [number, number], moved: [number, number], pixel: [number, number], depth: number }

function endedAt (
  { pivotA, pivotB }: SkinPart, from: [number, number], angle: number, joint: [number, number]
): { shown: number, missed: number } {
  const [x, y] = [0, 1].map(k => (pivotB as [number, number])[k] - (pivotA as [number, number])[k])
  const { cos, sin } = exactTrig(angle)
  const end = [from[0] + x * cos - y * sin, from[1] + x * sin + y * cos]
  return { shown: Math.hypot(x, y), missed: Math.hypot(end[0] - joint[0], end[1] - joint[1]) }
}

function soleUnder (p: Placement): number {
  if (p.angle === 0) return soleDrop({ rows: p.rows, pivotA: p.pivot })
  const { grid, pivot } = rotated(p)
  return grid.findLastIndex(row => row.some(key => key !== TRANSPARENT_CHAR)) - pivot[1]
}

function levelYaw (from: Vec3, to: Vec3): number {
  return Math.atan2(from[2] - to[2], to[0] - from[0])
}

function upperBody (o: SkinnedOptions): Set<string> {
  const arms = o.skin.arms ?? []
  const joints = new Set(arms.flatMap(({ root, carries }) => [root, ...carries]))
  const bodies = new Set(arms.map(({ body }) => body))
  const own = o.mannequin.parts.filter(({ a, b }) => joints.has(a) || joints.has(b) || bodies.has(b))
  return new Set(own.map(({ name }) => name))
}

function chestTurn (o: SkinnedOptions): number {
  const root = o.skin.arms?.find(({ root }) => o.mannequin.joints[counterpart(root)] !== undefined)?.root
  if (root === undefined || counterpart(root) === root || o.yaw === undefined) return 0
  const [still, now] = [o.mannequin.joints, { ...o.mannequin.joints, ...o.pose }].map(joints => {
    return levelYaw(joints[counterpart(root)], joints[root])
  })
  const twist = turnBetween(o.yaw + still, now)
  if (Math.abs(twist) <= (o.view?.chest === undefined ? CHEST_TURNS : CHEST_RETURNS)) return 0
  return Math.sign(turnBetween(facingAngle(o.camera, o.yaw), facingAngle(o.camera, o.yaw + twist)))
}

function coloursOf (rows: string[], lines: Set<string>): Map<string, number> {
  const keys = [...rows.join('')].filter(key => key !== TRANSPARENT_CHAR && !lines.has(key))
  const shares = new Map<string, number>()
  for (const key of keys) shares.set(key, (shares.get(key) ?? 0) + 1 / keys.length)
  return shares
}

function isSameGarment (o: SkinnedOptions, own: ViewChoice, turned: ViewChoice): boolean {
  const views = o.skin.views as NonNullable<Skin['views']>
  const lines = new Set(o.skin.lines ?? [])
  const bodies = new Set(o.skin.arms?.map(({ body }) => body))
  return o.mannequin.parts.filter(({ b }) => bodies.has(b)).every(({ name }) => {
    const [here, there] = [own, turned].map(({ view }) => coloursOf(views[view].parts[name]?.rows ?? [], lines))
    const shared = [...here].reduce((sum, [key, share]) => sum + Math.min(share, there.get(key) ?? 0), 0)
    return shared >= LEAST_SHARED_COLOURS
  })
}

function turnedChest (o: SkinnedOptions, choice: ViewChoice): TurnedChest | undefined {
  const turned = viewAt(choice.sector + chestTurn(o))
  const { sector } = turned
  const kept = o.view?.chest?.sector === sector ? o.view.chest : undefined
  const isTurned = sector !== choice.sector && isSameGarment(o, choice, turned)
  const chest = !isTurned ? undefined : kept ?? { sector, angles: new Map(), lengths: new Map(), anchors: new Map() }
  if (o.view !== undefined) o.view.chest = chest
  return chest
}

function drawnPlacements (o: SkinnedOptions): Placement[] {
  const choice = chosenView(o) as ViewChoice
  const chest = turnedChest(o, choice)
  const upper = upperBody(o)
  const found = chest === undefined
    ? drawnIn(o, choice, () => true)
    : [
        ...drawnIn(o, choice, name => !upper.has(name)),
        ...drawnIn({ ...o, ...chest }, viewAt(chest.sector), name => upper.has(name), choice)
      ]
  const ordered = drawOrder(found.map(p => ({ ...p, layer: p.layer ?? 0 })), o.order)
  o.order?.splice(0, o.order.length, ...ordered.map(p => p.name))
  return ordered
}

function drawnIn (
  o: SkinnedOptions, choice: ViewChoice, isWanted: (name: string) => boolean, body?: ViewChoice
): Placement[] {
  const { parts, joints } = (o.skin.views as NonNullable<Skin['views']>)[choice.view]
  const yaw = restYaw(o, choice)
  const origin = project(o.camera, [0, 0, 0])
  const artOf = (joint: string): [number, number] => {
    if (!choice.mirror) return joints?.[joint] ?? [0, 0]
    const other = joints?.[counterpart(joint)]
    const hand = o.held?.find(({ carried }) => carried.includes(joint))?.hand
    if (other !== undefined || hand === undefined) return [-(other?.[0] ?? 0), other?.[1] ?? 0]
    const [[x, y], [handX, handY]] = [joint, hand].map(name => joints?.[name] ?? [0, 0])
    const [atX, atY] = artOf(hand)
    return [atX - (x - handX), atY + y - handY]
  }
  const movedOf = (joint: string): Screen => {
    const now = project(o.camera, jointOf(o.mannequin, o.pose, joint))
    const still = project(o.camera, turnToWorld(o.mannequin.joints[joint], yaw))
    return { x: now.x - still.x, y: now.y - still.y, depth: now.depth - still.depth }
  }
  const heldBack = (joint: string): [number, number] => {
    const arm = o.skin.arms?.find(({ root, carries }) => root === joint || carries.includes(joint))
    if (arm === undefined) return [0, 0]
    const middle = artOf(arm.body)[0]
    const [own, other] = [arm.root, counterpart(arm.root)].map(root => artOf(root)[0] - middle)
    const breadth = Math.max(Math.abs(own), Math.abs(other))
    const [root, body] = [movedOf(arm.root), movedOf(arm.body)]
    const at = own + root.x - body.x
    const drop = body !== undefined ? Math.min(0, MOST_SHOULDER_DROP_PX - (root.y - body.y)) : 0
    return [Math.max(-breadth, Math.min(breadth, at)) - at, drop]
  }
  const levelFrom = (body: string, joint: string): number => {
    const { forward } = o.camera
    const [at, from] = [joint, body].map(name => jointOf(o.mannequin, o.pose, name))
    return ((at[0] - from[0]) * forward[0] + (at[2] - from[2]) * forward[2]) / Math.hypot(forward[0], forward[2])
  }
  const isBeyondBack = ({ root, body }: Arm, joint: string, slack: number): boolean => {
    const breadth = lengthOf(sub(o.mannequin.joints[root], o.mannequin.joints[counterpart(root)]))
    const back = BACK_SHARE * breadth * Math.cos(choice.sector * SECTOR_ANGLE)
    return levelFrom(body, joint) > back + slack * breadth
  }
  const isBehindBody = (arm: Arm, part: Part, wasCrossed: boolean): boolean => {
    const { root, body } = arm
    if (part.a === root || choice.view === 'side') return false
    const { joints: rest } = o.mannequin
    const outward = turnToWorld(rest[root], yaw)
    const inward = turnToWorld(rest[body], yaw)
    const side = Math.sign(project(o.camera, outward).x - project(o.camera, inward).x)
    const reachOf = (joint: string): number => side * (artOf(joint)[0] + movedOf(joint).x - movedOf(body).x)
    const riseOf = (joint: string): number => -artOf(joint)[1] - movedOf(joint).y
    const drawnRise = artOf(root)[1] - artOf(part.b)[1]
    const further = wasCrossed ? 0 : LEAST_CROSSING_PX
    const shoulder = reachOf(root) + (wasCrossed ? LEAVING_PX : 0)
    const isInside = reachOf(part.b) < Math.min(shoulder, side * artOf(part.b)[0] - further)
    const isRaised = riseOf(part.b) - riseOf(root) > Math.max(0, drawnRise) + further
    return (isInside || isRaised) && isBeyondBack(arm, part.b, wasCrossed ? -BACK_SLACK : BACK_SLACK)
  }
  const layerOf = (part: Part, layer: number): number => {
    const arm = o.skin.arms?.find(({ root, carries }) => [root, ...carries].includes(part.a))
    if (arm === undefined) return layer
    const depthOf = (depths: (joint: string) => number): number => {
      return (depths(part.a) + depths(part.b)) / 2 - depths(arm.body)
    }
    const away = depthOf(joint => movedOf(joint).depth)
    const now = depthOf(joint => project(o.camera, jointOf(o.mannequin, o.pose, joint)).depth)
    const isFar = layer < 0
    const key = `${part.name} crossed`
    const wasCrossed = o.lengths?.get(key) === 1
    const least = wasCrossed ? CROSSING_BACK : CROSSING
    const crossed = isFar
      ? away < -least && now < 0
      : (away > least && now > 0 && (part.a === arm.root || isBeyondBack(arm, part.b, 0))) ||
        isBehindBody(arm, part, wasCrossed)
    o.lengths?.set(key, crossed ? 1 : 0)
    if (!crossed) return layer
    return isFar ? layer + ARM_LAYERS : NEAR_ARM_LAYER - ARM_LAYERS
  }
  const drops = new Map<string, number>()
  const standing = (joint: string): Standing => {
    const art = artOf(joint)
    const now = project(o.camera, jointOf(o.mannequin, o.pose, joint))
    const free = movedOf(joint)
    const [aside, up] = heldBack(joint)
    const moved: [number, number] = [free.x + aside, free.y + up]
    const middle = { x: moved[0] + 0.5, y: moved[1] + 0.5, depth: now.depth }
    const [dx, dy] = steadyAnchor(middle, o.anchors, joint)
    const pixel: [number, number] = [Math.floor(origin.x) + art[0] + dx, Math.floor(origin.y) + art[1] + dy]
    const drop = drops.get(joint) ?? 0
    return { art, moved: [moved[0], moved[1] + drop], pixel: [pixel[0], pixel[1] + drop], depth: now.depth }
  }
  const hangingOf = (part: Part, curve: Vec3[]): Array<[number, number]> => {
    const steps = curve.map((at, k) => k === 0 ? 0 : lengthOf(sub(at, curve[k - 1])))
    const total = steps.reduce((sum, step) => sum + step, 0)
    const [from, to] = [part.a, part.b].map(joint => turnToWorld(o.mannequin.joints[joint], yaw))
    const begun = movedOf(part.a)
    let walked = 0
    return curve.map((at, k) => {
      walked += steps[k]
      const share = total === 0 ? 0 : walked / total
      const now = project(o.camera, at)
      const still = project(o.camera, from.map((v, i) => v + share * (to[i] - v)) as Vec3)
      return [now.x - still.x - begun.x, now.y - still.y - begun.y]
    })
  }
  const heldPlacement = (part: Part, look: HeldLook, layer: number, a: Standing): Placement | undefined => {
    const drawn = (o.skin.views as NonNullable<Skin['views']>)[look.view].parts[part.name]
    if (drawn.pivotA === undefined || drawn.pivotB === undefined) return undefined
    const [from, to] = [part.a, part.b].map(joint => project(o.camera, jointOf(o.mannequin, o.pose, joint)))
    const span = Math.hypot(drawn.pivotB[0] - drawn.pivotA[0], drawn.pivotB[1] - drawn.pivotA[1])
    const key = `${part.name} ${look.view} ${look.mirror}`
    const length = steadyLength(Math.hypot(to.x - from.x, to.y - from.y), o.lengths?.get(key))
    o.lengths?.set(key, length)
    const own = fittedAsDrawn(gripFilled(drawn), length / span)
    const sprite = look.mirror ? mirroredAsDrawn(own) : own
    const [start, end] = [sprite.pivotA, sprite.pivotB] as Array<[number, number]>
    const heading = Math.atan2(end[1] - start[1], end[0] - start[0])
    const angle = cleanStep(turnBetween(heading, Math.atan2(to.y - from.y, to.x - from.x)), o.angles?.get(key))
    o.angles?.set(key, angle)
    return {
      name: part.name,
      joints: [part.a, part.b],
      layer: layerOf(part, layer),
      rows: sprite.rows as string[],
      pivot: start,
      anchor: a.pixel,
      angle,
      depth: (from.depth + to.depth) / 2,
      drawn: span,
      shown: Math.hypot(end[0] - start[0], end[1] - start[1])
    }
  }
  const layerIn = (name: string, seen: ViewChoice | undefined): number | undefined => {
    if (seen === undefined) return undefined
    const own = (o.skin.views as NonNullable<Skin['views']>)[seen.view].parts
    return (own[seen.mirror ? counterpart(name) : name] ?? own[name])?.layer
  }
  const heldInBody = (name: string, seen: ViewChoice): HeldLook | undefined => {
    if (o.held?.some(({ parts: own }) => own.includes(name)) !== true) return undefined
    const look = heldLook(o, name, seen) ?? seen
    const sprite = (o.skin.views as NonNullable<Skin['views']>)[look.view].parts[name]
    return sprite?.rows === undefined || sprite.hidden === true ? heldLook(o, name, choice) : look
  }
  const placedOf = (part: Part): Placement | undefined => {
    const drawn = parts[choice.mirror ? counterpart(part.name) : part.name] ?? parts[part.name]
    if (drawn === undefined || drawn.hidden === true) return undefined
    const [a, b] = [standing(part.a), standing(part.b)]
    const curve = o.curves?.[part.b]
    const cloth = choice.mirror ? mirroredAsDrawn(drawn) : drawn
    if (curve !== undefined && hangsDown(cloth)) {
      const { rows, pivotA, pivotB } = cloth
      if (rows === undefined || pivotA === undefined || pivotB === undefined) return undefined
      return {
        name: part.name,
        joints: [part.a, part.b],
        layer: cloth.layer ?? 0,
        rows,
        pivot: pivotA,
        anchor: a.pixel,
        angle: 0,
        depth: (a.depth + b.depth) / 2,
        drawn: spanOf(cloth),
        hang: { shifts: hangingOf(part, curve), span: pivotB[1] - pivotA[1] }
      }
    }
    const look = body === undefined ? heldLook(o, part.name, choice) : heldInBody(part.name, body)
    if (look !== undefined) return heldPlacement(part, look, layerIn(part.name, body) ?? drawn.layer ?? 0, a)
    const rest = [b.art[0] - a.art[0], b.art[1] - a.art[1]]
    const now = [rest[0] + b.moved[0] - a.moved[0], rest[1] + b.moved[1] - a.moved[1]]
    const restLength = Math.hypot(...rest)
    const bone = Math.hypot(...now)
    const flat = o.feet?.includes(part.name) === true && isEndOnView(choice.view)
    const fixed = flat || drawn.pivotB === undefined || restLength < LEAST_TURNING_BONE_PX
    const length = steadyLength(bone, o.lengths?.get(part.name) ?? restLength)
    o.lengths?.set(part.name, length)
    const turn = turnBetween(Math.atan2(rest[1], rest[0]), Math.atan2(now[1], now[0]))
    const angle = fixed ? 0 : cleanStep(turn, o.angles?.get(part.name) ?? 0)
    o.angles?.set(part.name, angle)
    const own = fixed ? drawn : fittedAsDrawn(drawn, length / restLength)
    const sprite = choice.mirror ? mirroredAsDrawn(own) : own
    if (sprite.rows === undefined || sprite.pivotA === undefined) return undefined
    return {
      name: part.name,
      joints: [part.a, part.b],
      layer: layerOf(part, sprite.layer ?? 0),
      rows: sprite.rows,
      pivot: sprite.pivotA,
      anchor: a.pixel,
      angle,
      depth: (a.depth + b.depth) / 2,
      drawn: restLength,
      ...(fixed ? {} : endedAt(sprite, a.pixel, angle, b.pixel))
    }
  }
  const groundOf = (part: Part, at: (joint: string) => Vec3): number => {
    const { radiusA = 0, radiusB = 0 } = part.shape === 'capsule' ? part : {}
    const rowUnder = (joint: string, radius: number): number => {
      const [x, y, z] = at(joint)
      return project(o.camera, [x, y - radius, z]).y
    }
    return Math.max(rowUnder(part.a, radiusA), rowUnder(part.b, radiusB))
  }
  const isResting = Object.keys(o.mannequin.joints).every(joint => {
    const { x, y } = movedOf(joint)
    return Math.hypot(x, y) < RESTING_PX
  })
  const feet = isResting ? [] : o.mannequin.parts.filter(({ name }) => isWanted(name) && o.feet?.includes(name))
  const shifts = feet.flatMap((part): [string, number][] => {
    const foot = placedOf(part)
    if (foot === undefined) return []
    const now = groundOf(part, joint => jointOf(o.mannequin, o.pose, joint))
    const still = groundOf(part, joint => turnToWorld(o.mannequin.joints[joint], yaw))
    const drawn = parts[choice.mirror ? counterpart(part.name) : part.name] ?? parts[part.name]
    const stood = artOf(part.a)[1] + soleDrop(drawn) + 1
    const ground = now - origin.y
    const sole = Math.max(ground - MOST_OFF_GROUND_PX, Math.min(ground + MOST_OFF_GROUND_PX, stood + now - still))
    const [, row] = steadyAnchor({ x: 0.5, y: sole + 0.5, depth: 0 }, o.anchors, `${part.name} sole`)
    const drop = Math.floor(origin.y) + row - 1 - foot.anchor[1] - soleUnder(foot)
    const shift = Math.max(-MOST_ANKLE_SHIFT_PX, Math.min(MOST_ANKLE_SHIFT_PX, drop))
    return [[part.a, shift], [part.b, shift]]
  })
  for (const [joint, shift] of shifts) drops.set(joint, Math.min(shift, drops.get(joint) ?? shift))
  return o.mannequin.parts.filter(({ name }) => isWanted(name)).map(placedOf).filter(placed => placed !== undefined)
}

function stripPlacements (o: SkinnedOptions): Placement[] {
  const choice = chosenView(o)
  const found: Placement[] = []
  for (const part of o.mannequin.parts) {
    const single = part.a === part.b
    const isRigid = o.held?.some(({ parts }) => parts.length > 1 && parts.includes(part.name)) === true
    const shown = spriteFor(o, part.name, single, choice)
    const { sprite, span } = shown
    if (sprite === undefined || sprite.hidden === true || sprite.rows === undefined || sprite.pivotA === undefined) {
      continue
    }
    const a = snapped(o, jointOf(o.mannequin, o.pose, part.a), part.a)
    const b = snapped(o, jointOf(o.mannequin, o.pose, part.b), part.b)
    const length = single ? undefined : steadyLength(arcLength(o, part, a, b), o.lengths?.get(part.name))
    if (length !== undefined) o.lengths?.set(part.name, length)
    const curve = single ? undefined : o.curves?.[part.b]
    const { endOn, drop } = footingOf(o, part, length, shown, choice)
    const laid = endOn === undefined ? length : span
    const points = single || laid === undefined
      ? undefined
      : curve === undefined
        ? lowered(turned(o, part.name, a, b, laid, restAngle(o, part, choice), endOn), drop)
        : curve.map((at, k) => snapped(o, at, `${part.b}#${k}`).pixel)
    const level = choice?.mirror === true ? -drop : drop
    found.push({
      name: part.name,
      joints: [part.a, part.b],
      ...(sprite.layer === undefined ? {} : { layer: sprite.layer }),
      rows: sprite.rows,
      pivot: [sprite.pivotA[0], sprite.pivotA[1] + level],
      anchor: a.pixel,
      angle: 0,
      depth: (a.depth + b.depth) / 2,
      ...(points === undefined || laid === undefined
        ? {}
        : { points, lay: { ...layOf(laid, a, b, curve, points), ...(isRigid ? { rigid: true } : {}) } }),
      drawn: span
    })
  }
  if (choice !== undefined) shadeFar(found)
  const ordered = drawOrder(found.map(p => ({ ...p, layer: p.layer ?? 0 })), o.order)
  o.order?.splice(0, o.order.length, ...ordered.map(p => p.name))
  return ordered
}

function placements (o: SkinnedOptions): Placement[] {
  if (o.painter === 'strip') return stripPlacements(o)
  const found: Placement[] = []
  const choice = chosenView(o)
  for (const part of o.mannequin.parts) {
    const a: Screen = project(o.camera, jointOf(o.mannequin, o.pose, part.a))
    const b: Screen = project(o.camera, jointOf(o.mannequin, o.pose, part.b))
    const single = part.a === part.b
    const length = steadyLength(arcLength(o, part, a, b), o.lengths?.get(part.name))
    if (!single) o.lengths?.set(part.name, length)
    const { sprite, unmirrored, span } = spriteFor(o, part.name, single, choice, length)
    if (sprite === undefined || sprite.hidden === true || sprite.rows === undefined || sprite.pivotA === undefined) {
      continue
    }
    const raw = Math.atan2(b.y - a.y, b.x - a.x)
    const kept = o.angles?.get(part.name)
    const rest = single ? 0 : restAngle(o, part, choice)
    const angle = single ? 0 : o.rotation === 'clean' ? cleanStep(raw, kept) : snapAbout(raw, rest, kept)
    if (!single) o.angles?.set(part.name, angle)
    const curve = curveFor(o, part.b, single, sprite)
    found.push({
      name: part.name,
      joints: [part.a, part.b],
      ...(sprite.layer === undefined ? {} : { layer: sprite.layer }),
      ...(unmirrored?.rows === undefined || unmirrored.pivotA === undefined
        ? {}
        : { unmirrored: { rows: unmirrored.rows, pivot: unmirrored.pivotA } }),
      rows: sprite.rows,
      pivot: sprite.pivotA,
      anchor: steadyAnchor(a, o.anchors, part.a),
      angle,
      depth: (a.depth + b.depth) / 2,
      ...curve,
      drawn: span,
      ...(single ? {} : { shown: curve.curve === undefined ? spanOf(sprite) : length })
    })
  }
  if (choice !== undefined) shadeFar(found)
  return found.sort((p, q) => (p.layer ?? 0) - (q.layer ?? 0) || q.depth - p.depth)
}

const FAR_DEPTH = 0.05

export function darkerShades (colours: Map<string, number>): Map<number, number> {
  const rgb = (c: number): [number, number, number] => [(c >> 16) & 255, (c >> 8) & 255, c & 255]
  const tint = (c: number): [number, number, number] => {
    const [r, g, b] = rgb(c)
    const grey = (r + g + b) / 3
    return [r - grey, g - grey, b - grey]
  }
  const all = [...new Set(colours.values())]
  return new Map(all.map(c => {
    const darker = all.filter(d => luminance(d) < luminance(c) - 1)
    if (darker.length === 0) return [c, c]
    const cost = (d: number): number => {
      const [a, b] = [tint(c), tint(d)]
      return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) + 0.35 * (luminance(c) - luminance(d))
    }
    return [c, darker.reduce((best, d) => cost(d) < cost(best) ? d : best)]
  }))
}

export function cleanStep (radians: number, previous?: number): number {
  return steadyStep(radians, CLEAN_STEP, previous)
}

function arcLength (o: SkinnedOptions, part: Part, a: Screen, b: Screen): number {
  const curve = o.curves?.[part.b]
  if (curve === undefined || part.a === part.b) return Math.hypot(b.x - a.x, b.y - a.y)
  const points = curve.map(at => project(o.camera, at))
  return points.slice(1).reduce((sum, p, i) => sum + Math.hypot(p.x - points[i].x, p.y - points[i].y), 0)
}

function curveFor (o: SkinnedOptions, joint: string, single: boolean, sprite: SkinPart): Pick<Placement, 'curve'> {
  const curve = o.curves?.[joint]
  if (single || curve === undefined || sprite.pivotA === undefined || sprite.pivotB === undefined) return {}
  const points = curve.map((at, k) => {
    const screen = project(o.camera, at)
    return steadyAnchor(screen, o.anchors, `${joint}#${k}`)
  })
  return { curve: { points, span: spanOf(sprite) } }
}

function steadyAnchor (at: Screen, kept: Map<string, [number, number]> | undefined, joint: string): [number, number] {
  const previous = kept?.get(joint)
  const cell = (v: number, was: number | undefined): number => {
    const near = was !== undefined && v > was - ANCHOR_HYSTERESIS_PX && v < was + 1 + ANCHOR_HYSTERESIS_PX
    return near ? was : Math.floor(v)
  }
  const anchor: [number, number] = [cell(at.x, previous?.[0]), cell(at.y, previous?.[1])]
  kept?.set(joint, anchor)
  return anchor
}

const ANCHOR_HYSTERESIS_PX = 0.25

function steadyLength (pixels: number, previous?: number): number {
  return previous !== undefined && Math.abs(pixels - previous) < LENGTH_HYSTERESIS_PX ? previous : pixels
}

const LENGTH_HYSTERESIS_PX = 1

function steadyStep (radians: number, step: number, previous?: number): number {
  const nearest = Math.round(radians / step) * step
  if (previous === undefined) return nearest
  const off = Math.atan2(Math.sin(radians - previous), Math.cos(radians - previous))
  return Math.abs(off) <= step * (0.5 + HYSTERESIS) ? previous : nearest
}

const ROTATIONS = new Map<string, Rotated>()
const ROTATIONS_KEPT = 4096
const STEPS = Math.round(2 * Math.PI / CLEAN_STEP)

function rotatedBy (rows: string[], pivot: [number, number], turns: number): Rotated {
  const step = ((turns % STEPS) + STEPS) % STEPS
  const key = JSON.stringify([rows, pivot, step])
  let found = ROTATIONS.get(key)
  if (found === undefined) {
    found = cleanRotation(toGrid(rows), pivot, step * CLEAN_STEP)
    if (ROTATIONS.size >= ROTATIONS_KEPT) ROTATIONS.delete(ROTATIONS.keys().next().value as string)
    ROTATIONS.set(key, found)
  }
  return found
}

function rotated (p: Placement): Rotated {
  const steps = Math.round(p.angle / CLEAN_STEP)
  if (p.unmirrored === undefined) return rotatedBy(p.rows, p.pivot, steps)
  const turned = rotatedBy(p.unmirrored.rows, p.unmirrored.pivot, STEPS / 2 - steps)
  const width = turned.grid[0].length
  return { grid: turned.grid.map(row => [...row].reverse()), pivot: [width - 1 - turned.pivot[0], turned.pivot[1]] }
}

type Limbs = { of: number[], lines: Set<number>, line: number, placed: Placement[] }
type Ink = {
  limbs?: Limbs
  owner: Int16Array
  index: number
  shade: Map<number, number>
  painted: number[]
  footprints?: number[][]
}

function limbsOf (skin: Skin, placed: Placement[], colours: Map<string, number>): Limbs | undefined {
  if (skin.lines === undefined) return undefined
  const of = placed.map((_, i) => i)
  for (let round = 0; round < placed.length; round++) {
    placed.forEach((p, i) => placed.forEach((q, k) => {
      if (p.joints.some(joint => q.joints.includes(joint))) of[i] = Math.min(of[i], of[k])
    }))
  }
  const lines = skin.lines.map(key => colours.get(key) as number)
  return { of, lines: new Set(lines), line: lines[0], placed }
}

function linesOwnLimb (img: Image, x: number, y: number, colour: number, ink: Ink, limbs: Limbs): boolean {
  if (!limbs.lines.has(colour)) return false
  const under = ink.owner[y * img.width + x]
  if (under < 0 || limbs.of[under] !== limbs.of[ink.index] || limbs.lines.has(getPixel(img, x, y))) return false
  return Math.abs(turnBetween(limbs.placed[under].angle, limbs.placed[ink.index].angle)) > SNAP
}

function drawnBeside (img: Image, x: number, y: number): Array<[number, number]> {
  return NEIGHBOURS.map(([dx, dy]): [number, number] => [x + dx, y + dy]).filter(([nx, ny]) => {
    return getPixel(img, nx, ny) !== TRANSPARENT
  })
}

function trimSpurs (img: Image, { owner, footprints }: Ink, { lines, line, placed }: Limbs): void {
  const spurs: number[] = []
  for (let at = 0; at < owner.length; at++) {
    if (owner[at] < 0 || Math.abs(placed[owner[at]].angle) <= SNAP) continue
    const [x, y] = [at % img.width, Math.floor(at / img.width)]
    if (lines.has(getPixel(img, x, y)) && drawnBeside(img, x, y).length <= 1) spurs.push(at)
  }
  for (const at of spurs) {
    const own = footprints?.[owner[at]]
    if (own !== undefined) footprints![owner[at]] = own.filter(pixel => pixel !== at)
    const [x, y] = [at % img.width, Math.floor(at / img.width)]
    setPixel(img, x, y, TRANSPARENT)
    owner[at] = -1
    for (const [dx, dy] of NEIGHBOURS) {
      if (getPixel(img, x + dx, y + dy) !== TRANSPARENT) setPixel(img, x + dx, y + dy, line)
    }
  }
}

function closeArmpits (img: Image, { owner }: Ink, { lines, line, placed }: Limbs, arms: Arm[]): void {
  const isUpperArm = ({ joints }: Placement): boolean => arms.some(({ root }) => root === joints[0])
  const isChest = ({ joints }: Placement): boolean => arms.some(({ body }) => body === joints[1])
  const isRaised = placed.map(p => isUpperArm(p) && Math.abs(turnBetween(0, p.angle)) >= RAISED_ARM - SNAP)
  if (!isRaised.includes(true)) return
  const beside = (at: number): number[] => {
    const [x, y] = [at % img.width, Math.floor(at / img.width)]
    return NEIGHBOURS.map(([dx, dy]) => [x + dx, y + dy])
      .filter(([nx, ny]) => nx >= 0 && ny >= 0 && nx < img.width && ny < img.height)
      .map(([nx, ny]) => ny * img.width + nx)
  }
  const starts = [...owner.keys()].filter(at => owner[at] >= 0 && isRaised[owner[at]]).flatMap(beside)
  for (const start of new Set(starts)) {
    if (owner[start] >= 0) continue
    const hole = new Set([start])
    const edge: number[] = []
    for (const spot of hole) {
      if (hole.size > MOST_ARMPIT_PX) break
      for (const next of beside(spot)) if (owner[next] < 0) hole.add(next); else edge.push(next)
    }
    const owners = [...new Set(edge.map(spot => owner[spot]))]
    const chest = owners.find(own => isChest(placed[own]))
    const isArmpit = owners.every(own => isUpperArm(placed[own]) || isChest(placed[own]))
    if (hole.size > MOST_ARMPIT_PX || chest === undefined || !isArmpit) continue
    const isCloth = (spot: number): boolean => owner[spot] === chest && !lines.has(colourAt(img, spot))
    const cloth = nearestOf(owner, img.width, start, isCloth)
    const colour = cloth === undefined ? line : colourAt(img, cloth)
    for (const spot of hole) {
      setPixel(img, spot % img.width, Math.floor(spot / img.width), colour)
      owner[spot] = chest
    }
  }
}

function nearestOf (
  owner: Int16Array, width: number, from: number, isMeant: (at: number) => boolean
): number | undefined {
  const away = (at: number): number => {
    return (at % width - from % width) ** 2 + (Math.floor(at / width) - Math.floor(from / width)) ** 2
  }
  return [...owner.keys()].filter(isMeant).reduce<number | undefined>((best, at) => {
    return best === undefined || away(at) < away(best) ? at : best
  }, undefined)
}

function colourAt (img: Image, at: number): number {
  return getPixel(img, at % img.width, Math.floor(at / img.width))
}

function closeLimbs (img: Image, ink: Ink, { lines, line, placed }: Limbs): void {
  const { owner } = ink
  const isOpen = (x: number, y: number): boolean => {
    const by = owner[y * img.width + x]
    return by >= 0 && Math.abs(placed[by].angle) > SNAP && !lines.has(getPixel(img, x, y))
  }
  const gaps = new Set<number>()
  for (let at = 0; at < owner.length; at++) {
    const [x, y] = [at % img.width, Math.floor(at / img.width)]
    if (owner[at] < 0 || !isOpen(x, y)) continue
    for (const [dx, dy] of NEIGHBOURS) {
      const [nx, ny] = [x + dx, y + dy]
      const inside = nx >= 0 && ny >= 0 && nx < img.width && ny < img.height
      if (inside && getPixel(img, nx, ny) === TRANSPARENT) gaps.add(ny * img.width + nx)
    }
  }
  const closed = [...gaps].sort((a, b) => a - b).map(at => {
    const [x, y] = [at % img.width, Math.floor(at / img.width)]
    const beside = drawnBeside(img, x, y)
    const [nx, ny] = beside.find(([bx, by]) => isOpen(bx, by)) as [number, number]
    const colour = beside.length === NEIGHBOURS.length ? getPixel(img, nx, ny) : line
    return { x, y, by: owner[ny * img.width + nx], colour }
  })
  for (const { x, y, by, colour } of closed) {
    setPixel(img, x, y, colour)
    owner[y * img.width + x] = by
    ink.footprints?.[by].push(y * img.width + x)
  }
}

function put (img: Image, x: number, y: number, colour: number, p: Placement, ink?: Ink): void {
  if (x < 0 || y < 0 || x >= img.width || y >= img.height) return
  if (ink?.limbs !== undefined && linesOwnLimb(img, x, y, colour, ink, ink.limbs)) return
  setPixel(img, x, y, ink !== undefined && p.far === true ? ink.shade.get(colour) ?? colour : colour)
  if (ink === undefined) return
  ink.owner[y * img.width + x] = ink.index
  ink.painted[ink.index]++
  ink.footprints?.[ink.index].push(y * img.width + x)
}

function paintClean (img: Image, p: Placement, colours: Map<string, number>, ink?: Ink): void {
  const { grid, pivot } = rotated(p)
  grid.forEach((row, y) => row.forEach((c, x) => {
    const colour = colours.get(c)
    if (colour !== undefined) put(img, p.anchor[0] + x - pivot[0], p.anchor[1] + y - pivot[1], colour, p, ink)
  }))
}

function paint (img: Image, p: Placement, colours: Map<string, number>, ink?: Ink): void {
  const lines = p.rows.map(row => [...row])
  const { cos, sin } = exactTrig(p.angle)
  const w = lines[0].length
  const h = lines.length
  const reach = Math.ceil(Math.hypot(w, h))
  for (let dy = -reach; dy <= reach; dy++) {
    for (let dx = -reach; dx <= reach; dx++) {
      const sx = Math.floor(p.pivot[0] + 0.5 + dx * cos + dy * sin)
      const sy = Math.floor(p.pivot[1] + 0.5 - dx * sin + dy * cos)
      if (sx < 0 || sy < 0 || sx >= w || sy >= h) continue
      const colour = colours.get(lines[sy][sx])
      if (colour === undefined) continue
      if (ink === undefined) setPixel(img, p.anchor[0] + dx, p.anchor[1] + dy, colour)
      else put(img, p.anchor[0] + dx, p.anchor[1] + dy, colour, p, ink)
    }
  }
}

function hangsDown ({ pivotA, pivotB }: SkinPart): boolean {
  if (pivotA === undefined || pivotB === undefined) return true
  return pivotB[1] - pivotA[1] > Math.abs(pivotB[0] - pivotA[0])
}

function shiftAt (shifts: Array<[number, number]>, share: number): [number, number] {
  const at = Math.max(0, Math.min(1, share)) * (shifts.length - 1)
  const i = Math.min(shifts.length - 2, Math.floor(at))
  return [0, 1].map(k => shifts[i][k] + (at - i) * (shifts[i + 1][k] - shifts[i][k])) as [number, number]
}

function paintHanging (img: Image, p: Placement, colours: Map<string, number>, ink?: Ink): void {
  const { shifts, span } = p.hang as NonNullable<Placement['hang']>
  const lines = p.rows.map(row => [...row])
  const landed = lines.map((_, y) => {
    const [dx, dy] = shiftAt(shifts, (y - p.pivot[1]) / Math.max(1, span))
    return { left: p.anchor[0] - p.pivot[0] + Math.round(dx), top: p.anchor[1] - p.pivot[1] + y + Math.round(dy) }
  })
  lines.forEach((line, y) => {
    const { left, top } = landed[y]
    const next = landed[y + 1]?.top ?? top + 1
    for (let row = Math.min(top, next + 1); row < Math.max(top + 1, next); row++) {
      line.forEach((key, x) => {
        const colour = colours.get(key)
        if (colour === undefined) return
        if (ink === undefined) setPixel(img, left + x, row, colour)
        else put(img, left + x, row, colour, p, ink)
      })
    }
  })
}

function paintCurve (
  img: Image, p: Placement, points: Array<[number, number]>, span: number, colours: Map<string, number>, ink?: Ink
): void {
  const lines = p.rows.map(row => [...row])
  const w = lines[0].length
  const h = lines.length
  const segments = points.slice(1).map((end, i) => {
    const start = points[i]
    const length = Math.hypot(end[0] - start[0], end[1] - start[1])
    return { start, length, u: length === 0 ? [1, 0] : [(end[0] - start[0]) / length, (end[1] - start[1]) / length] }
  }).filter(segment => segment.length > 0)
  if (segments.length === 0) return
  const total = segments.reduce((sum, segment) => sum + segment.length, 0)
  const reach = Math.ceil(Math.hypot(w, h))
  const xs = points.map(point => point[0])
  const ys = points.map(point => point[1])
  for (let y = Math.min(...ys) - reach; y <= Math.max(...ys) + reach; y++) {
    for (let x = Math.min(...xs) - reach; x <= Math.max(...xs) + reach; x++) {
      let best = Infinity
      let along = 0
      let across = 0
      let before = 0
      segments.forEach((segment, i) => {
        const dx = x - segment.start[0]
        const dy = y - segment.start[1]
        const raw = dx * segment.u[0] + dy * segment.u[1]
        const lowest = i === 0 ? -Infinity : 0
        const highest = i === segments.length - 1 ? Infinity : segment.length
        const t = Math.max(lowest, Math.min(highest, raw))
        const off = -dx * segment.u[1] + dy * segment.u[0]
        const gap = Math.hypot(raw - t, off)
        if (gap < best) {
          best = gap
          along = before + t
          across = off
        }
        before += segment.length
      })
      const column = along < 0
        ? p.pivot[0] + along
        : along > total ? p.pivot[0] + span + along - total : p.pivot[0] + along * span / total
      const sx = Math.floor(column + 0.5)
      const sy = Math.floor(p.pivot[1] + 0.5 + across)
      if (sx < 0 || sy < 0 || sx >= w || sy >= h) continue
      const colour = colours.get(lines[sy][sx])
      if (colour === undefined) continue
      if (ink === undefined) setPixel(img, x, y, colour)
      else put(img, x, y, colour, p, ink)
    }
  }
}

function paintAlong (img: Image, p: Placement, colours: Map<string, number>, ink?: Ink): number {
  const sprite = { rows: p.rows, pivotA: p.pivot, pivotB: [p.pivot[0] + p.drawn, p.pivot[1]] as [number, number] }
  return paintStrip(sprite, p.points ?? [], (x, y, cell) => {
    const colour = colours.get(cell)
    if (colour !== undefined) put(img, x, y, colour, p, ink)
  }, p.lay)
}

function innerLines (img: Image, placed: Placement[], ink: Ink): void {
  const { owner, shade } = ink
  const joins = (p: Placement, q: Placement): boolean => p.joints.some(j => q.joints.includes(j))
  const marked: number[] = []
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const near = owner[y * img.width + x]
      if (near < 0) continue
      for (const [dx, dy] of NEIGHBOURS) {
        const nx = x + dx
        const ny = y + dy
        if (nx < 0 || ny < 0 || nx >= img.width || ny >= img.height) continue
        const far = owner[ny * img.width + nx]
        if (far < 0 || far >= near || joins(placed[near], placed[far])) continue
        marked.push(ny * img.width + nx)
      }
    }
  }
  for (const i of new Set(marked)) {
    const x = i % img.width
    const y = Math.floor(i / img.width)
    const colour = getPixel(img, x, y)
    setPixel(img, x, y, shade.get(colour) ?? colour)
  }
}

function luminance (rgb: number): number {
  return 0.2126 * ((rgb >> 16) & 255) + 0.7152 * ((rgb >> 8) & 255) + 0.0722 * (rgb & 255)
}

function drawOutline (img: Image, colour: number): void {
  const edge: Array<[number, number]> = []
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      if (getPixel(img, x, y) !== TRANSPARENT) continue
      if (NEIGHBOURS.some(([dx, dy]) => getPixel(img, x + dx, y + dy) !== TRANSPARENT)) edge.push([x, y])
    }
  }
  for (const [x, y] of edge) setPixel(img, x, y, colour)
}

export type DrawnPart = {
  name: string, drawn: number, shown?: number, missed?: number, painted: number, footprint?: number[]
}
export type Layers = { image: Image, owner?: Int16Array, parts: DrawnPart[], sector?: number }

function missedBy (own: Placement, placed: Placement[]): Pick<DrawnPart, 'missed'> {
  const { points, lay, shown, joints, missed } = own
  if (missed === undefined && (points === undefined || lay === undefined || shown === undefined)) return {}
  const shares = (other: Placement): boolean => {
    return other.joints[0] !== other.joints[1] && other.joints[0] !== joints[0] && other.joints.includes(joints[1])
  }
  if (!placed.some(shares)) return {}
  if (missed !== undefined) return { missed }
  const end = endOf(points!, shown!, lay!.heading)
  return { missed: Math.hypot(end[0] - lay!.joint[0], end[1] - lay!.joint[1]) }
}

export function renderSkinned (options: SkinnedOptions): Image {
  return renderSkinnedLayers(options).image
}

export function renderSkinnedLayers (options: SkinnedOptions): Layers {
  const img = createImage(options.camera.width, options.camera.height)
  const colours = new Map(Object.entries(options.skin.palette).map(([key, hex]) => [key, parseHex(hex)]))
  const asDrawn = options.skin.asDrawn === true
  const placed = asDrawn ? drawnPlacements(options) : placements(options)
  const ink: Ink | undefined = options.skin.views === undefined
    ? undefined
    : {
        owner: new Int16Array(img.width * img.height).fill(-1),
        index: 0,
        shade: darkerShades(colours),
        painted: placed.map(() => 0),
        ...(options.footprints === true ? { footprints: placed.map(() => []) } : {})
      }
  const limbs = asDrawn ? limbsOf(options.skin, placed, colours) : undefined
  if (ink !== undefined && limbs !== undefined) ink.limbs = limbs
  placed.forEach((p, index) => {
    if (ink !== undefined) ink.index = index
    if (p.hang !== undefined) paintHanging(img, p, colours, ink)
    else if (p.points !== undefined) p.shown = paintAlong(img, p, colours, ink)
    else if (p.curve !== undefined) paintCurve(img, p, p.curve.points, p.curve.span, colours, ink)
    else if ((asDrawn || options.rotation === 'clean') && p.angle !== 0) paintClean(img, p, colours, ink)
    else paint(img, p, colours, ink)
  })
  if (ink !== undefined && limbs !== undefined) {
    closeLimbs(img, ink, limbs)
    trimSpurs(img, ink, limbs)
    closeArmpits(img, ink, limbs, options.skin.arms ?? [])
  }
  if (ink !== undefined && !asDrawn) innerLines(img, placed, ink)
  if (!asDrawn) drawOutline(img, [...colours.values()].reduce((a, b) => luminance(b) < luminance(a) ? b : a))
  const parts = placed.map(({ name, drawn, shown }, i): DrawnPart => {
    const footprint = ink?.footprints?.[i]
    const missed = options.footprints === true ? missedBy(placed[i], placed) : {}
    const lengths = { drawn, ...(shown === undefined ? {} : { shown }), ...missed }
    return { name, ...lengths, painted: ink?.painted[i] ?? 0, ...(footprint === undefined ? {} : { footprint }) }
  })
  const sector = options.view?.sector
  const owned = ink === undefined ? {} : { owner: ink.owner }
  return { image: img, ...owned, parts, ...(sector === undefined ? {} : { sector }) }
}
