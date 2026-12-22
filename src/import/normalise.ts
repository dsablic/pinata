import { createImage, getPixel, setPixel, TRANSPARENT } from '../image.ts'
import type { Image } from '../image.ts'
import { MAX_COLOURS } from '../formats/skin.ts'
import { cutBackground } from './background.ts'
import type { Background } from './background.ts'
import { figuresOf, without } from './figures.ts'
import type { Figures } from './figures.ts'
import { CLEAR_COHERENCE, EXACT, gridsOf } from './grid.ts'
import type { Grid } from './grid.ts'
import { paletteOf } from './palette.ts'
import { isClear, medianOf, noiseOf, packed, rgbAt } from './samples.ts'
import type { Rgb } from './samples.ts'

export type Source = { name: string, image: Image }
export type ViewKind = 'sprite' | 'upscaled' | 'no grid'
export type NormalisedView = {
  name: string
  image: Image
  unreduced: Image
  kind: ViewKind
  background: Background
  enclosed: number
  scale: number
  origin: [number, number]
  height: number
  notes: string[]
  problems: string[]
}
export type Normalised = {
  views: NormalisedView[]
  palette: number[]
  coloursFound: number
  height: number
}
export type NormaliseOptions = { colours?: number }

const MOST_SPRITE_HEIGHT = 160
const MOST_SPRITE_COLOURS = 64
const MOST_HEIGHT_GAP = 0.08
const CELL_MIDDLE = 0.17
const MOST_MIDDLE = 1.6
const LEAST_VOTE = 0.45
const SAME_IN_NOISE = 3
const LEAST_CLEAR = 0.5
const MOST_STRAY = 2
const LEAST_VOTERS = 3
const LEAST_FIGURE_SHARE = 0.25

type Read = {
  source: Source
  cut: ReturnType<typeof cutBackground>
  grids: Grid[]
  figures: Figures
  tall: number
  colours: number
}

function coloursIn (image: Image): Map<number, number> {
  const counts = new Map<number, number>()
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const rgb = getPixel(image, x, y)
      if (rgb !== TRANSPARENT) counts.set(rgb, (counts.get(rgb) ?? 0) + 1)
    }
  }
  return counts
}

function read (source: Source): Read {
  const cut = cutBackground(source.image)
  const figures = figuresOf(cut.image)
  if (figures.tall === 0) throw new Error(`${source.name}: nothing is left once the background is removed`)
  return {
    source,
    cut,
    grids: gridsOf(cut.image, source.image),
    figures,
    tall: figures.tall,
    colours: coloursIn(cut.image).size
  }
}

function clearGrid ({ grids }: Read): Grid | undefined {
  return grids.find(grid => grid.coherence >= CLEAR_COHERENCE)
}

function isSprite (view: Read): boolean {
  const { tall, colours } = view
  return clearGrid(view) === undefined && tall <= MOST_SPRITE_HEIGHT && colours <= MOST_SPRITE_COLOURS
}

function fitting (view: Read, height: number): Grid | undefined {
  return view.grids.find(grid => height > 0 && Math.abs(view.tall / grid.scale - height) <= MOST_HEIGHT_GAP * height)
}

function middleOf (from: number, scale: number, size: number): number[] {
  const wanted = Array.from({ length: Math.ceil(scale) + 1 }, (_, i) => Math.floor(from) + i).filter(at => {
    return at >= 0 && at < size && Math.abs(at + 0.5 - from - scale / 2) < Math.min(CELL_MIDDLE * scale, MOST_MIDDLE)
  })
  const centre = Math.min(size - 1, Math.max(0, Math.floor(from + scale / 2)))
  return wanted.length > 0 ? wanted : [centre]
}

type Cells = { image: Image, noise: number, origin: [number, number] }

function cellsOf ({ cut }: Read, { scale, left, top, coherence }: Grid): Cells {
  const { width, height } = cut.image
  const [x0, y0] = [left > 0 ? left - scale : 0, top > 0 ? top - scale : 0]
  const out = createImage(Math.round((width - x0) / scale), Math.round((height - y0) / scale))
  let [samples, cells] = [0, 0]
  for (let y = 0; y < out.height; y++) {
    const rows = middleOf(y0 + y * scale, scale, height)
    for (let x = 0; x < out.width; x++) {
      const columns = middleOf(x0 + x * scale, scale, width)
      const inside = rows.flatMap(py => columns.map((px): [number, number] => [px, py]))
      const drawn = inside.filter(([px, py]) => !isClear(cut.image, px, py))
      if (drawn.length <= LEAST_CLEAR * inside.length) continue
      const colours = drawn.map(([px, py]) => rgbAt(cut.image, px, py))
      setPixel(out, x, y, packed([0, 1, 2].map(k => medianOf(colours.map(c => c[k]))) as Rgb))
      samples += colours.length
      cells++
    }
  }
  const noise = coherence === EXACT ? 0 : noiseOf(cut.image) / Math.sqrt(Math.max(1, samples / cells))
  return { image: out, origin: [x0, y0], noise }
}

function recoloured (image: Image, nearest: (rgb: number) => number): Image {
  const out = createImage(image.width, image.height)
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const rgb = getPixel(image, x, y)
      if (rgb !== TRANSPARENT) setPixel(out, x, y, nearest(rgb))
    }
  }
  return out
}

function agreedHeight (reads: Read[]): number {
  const natural = reads.flatMap(view => {
    if (isSprite(view)) return [view.tall]
    const grid = clearGrid(view)
    return grid === undefined ? [] : [view.tall / grid.scale]
  })
  if (natural.length > 0) return medianOf(natural)
  const votersFor = (height: number): number => {
    return reads.filter(view => (fitting(view, height)?.coherence ?? 0) >= LEAST_VOTE).length
  }
  const offered = reads.flatMap(view => view.grids.map(({ scale }) => view.tall / scale))
  const votes = offered.map(votersFor)
  const most = Math.max(0, ...votes)
  return most >= LEAST_VOTERS && most > reads.length / 2 ? offered[votes.indexOf(most)] : 0
}

type Draft = Cells & { view: Read, kind: ViewKind, scale: number, strays: number, faint: boolean }

function draftOf (view: Read, shared: number): Draft {
  const { cut } = view
  const cells: Cells = { image: cut.image, noise: 0, origin: [0, 0] }
  const kept = { ...cells, view, scale: 1, strays: 0, faint: false }
  if (isSprite(view)) return { ...kept, kind: 'sprite' }
  const grid = fitting(view, shared) ?? clearGrid(view)
  if (grid === undefined) return { ...kept, kind: 'no grid' }
  const found = cellsOf(view, grid)
  const strays = cut.background === 'transparent'
    ? []
    : figuresOf(found.image).regions.slice(1).filter(region => region.length <= MOST_STRAY)
  const image = without(found.image, strays)
  const faint = grid.coherence < LEAST_VOTE
  return { ...found, image, view, kind: 'upscaled', scale: grid.scale, strays: strays.length, faint }
}

function problemsOf ({ view, kind, faint }: Draft, height: number, others: number[]): string[] {
  const figures = view.figures.main.filter(({ length }) => length >= LEAST_FIGURE_SHARE * view.figures.main[0].length)
  const shared = medianOf(others)
  const off = kind !== 'no grid' && others.length > 0 && Math.abs(height - shared) > MOST_HEIGHT_GAP * shared
  return [
    ...(kind === 'no grid' ? ['no pixel grid found'] : []),
    ...(faint ? ['the pixel grid is faint and was read from the height of the other views; check the colours'] : []),
    ...(off ? [`is ${height} px tall where the other views share ${shared} px`] : []),
    ...(figures.length > 1 ? [`holds ${figures.length} separate figures; give one character per image`] : []),
    ...(view.cut.kept ? ['a large area in the background\'s colour lies inside the character and was kept'] : []),
    ...(view.cut.background === 'none' ? ['the background could not be told from the character'] : [])
  ]
}

function notesOf ({ view, strays }: Draft, detached: number): string[] {
  const { enclosed } = view.cut
  return [
    ...(enclosed > 0 ? [`${enclosed} enclosed gaps cleared`] : []),
    ...(strays > 0 ? [`${strays} detached marks of up to ${MOST_STRAY} px removed`] : []),
    ...(detached > 0 ? [`${detached} detached marks kept, not counted in the height`] : [])
  ]
}

export function normalise (sources: Source[], options: NormaliseOptions = {}): Normalised {
  if (sources.length === 0) throw new Error('no images to normalise')
  const reads = sources.map(read)
  const shared = agreedHeight(reads)
  const drafts = reads.map(view => draftOf(view, shared))
  const gridded = drafts.filter(draft => draft.kind !== 'no grid')
  const colours = gridded.map(({ image, noise }) => ({ counts: coloursIn(image), same: SAME_IN_NOISE * noise }))
  const palette = paletteOf(colours, options.colours ?? MAX_COLOURS)
  const figures = drafts.map(({ image }) => figuresOf(image))
  const views = drafts.map((draft, i): NormalisedView => {
    const { view, kind, scale, origin, image } = draft
    const { main, regions, tall: height } = figures[i]
    const others = drafts.flatMap((other, k) => k === i || other.kind === 'no grid' ? [] : [figures[k].tall])
    return {
      name: view.source.name,
      image: kind === 'no grid' ? image : recoloured(image, palette.nearest),
      unreduced: draft.noise === 0 ? image : recoloured(image, palette.nearest),
      kind,
      background: view.cut.background,
      enclosed: view.cut.enclosed,
      scale,
      origin,
      height,
      notes: notesOf(draft, kind === 'no grid' ? 0 : regions.length - main.length),
      problems: problemsOf(draft, height, others)
    }
  })
  const height = medianOf(views.filter(view => view.kind !== 'no grid').map(view => view.height))
  return { views, palette: palette.colours, coloursFound: palette.found, height }
}
