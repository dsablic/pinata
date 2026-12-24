import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { formatErrors } from '../formats/validate.ts'
import { guideName, importCharacter } from '../import/character.ts'
import type { Imported } from '../import/character.ts'
import type { Conversion } from '../import/conversion.ts'
import { validateMarks } from '../import/points.ts'
import type { Marks } from '../import/points.ts'
import { decodePng } from '../png/decode.ts'
import { encodePng } from '../png/encode.ts'
import { sheet } from '../diagnostics/images.ts'
import type { SheetCell } from '../diagnostics/images.ts'
import { writeOutput } from '../diagnostics/report.ts'
import type { Image } from '../image.ts'
import { messageOf } from './io.ts'
import type { Invoke, Io } from './io.ts'
import { isEmptyOrMissing } from './new.ts'

export const importUsage = (invoke: Invoke): string => `usage: ${invoke('import')} <points.json> <dir>`

const MOST_CHANGED = 0.02
const MOST_MISFIT_PX = 3

const SHEET = { scale: 4, gap: 8, background: 0xb8c8b8 }

function hexOf (rgb: number): string {
  return `#${rgb.toString(16).padStart(6, '0')}`
}

function conversionLines ({ height, native, sheet, lost }: Conversion): string[] {
  const heights = sheet.map(sized => sized.height).join(', ')
  return [
    `converted to pixel art ${height} px tall; compare ${heights} px in inputs/comparison.png and clean up skin.json`,
    ...lost.map(({ view, near, at, rgb, keptAt }) => {
      const larger = keptAt === undefined ? '' : `, or set "height": ${keptAt}, which keeps it`
      const kept = `redraw it${native ? ', or leave "height" out to keep the art as it is' : larger}`
      return `lost detail: ${view} near ${near}, ${hexOf(rgb)} at [${at.join(', ')}] of the image: ${kept}`
    })
  ]
}

function comparisonOf ({ sheet: sizes }: Conversion): Image {
  const cellOf = (image: Image): SheetCell => ({ image, anchor: [0, 0] })
  return sheet(sizes.map(({ images }) => images.map(cellOf)), SHEET)
}

function summaryOf (imported: Imported): { lines: string[], ok: boolean } {
  const { conversion, normalised, roundTrip, misfit, hidden, carrying, holding, copied, turned, guides } = imported
  const problems = normalised.views.flatMap(view => view.problems.map(problem => `PROBLEM ${view.name}: ${problem}`))
  const notes = normalised.views.flatMap(view => view.notes.map(note => `note: ${view.name}: ${note}`))
  const trips = roundTrip.map(({ view, changed }) => {
    return `${changed <= MOST_CHANGED ? 'PASS' : 'FAIL'}  roundTrip ${view}: ${(100 * changed).toFixed(1)}% of the ` +
      `pixels differ at rest (at most ${100 * MOST_CHANGED}%)`
  })
  const reduced = normalised.coloursFound > normalised.palette.length ? ` of ${normalised.coloursFound}` : ''
  const crowded = reduced === '' ? '' : ': some were merged; paint every view with the same colours'
  const fit = misfit.pixels <= MOST_MISFIT_PX
    ? []
    : [`note: the views disagree by ${misfit.pixels} px on the height of ${misfit.joint} (worst in ${misfit.view}); ` +
      'check that point in every view']
  return {
    ok: problems.length === 0 && roundTrip.every(({ changed }) => changed <= MOST_CHANGED),
    lines: [
      ...problems,
      ...(conversion === undefined ? [] : conversionLines(conversion)),
      ...notes,
      ...trips,
      `palette: ${normalised.palette.length}${reduced} colours${crowded}; height: ${normalised.height} px`,
      ...fit,
      ...carrying.filter(arm => !holding.includes(arm)).map(arm => {
        return `note: hand${arm} is taken to carry something, so that arm keeps the captured swing: ` +
          'name the hands that do in "carrying" in the points file, [] for none'
      }),
      ...Object.entries(copied).map(([view, from]) => {
        return `to draw: view ${view} is missing and uses ${from}'s parts: paint over inputs/${guideName(view)}`
      }),
      ...Object.entries(turned).map(([view, { flat, side }]) => {
        return `turned: view ${view} is made from ${flat} and ${side}: look at inputs/${guideName(view)} and ` +
          'paint over it where it needs it'
      }),
      ...(Object.keys(guides).length === 0 ? [] : ['then import inputs/points.json into a new directory']),
      ...hidden.map(({ view, part, invented, seen }) => {
        return `to draw: ${view} ${part}: ${invented} hidden px filled in, ${seen} px seen` +
          (seen === 0 ? ': the art does not show it here' : '')
      })
    ]
  }
}

function parsed (file: string): unknown {
  const text = readFileSync(file, 'utf8')
  try {
    return JSON.parse(text)
  } catch (err) {
    throw new Error(`${file} is not JSON: ${messageOf(err)}`)
  }
}

function readMarks (file: string, io: Io): Marks | undefined {
  const { value, errors } = validateMarks(parsed(file))
  if (value === undefined) io.err(formatErrors(file, errors))
  return value
}

export function runImport (argv: string[], io: Io, invoke: Invoke): number {
  if (argv.length !== 2 || argv.some(arg => arg.startsWith('--'))) {
    io.err(importUsage(invoke))
    return 2
  }
  const [file, out] = argv.map(arg => resolve(arg))
  if (!isEmptyOrMissing(out)) {
    io.err(`'${out}' already exists and is not an empty directory; choose a new directory`)
    return 2
  }
  try {
    const marks = readMarks(file, io)
    if (marks === undefined) return 2
    const sources = Object.entries(marks.views).map(([name, { image }]) => {
      return { name, image: decodePng(readFileSync(resolve(dirname(file), image))) }
    })
    const imported = importCharacter(marks, sources)
    mkdirSync(out, { recursive: true })
    for (const [name, value] of Object.entries(imported.files)) {
      writeFileSync(join(out, name), `${JSON.stringify(value, null, 2)}\n`)
    }
    for (const [view, image] of Object.entries(imported.views)) {
      writeOutput(join(out, 'inputs', `${view}.png`), encodePng(image))
    }
    if (imported.conversion !== undefined) {
      writeOutput(join(out, 'inputs', 'comparison.png'), encodePng(comparisonOf(imported.conversion)))
    }
    writeOutput(join(out, 'inputs', 'points.json'), `${JSON.stringify(imported.redraw, null, 2)}\n`)
    for (const [view, { image }] of Object.entries(imported.guides)) {
      writeOutput(join(out, 'inputs', guideName(view)), encodePng(image))
    }
    const { lines, ok } = summaryOf(imported)
    const summary = lines.join('\n')
    writeOutput(join(out, 'inputs', 'summary.txt'), `${summary}\n`)
    io.out(summary)
    io.out(`wrote ${marks.name} to ${out}; check it with: ${invoke('check')} ${out}`)
    return ok ? 0 : 1
  } catch (err) {
    io.err(`import failed: ${messageOf(err)}`)
    return 2
  }
}
