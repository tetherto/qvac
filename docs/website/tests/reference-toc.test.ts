/** REFERENCE_PAGES=.lines/sdk/v0.28/.reference/pages reads the pages of a line that was built. */
import { readdirSync, readFileSync } from 'node:fs'
import * as path from 'node:path'
import { describe, expect, it } from 'vitest'
import { sectionsOf } from '../src/lib/reference-toc'
import type { ReferenceView, ViewCallable, ViewEntry, ViewType } from '../src/lib/reference-view'

const call = (name: string, forms = 1, more: Partial<ViewCallable> = {}): ViewCallable => ({
  name,
  signatures: Array.from({ length: forms }, () => ({ code: `${name}()`, params: [{ name: 'a', type: 'string', optional: false }], returns: { type: 'void' } })),
  notes: [],
  throws: [{ type: 'Failure' }],
  ...more,
})
const type = (name: string, more: Partial<ViewType> = {}): ViewType => ({ id: `python-${name}`, name, fields: [], notes: [], constructors: [], methods: [], links: [], ...more })
const entry = (more: Partial<ViewEntry>): ViewEntry => ({ slug: 'python', label: 'Python', fence: 'python', imports: [], callables: [], types: [], choices: [], shared: [], notes: [], names: {}, ...more })
const page = (...entries: ViewEntry[]): ReferenceView => ({ kind: 'symbol', sentence: '', entries, missing: [] })
const shown = (view: ReferenceView, language: string) => sectionsOf(view)[language].map(({ title, url, depth }) => `${'  '.repeat(depth - 2)}${title} ${url}`)

describe('the table of contents of a generated page', () => {
  it('has the sections of a function and its types, for each language', () => {
    const view = page(entry({ callables: [call('run')], types: [type('Options')] }), entry({ slug: 'swift', callables: [call('run')] }))
    expect(shown(view, 'python')).toEqual(['Parameters #python-parameters', 'Returns #python-returns', 'Errors #python-errors', 'Types #python-types', '  Options #python-Options'])
    expect(shown(view, 'swift')).toEqual(['Parameters #swift-parameters', 'Returns #swift-returns', 'Errors #swift-errors'])
  })

  it('has each form of call, when there are several', () => {
    expect(shown(page(entry({ callables: [call('run', 2, { throws: null })] })), 'python')).toEqual([
      'Overload 1 #overload-1', '  Parameters #overload-1-parameters', '  Returns #overload-1-returns',
      'Overload 2 #overload-2', '  Parameters #overload-2-parameters', '  Returns #overload-2-returns',
    ])
  })

  it('has only the name of each method of an object', () => {
    expect(shown(page(entry({ object: type('Client', { methods: [call('client.open', 1, { id: 'client.open' }), call('client.close', 1, { id: 'client.close' })] }) })), 'python')).toEqual(['client.open #client.open', 'client.close #client.close'])
  })
})

it('has each subcommand, with its arguments and options', () => {
  const field = { name: '--a', type: '', optional: true }
  const view = { kind: 'command', sentence: '', notes: [], commands: [{ id: '', name: 'tool run', usage: [], arguments: [], options: [field] }, { id: 'now', name: 'tool run now', usage: [], arguments: [field], options: [field] }] } as ReferenceView
  expect(shown(view, '')).toEqual(['Options #options', 'tool run now #now', '  Arguments #now-arguments', '  Options #now-options'])
})

const dir = process.env.REFERENCE_PAGES
it.runIf(dir)('leads to one place in each page of a line', () => {
  const files = readdirSync(dir as string, { recursive: true, encoding: 'utf-8' }).filter((file) => file.endsWith('.json'))
  expect(files.length).toBeGreaterThan(0)
  const repeated = files.flatMap((file) => {
    const urls = Object.values(sectionsOf(JSON.parse(readFileSync(path.join(dir as string, file), 'utf-8')) as ReferenceView)).flat().map(({ url }) => url)
    return urls.filter((url, at) => urls.indexOf(url) !== at).map((url) => `${file} ${url}`)
  })
  expect(repeated).toEqual([])
})
