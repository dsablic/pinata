import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { formatErrors } from '../formats/validate.ts'
import { importCharacter } from '../import/character.ts'
import type { Imported } from '../import/character.ts'
import { validateMarks } from '../import/points.ts'
import type { Marks } from '../import/points.ts'
import { decodePng } from '../png/decode.ts'
import { encodePng } from '../png/encode.ts'
import { writeOutput } from '../diagnostics/report.ts'
import { messageOf } from './io.ts'
import type { Invoke, Io } from './io.ts'
import { isEmptyOrMissing } from './new.ts'

export const importUsage = (invoke: Invoke): string => `usage: ${invoke('import')} <points.json> <dir>`

const MOST_CHANGED = 0.02
const MOST_MISFIT_PX = 3

function summaryOf ({ normalised, roundTrip, misfit, hidden, copied }: Imported): { lines: string[], ok: boolean } {
  const problems = normalised.views.flatMap(view => view.problems.map(problem => `PROBLEM ${view.name}: ${problem}`))
  const notes = normalised.views.flatMap(view => view.notes.map(note => `note: ${view.name}: ${note}`))
  const trips = roundTrip.map(({ view, changed }) => {
    return `${changed <= MOST_CHANGED ? 'PASS' : 'FAIL'}  roundTrip ${view}: ${(100 * changed).toFixed(1)}% of the ` +
      `pixels differ at rest (at most ${100 * MOST_CHANGED}%)`
  })
  const reduced = normalised.coloursFound > normalised.palette.length ? ` of ${normalised.coloursFound}` : ''
  const fit = misfit.pixels <= MOST_MISFIT_PX
    ? []
    : [`note: the views disagree by ${misfit.pixels} px on the height of ${misfit.joint} (worst in ${misfit.view}); ` +
      'check that point in every view']
  return {
    ok: problems.length === 0 && roundTrip.every(({ changed }) => changed <= MOST_CHANGED),
    lines: [
      ...problems,
      ...notes,
      ...trips,
      `palette: ${normalised.palette.length}${reduced} colours; height: ${normalised.height} px`,
      ...fit,
      ...Object.entries(copied).map(([view, from]) => `to draw: view ${view} is missing and uses ${from}'s parts`),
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
