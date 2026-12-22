import { readFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { writeOutput } from '../diagnostics/report.ts'
import { normalise } from '../import/normalise.ts'
import type { Normalised, NormalisedView } from '../import/normalise.ts'
import { decodePng } from '../png/decode.ts'
import { encodePng } from '../png/encode.ts'
import { messageOf } from '../tool/io.ts'

const USAGE = 'usage: npm run normalise -- <out dir> <view.png> [<view.png> ...]\n' +
  'the images are views of one character; exit codes: 0 every view normalised, 1 a view has a problem, 2 not run'

function lineOf (view: NormalisedView): string {
  const { name, kind, scale, height, background, notes, problems } = view
  const grid = kind === 'upscaled' ? `upscaled, ${Number(scale.toFixed(3))} px per art pixel` : kind
  const noted = notes.map(note => `, ${note}`).join('')
  const wrong = problems.length === 0 ? '' : `; PROBLEM: ${problems.join('; ')}`
  return `${name}: ${grid}, ${height} px tall, ${background} background${noted}${wrong}`
}

function summaryOf ({ views, palette, coloursFound, height }: Normalised): string {
  const colours = palette.map(rgb => `#${rgb.toString(16).padStart(6, '0')}`).join(' ')
  const shared = height === 0 ? 'no shared height' : `shared height ${height} px`
  const reduced = coloursFound > palette.length ? ` (reduced from ${coloursFound})` : ''
  const last = `${shared}, ${palette.length} colours${reduced}: ${colours}`
  return [...views.map(lineOf), last].join('\n')
}

function run ([out, ...files]: string[]): number {
  if (out === undefined || files.length === 0) {
    console.error(USAGE)
    return 2
  }
  const names = files.map(file => basename(file, '.png'))
  if (new Set(names.map(name => name.toLowerCase())).size < names.length) {
    throw new Error('two images have the same file name (capitals aside)')
  }
  const written = names.map(name => resolve(out, `${name}.png`))
  if (files.some(file => written.includes(resolve(file)))) throw new Error('the out dir holds the source images')
  const result = normalise(files.map((file, i) => ({ name: names[i], image: decodePng(readFileSync(file)) })))
  result.views.forEach(({ image }, i) => writeOutput(written[i], encodePng(image)))
  const summary = summaryOf(result)
  writeOutput(join(out, 'summary.txt'), `${summary}\n`)
  console.log(summary)
  return result.views.some(view => view.problems.length > 0) ? 1 : 0
}

try {
  process.exitCode = run(process.argv.slice(2))
} catch (err) {
  console.error(`normalise failed: ${messageOf(err)}`)
  process.exitCode = 2
}
