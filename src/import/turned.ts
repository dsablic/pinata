import { TRANSPARENT_CHAR } from '../formats/skin.ts'
import type { SkinPart, ViewName } from '../formats/skin.ts'
import { CAPE } from './cape.ts'
import { isItem } from './item.ts'
import { besideOf, keyOf, pointOf } from './hidden.ts'
import type { Point } from './points.ts'
import { medianOf } from './samples.ts'

export type Drawn = {
  parts: Record<string, SkinPart>
  joints: Record<string, Point>
  guessed: Record<string, Set<string>>
}
type Made = Pick<Drawn, 'parts' | 'joints'>
export type Bones = Record<string, [string, string]>
export type Turned = { flat: ViewName, side: ViewName }

type Row = Map<number, string>
type Rows = Map<number, Row>
type Span = { middle: number, half: number }

const EIGHTH = Math.PI / 4
const SEAM = 80 * Math.PI / 180
const SMOOTH = 2
const EARS = Array.from({ length: 17 }, (_, i) => (i - 14) / 20)
const HANGING = 0.5
const HEAD_TURN = 0.3
const CHEEK = 0.5
const JAW = 0.2
const MOST_SCRAP = 0.6
const NECK_ROWS = 2
const LEAST_PIECE_FILL = 0.25
const CLOTHED = ['torso', 'upperArmL', 'upperArmR']
const EDGE_REACH = 3
const MOST_GAP_SHARE = 0.02
const LEG_ROOM = 1
const LEG = ['hip', 'knee', 'ankle', 'toe']
const LIMBS = [['shoulder', 'elbow', 'wrist', 'hand'], LEG]
const SOURCES: Partial<Record<ViewName, Turned>> = {
  frontSide: { flat: 'front', side: 'side' },
  backSide: { flat: 'back', side: 'side' }
}

export function turnedFrom (view: ViewName, drawn: ViewName[]): Turned | undefined {
  const sources = SOURCES[view]
  return sources !== undefined && [sources.flat, sources.side].every(name => drawn.includes(name)) ? sources : undefined
}

function rowsAbout ({ rows = [], pivotA = [0, 0] }: SkinPart): Rows {
  return new Map(rows.flatMap((row, y): [number, Row][] => {
    const all = [...row].map((key, x): [number, string] => [x - pivotA[0], key])
    const cells = all.filter(([, key]) => key !== TRANSPARENT_CHAR)
    return cells.length === 0 ? [] : [[y - pivotA[1], new Map(cells)]]
  }))
}

function cellsOf (rows: Rows): { at: Point, key: string }[] {
  return [...rows].flatMap(([y, row]) => [...row].map(([x, key]) => ({ at: [x, y] as Point, key })))
}

function nearestKey (cells: { at: Point, key: string }[], [x, y]: Point): string | undefined {
  const away = ({ at }: { at: Point }): number => Math.hypot(at[0] - x, at[1] - y)
  return cells.length === 0 ? undefined : cells.reduce((best, one) => away(one) < away(best) ? one : best).key
}

function withoutGuessedLines (part: SkinPart, guessed: Set<string>, lines: string[]): Rows {
  const rows = rowsAbout(part)
  const isGuess = ([x, y]: Point, key: string): boolean => lines.includes(key) && guessed.has(keyOf(x, y))
  const plain = cellsOf(rows).filter(({ key }) => !lines.includes(key))
  return new Map([...rows].map(([y, row]) => [y, new Map([...row].map(([x, key]): [number, string] => {
    return [x, isGuess([x, y], key) ? nearestKey(plain, [x, y]) ?? key : key]
  }))]))
}

function spanOf (row: Row): Span {
  const [from, to] = [Math.min(...row.keys()), Math.max(...row.keys()) + 1]
  return { middle: (from + to) / 2, half: (to - from) / 2 }
}

function smoothSpans (rows: Rows, reach: number): Map<number, Span> {
  const spans = new Map([...rows].map(([y, row]) => [y, spanOf(row)]))
  return new Map([...rows.keys()].map((y): [number, Span] => {
    const near = Array.from({ length: 2 * reach + 1 }, (_, i) => spans.get(y + i - reach))
      .filter(span => span !== undefined)
    const [from, to] = [-1, 1].map(way => medianOf(near.map(({ middle, half }) => middle + way * half)))
    return [y, { middle: (from + to) / 2, half: (to - from) / 2 }]
  }))
}

function colourAt (row: Row, { middle, half }: Span, across: number, lines: string[]): string {
  const [first, last] = [Math.min(...row.keys()), Math.max(...row.keys())]
  const start = Math.max(first, Math.min(last, Math.floor(middle + across * half)))
  const inward = across > 0 ? -1 : 1
  const isEdge = (x: number): boolean => x < first + EDGE_REACH || x > last - EDGE_REACH
  const seen = Array.from({ length: last - first + 1 }, (_, i) => start + i * inward).filter(x => row.has(x))
  const plain = seen.find(x => !(lines.includes(row.get(x) as string) && isEdge(x)))
  return row.get(plain ?? seen[0] ?? first) as string
}

type Source = { row: Row, span: Span }
type Turn = { ear: number, isFront: boolean, lines: string[] }
export type Look = { isFront: boolean, lines: string[], apart: (one: string, other: string) => number }

function turnedRow (flat: Source, side: Source, { ear, isFront, lines }: Turn): Row {
  const [broad, deep] = [flat.span, side.span]
  const half = Math.hypot(broad.half, deep.half) * Math.SQRT1_2
  const middle = (broad.middle + deep.middle) * Math.SQRT1_2
  const lean = Math.atan2(deep.half, broad.half)
  const way = isFront ? 1 : -1
  const [from, to] = [Math.round(middle - half), Math.round(middle + half)]
  return new Map(Array.from({ length: Math.max(1, to - from) }, (_, i): [number, string] => {
    const across = Math.max(-1, Math.min(1, (from + i + 0.5 - middle) / half))
    const around = Math.asin(way * across) - lean
    if (around >= -SEAM) return [from + i, colourAt(flat.row, broad, way * Math.sin(around), lines)]
    const past = Math.min(1, (-SEAM - around) / (Math.PI / 2 + lean - SEAM))
    const beside = isFront ? ear - past * (1 + ear) : ear + past * CHEEK
    return [from + i, colourAt(side.row, deep, beside, lines)]
  }))
}

function spriteOf (rows: Rows, end: Point | undefined): SkinPart {
  const cells = [...rows].flatMap(([y, row]) => [...row.keys()].map((x): Point => [x, y]))
  const at = [...cells, [0, 0] as Point, ...end === undefined ? [] : [end]]
  const [left, top] = [0, 1].map(k => Math.min(...at.map(p => p[k])))
  const [right, bottom] = [0, 1].map(k => Math.max(...at.map(p => p[k])))
  return {
    rows: Array.from({ length: bottom - top + 1 }, (_, y) => {
      return Array.from({ length: right - left + 1 }, (_, x) => {
        return rows.get(top + y)?.get(left + x) ?? TRANSPARENT_CHAR
      }).join('')
    }),
    pivotA: [-left, -top],
    ...(end === undefined ? {} : { pivotB: [end[0] - left, end[1] - top] as Point })
  }
}

function reshaped ({ layer, pivotA = [0, 0], pivotB }: SkinPart, rows: Rows): SkinPart {
  const end = pivotB === undefined ? undefined : [pivotB[0] - pivotA[0], pivotB[1] - pivotA[1]] as Point
  return { ...spriteOf(rows, end), layer }
}

function legWidth ({ parts }: Drawn, joint: string): number {
  const widths = ['L', 'R'].flatMap(tag => {
    const { rows = [] } = parts[`${joint === 'hip' ? 'thigh' : 'shin'}${tag}`]
    return rows.map(row => [...row].filter(key => key !== TRANSPARENT_CHAR).length)
  }).sort((a, b) => a - b)
  return widths[Math.floor(widths.length / 2)] ?? 0
}

function withOpenLegs (flat: Drawn, turned: Drawn['joints']): Drawn['joints'] {
  const apartIn = (at: Drawn['joints'], joint: string): number => at[`${joint}L`][0] - at[`${joint}R`][0]
  const moved = LEG.flatMap((joint): [string, Point][] => {
    const measured = joint === 'toe' ? 'ankle' : joint
    const [drawn, seen] = [apartIn(flat.joints, measured), apartIn(turned, measured)]
    const wanted = Math.min(Math.abs(drawn), legWidth(flat, measured) + LEG_ROOM)
    const lost = Math.abs(seen) < wanted ? Math.sign(drawn) * wanted - seen : 0
    const [[leftX, leftY], [rightX, rightY]] = [turned[`${joint}L`], turned[`${joint}R`]]
    const right = Math.trunc(lost / 2)
    return [[`${joint}L`, [leftX + lost - right, leftY]], [`${joint}R`, [rightX - right, rightY]]]
  })
  return { ...turned, ...Object.fromEntries(moved) }
}

function turnedJoints (drawn: Drawn, side: Drawn['joints']): Drawn['joints'] {
  const { joints: flat } = drawn
  const depths = new Map(Object.entries(side).map(([joint, [x]]) => [joint, x]))
  for (const [root, ...others] of LIMBS) {
    const middle = (side[`${root}L`][0] + side[`${root}R`][0]) / 2
    for (const tag of ['L', 'R']) {
      const off = middle - side[`${root}${tag}`][0]
      for (const joint of [root, ...others]) depths.set(`${joint}${tag}`, side[`${joint}${tag}`][0] + off)
    }
  }
  return withOpenLegs(drawn, Object.fromEntries(Object.entries(flat).map(([joint, [x, y]]): [string, Point] => {
    return [joint, [Math.round((x + (depths.get(joint) as number)) * Math.SQRT1_2), y]]
  })))
}

function narrowed (row: Row, depth = 0): Row {
  const { middle, half } = spanOf(row)
  const shift = Math.round(depth * Math.SQRT1_2)
  const [from, to] = [middle - half, middle + half].map(x => Math.round(x * Math.SQRT1_2))
  return new Map(Array.from({ length: Math.max(1, to - from) }, (_, i): [number, string] => {
    const at = Math.floor((from + i + 0.5) / Math.SQRT1_2)
    return [from + i + shift, row.get(at) ?? '']
  }).filter(([, key]) => key !== ''))
}

function columnsOf (rows: Rows): Span {
  const spans = [...smoothSpans(rows, 0).values()]
  const [from, to] = [-1, 1].map(way => medianOf(spans.map(({ middle, half }) => middle + way * half)))
  return { middle: (from + to) / 2, half: (to - from) / 2 }
}

function turnedHead (broad: Rows, deep: Rows, { isFront, lines, apart }: Look): Rows {
  const way = isFront ? 1 : -1
  const [across, along] = [broad, deep].map(columnsOf)
  const over = Math.max(1, Math.round(HEAD_TURN * across.half))
  const centre = Math.round((across.middle + along.middle) * Math.SQRT1_2 - across.middle)
  const ends = new Map([...broad].map(([y, row]) => {
    const { middle, half } = spanOf(row)
    return [y, [way * (middle - way * half - (1 - way) / 2), way * (middle + way * half - (1 + way) / 2)]]
  }))
  const breadthAt = (y: number): number => {
    const [near, far] = ends.get(y) ?? [0, -1]
    return far - near + 1
  }
  const isSplit = (y: number): boolean => (broad.get(y) as Row).size < breadthAt(y)
  const solid = [...broad.keys()].filter(y => !isSplit(y))
  const widest = (solid.length > 0 ? solid : [...broad.keys()])
    .reduce((best, y) => breadthAt(y) > breadthAt(best) ? y : best)
  const horns = Math.max(-Infinity, ...[...broad.keys()].filter(y => y < widest && isSplit(y)))
  let hairline = widest
  while (breadthAt(hairline + 1) === breadthAt(widest)) hairline++
  const plain = new Map([...broad].map(([y, row]): [number, [number, string][]] => {
    const cells = [...row].sort(([a], [b]) => way * (a - b))
    const start = cells.findIndex(([, key]) => !lines.includes(key))
    return [y, start < 0 ? cells : cells.slice(start > EDGE_REACH && y <= hairline ? 1 : start)]
  }))
  const mismatch = (ear: number): number => [...plain].reduce((sum, [y, [[, key]]]) => {
    const beside = deep.get(y)?.get(ear)
    return sum + (beside === undefined ? 0 : apart(key, beside))
  }, 0)
  const ears = [...new Set(EARS.map(at => Math.floor(along.middle + at * along.half)))]
  const ear = ears.reduce((best, one) => mismatch(one) < mismatch(best) ? one : best)
  const lowest = Math.max(...deep.keys())
  return new Map([...plain].map(([y, cells]): [number, Row] => {
    const [near, far] = ends.get(y) as [number, number]
    const isCrown = y <= widest
    if (y <= horns) return [y, new Map([...broad.get(y) as Row].map(([x, key]) => [x + centre, key]))]
    if (y > lowest) return [y, new Map([...broad.get(y) as Row].map(([x, key]) => [x + way * over + centre, key]))]
    const drawn = new Map(cells)
    const last = isCrown ? far : Math.min(far + over, (ends.get(widest) as number[])[1])
    const start = way * cells[0][0]
    return [y, new Map(Array.from({ length: last - near + 1 }, (_, i) => near + i).flatMap((x): [number, string][] => {
      const at = x - over
      const edge = cells[0][1]
      const mirrored = drawn.get(way * (2 * start - at)) ?? edge
      const behindEar = deep.get(y)?.get(ear + way * (at - start)) ?? (isCrown ? edge : undefined)
      const key = at >= start ? drawn.get(way * at) ?? edge : isFront ? behindEar : mirrored
      return key === undefined ? [] : [[way * x + centre, key]]
    }))]
  }))
}

function turnedTorso (broad: Rows, deep: Rows, look: Look): Rows {
  const [across, along] = [broad, deep].map(rows => smoothSpans(rows, SMOOTH))
  const [bottom, lowest] = [broad, deep].map(rows => Math.max(...rows.keys()))
  const both = [...broad.keys()].filter(y => deep.has(y))
  const at = (rows: Rows, spans: Map<number, Span>, y: number, across: number): string => {
    return colourAt(rows.get(y) as Row, spans.get(y) as Span, across, look.lines)
  }
  const edge = (look.isFront ? -1 : 1) * Math.sin(SEAM)
  const mismatch = (ear: number): number => both.reduce((sum, y) => {
    return sum + look.apart(at(broad, across, y, edge), at(deep, along, y, ear))
  }, 0)
  const ear = EARS.reduce((best, one) => mismatch(one) < mismatch(best) ? one : best)
  const ys = [...new Set([...broad.keys(), ...deep.keys()])].filter(y => y <= bottom).sort((a, b) => a - b)
  return new Map(ys.map((y): [number, Row] => {
    const [front, beside] = [broad.get(y), deep.get(y)]
    if (front !== undefined && beside === undefined && y > lowest) {
      const { middle, half } = along.get(lowest) as Span
      return [y, narrowed(front, middle + (look.isFront ? 1 : -1) * HANGING * half)]
    }
    if (front === undefined || beside === undefined) return [y, narrowed((front ?? beside) as Row)]
    const [flatSpan, sideSpan] = [across, along].map(spans => spans.get(y) as Span)
    return [y, turnedRow({ row: front, span: flatSpan }, { row: beside, span: sideSpan }, { ear, ...look })]
  }))
}

type Whole = { turned: (broad: Rows, deep: Rows, look: Look) => Rows, below: number }

const WHOLE: Record<string, Whole> = {
  head: { turned: turnedHead, below: 1 },
  torso: { turned: turnedTorso, below: Infinity }
}

function slanted (rows: Rows, drawn: Point, end: Point): Rows {
  return new Map([...rows].map(([y, row]) => {
    const along = drawn[1] === 0 ? 0 : Math.max(0, Math.min(1, y / drawn[1]))
    const shift = Math.round(along * (end[0] - drawn[0]))
    return [y, new Map([...row].map(([x, key]): [number, string] => [x + shift, key]))]
  }))
}

function outlineBelowNeck (head: Rows, lines: string[]): Point[] {
  const low = cellsOf(head).filter(({ at }) => at[1] >= NECK_ROWS)
  const hanging = new Map(low.map(({ at, key }) => [keyOf(...at), key]))
  const found: Point[] = []
  while (hanging.size > 0) {
    const piece = [[...hanging][0]]
    hanging.delete(piece[0][0])
    for (const [at] of piece) {
      for (const next of besideOf(at)) {
        const key = hanging.get(next)
        if (key === undefined) continue
        hanging.delete(next)
        piece.push([next, key])
      }
    }
    const filled = piece.filter(([, key]) => !lines.includes(key)).length
    const tall = new Set(piece.map(([at]) => pointOf(at)[1])).size
    const isThin = piece.length <= EDGE_REACH * tall
    if (isThin && filled < LEAST_PIECE_FILL * piece.length) found.push(...piece.map(([at]) => pointOf(at)))
  }
  return found
}

function bodyOffHead ({ parts, ...drawn }: Drawn, lines: string[]): Drawn {
  if (parts.head.hidden === true) return { parts, ...drawn }
  const head = rowsAbout(parts.head)
  const jaw = JAW * Math.min(...head.keys())
  const keysOf = (rows: Rows): Set<string> => new Set(cellsOf(rows).map(({ key }) => key))
  const above = keysOf(new Map([...head].filter(([y]) => y < jaw)))
  const body = new Set(CLOTHED.flatMap(name => [...keysOf(rowsAbout(parts[name]))]))
  const isBody = (key: string): boolean => !lines.includes(key) && body.has(key) && !above.has(key)
  const scrapOf = (cells: [number, string][]): number[] => {
    const end = cells.findIndex(([, key]) => !isBody(key) && !lines.includes(key))
    const scrap = cells.slice(0, Math.max(0, end))
    const isSetOff = lines.includes(scrap.at(-1)?.[1] ?? '')
    return isSetOff && scrap.some(([, key]) => isBody(key)) ? scrap.map(([x]) => x) : []
  }
  for (const [y, row] of head) {
    if (y < jaw) continue
    const cells = [...row].sort(([a], [b]) => a - b)
    const scraps = [...scrapOf(cells), ...scrapOf(cells.toReversed())]
    if (scraps.length > MOST_SCRAP * row.size) continue
    for (const x of scraps) row.delete(x)
  }
  for (const [x, y] of outlineBelowNeck(head, lines)) {
    head.get(y)?.delete(x)
    if (head.get(y)?.size === 0) head.delete(y)
  }
  return { ...drawn, parts: { ...parts, head: reshaped(parts.head, head) } }
}

const ITEM_GAIN = 1.1

type View = { view: ViewName, bones: Bones, look: Omit<Look, 'isFront'> }

export function turnedView (front: Drawn, beside: Drawn, { view, bones, look }: View): Made {
  const { lines } = look
  const [flat, side] = [front, beside].map(drawn => bodyOffHead(drawn, lines))
  const joints = turnedJoints(flat, side.joints)
  const endOf = (from: Record<string, Point>, a: string, b: string): Point => {
    return [from[b][0] - from[a][0], from[b][1] - from[a][1]]
  }
  const isShown = (part: SkinPart): boolean => part.hidden !== true
  const lengthIn = ({ joints: at }: Drawn, a: string, b: string): number => Math.hypot(...endOf(at, a, b))
  const parts = Object.entries(flat.parts).map(([name, part]): [string, SkinPart] => {
    const other = side.parts[name]
    if (!isShown(part)) return [name, other]
    const [a, b] = bones[name]
    if (isItem(name) && isShown(other) && lengthIn(side, a, b) > ITEM_GAIN * lengthIn(flat, a, b)) return [name, other]
    const own = withoutGuessedLines(part, flat.guessed[name], lines)
    if (WHOLE[name] === undefined) {
      const end = endOf(joints, a, b)
      if (name === CAPE) {
        const [dx, dy] = endOf(flat.joints, a, b)
        const thin = new Map([...own].map(([y, row]) => [y, narrowed(row)]))
        return [name, spriteOf(slanted(thin, [Math.round(dx * Math.SQRT1_2), dy], end), end)]
      }
      const isFoot = name.startsWith('foot')
      return [name, spriteOf(isFoot ? own : slanted(own, endOf(flat.joints, a, b), end), end)]
    }
    const end = part.pivotB === undefined ? undefined : endOf(joints, a, b)
    if (!isShown(other)) return [name, spriteOf(own, end)]
    const lower = side.joints[a][1] - flat.joints[a][1]
    const besideRows = [...withoutGuessedLines(other, side.guessed[name], lines)]
    const deep = new Map(besideRows.filter(([y]) => y <= WHOLE[name].below).map(([y, row]) => [y + lower, row]))
    return [name, spriteOf(WHOLE[name].turned(own, deep, { ...look, isFront: view === 'frontSide' }), end)]
  })
  return { parts: Object.fromEntries(parts), joints }
}

type Owners = Map<string, string>

function ownersOf ({ parts, joints }: Made, bones: Bones): Owners {
  const shown = Object.entries(parts).filter(([, part]) => part.hidden !== true)
    .sort(([, a], [, b]) => (a.layer ?? 0) - (b.layer ?? 0))
  return new Map(shown.flatMap(([name, { rows = [], pivotA = [0, 0] }]) => {
    const [left, top] = [0, 1].map(k => joints[bones[name][0]][k] - pivotA[k])
    return cellsOf(rowsAbout({ rows, pivotA: [0, 0] })).map(({ at: [x, y] }): [string, string] => {
      return [keyOf(left + x, top + y), name]
    })
  }))
}

function gapsIn (owners: Owners): Point[][] {
  const at = [...owners.keys()].map(pointOf)
  const [left, top] = [0, 1].map(k => Math.min(...at.map(p => p[k])) - 1)
  const [right, bottom] = [0, 1].map(k => Math.max(...at.map(p => p[k])) + 1)
  const seen = new Set<string>()
  const flooded = (start: Point): Point[] => {
    const found = [start]
    seen.add(keyOf(...start))
    for (const one of found) {
      for (const next of besideOf(keyOf(...one))) {
        const [x, y] = pointOf(next)
        if (x < left || x > right || y < top || y > bottom || owners.has(next) || seen.has(next)) continue
        seen.add(next)
        found.push([x, y])
      }
    }
    return found
  }
  flooded([left, top])
  const gaps: Point[][] = []
  for (let y = top; y <= bottom; y++) {
    for (let x = left; x <= right; x++) {
      if (!owners.has(keyOf(x, y)) && !seen.has(keyOf(x, y))) gaps.push(flooded([x, y]))
    }
  }
  return gaps.filter(gap => gap.length <= MOST_GAP_SHARE * owners.size)
}

function mostBeside (gap: Point[], owners: Owners): string {
  const touched = gap.flatMap(at => besideOf(keyOf(...at))).flatMap(key => owners.get(key) ?? [])
  const times = (name: string): number => touched.filter(one => one === name).length
  return touched.reduce((best, name) => times(name) > times(best) ? name : best)
}

function gapsClosed (made: Made, bones: Bones, lines: string[]): Made {
  const owners = ownersOf(made, bones)
  const parts = { ...made.parts }
  for (const gap of gapsIn(owners)) {
    const name = mostBeside(gap, owners)
    const rows = rowsAbout(parts[name])
    const plain = cellsOf(rows).filter(({ key }) => !lines.includes(key))
    const [left, top] = made.joints[bones[name][0]]
    for (const [x, y] of gap) {
      const at: Point = [x - left, y - top]
      rows.set(at[1], new Map([...rows.get(at[1]) ?? [], [at[0], lines[0] ?? nearestKey(plain, at) as string]]))
    }
    parts[name] = reshaped(parts[name], rows)
  }
  return { ...made, parts }
}

function closedUnder (name: string, made: Made, owners: Owners, bones: Bones, line: string): SkinPart {
  const part = made.parts[name]
  const rows = rowsAbout(part)
  const [left, top] = made.joints[bones[name][0]]
  const ownerAt = ([x, y]: Point): string | undefined => owners.get(keyOf(left + x, top + y))
  const layerOf = (one: string): number => made.parts[one].layer ?? 0
  const own = cellsOf(rows)
  const beside = ([x, y]: Point): Point[] => besideOf(keyOf(x, y)).map(pointOf)
  const isEmpty = ([x, y]: Point): boolean => rows.get(y)?.has(x) !== true
  const under = own.filter(({ at }) => ownerAt(at) === name).flatMap(({ at }) => beside(at).filter(next => {
    const over = ownerAt(next)
    return isEmpty(next) && over !== undefined && layerOf(over) > layerOf(name)
  }))
  const edge = own.map(({ at }) => at).filter(at => {
    return beside(at).some(ownerAt(at) === name ? next => ownerAt(next) === undefined : isEmpty)
  })
  for (const [x, y] of [...under, ...edge]) rows.set(y, new Map([...rows.get(y) ?? [], [x, line]]))
  return reshaped(part, rows)
}

export function heldTogether (made: Made, bones: Bones, lines: string[]): Record<string, SkinPart> {
  const closed = gapsClosed(made, bones, lines)
  if (lines.length === 0) return closed.parts
  const owners = ownersOf(closed, bones)
  return Object.fromEntries(Object.entries(closed.parts).map(([name, part]) => {
    return [name, part.hidden === true ? part : closedUnder(name, closed, owners, bones, lines[0])]
  }))
}
