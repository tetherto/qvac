import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import * as path from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { parsePage } from '../scripts/contract/sections'
import { choicePages, partsFor } from '../scripts/parts/line'
import { optionsPart, type Context } from '../scripts/parts/options'
import { cell, code, escaped, separated } from '../scripts/parts/text'
import { readPackages } from '../scripts/surface/build'
import type { Surface, SurfaceSymbol, TypeNode } from '../scripts/surface/ir'
import type { VersionsFile } from '../src/lib/versions-file'
import { object, ref, string, type } from './reference-helpers'
import { checkout, command, temporary } from './surface-helpers'

// Each test reads a whole package, which is slow on a busy machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 })

const WEBSITE = path.resolve(import.meta.dirname, '..')
const PAGE = '---\ntitle: Setup\n---\n\n## Options\n\nBefore.\n\n<FromSource entry="config" />\n\nAfter.\n\n## Parts\n\n<FromSource entry="parts" />\n\n## Folder\n\nText.\n'

const surface = (...symbols: SurfaceSymbol[]) => ({ package: '@demo/made', entry: 'config', symbols, notes: [] }) as unknown as Surface
const part = (root: SurfaceSymbol, others: SurfaceSymbol[] = [], choices: Context['choices'] = []) =>
  optionsPart(surface(root, ...others), root, { depth: 3, anchor: (heading) => ({ id: heading.toLowerCase(), written: false }), choices })

describe('a page with tags', () => {
  let software: VersionsFile
  let surfaces: string
  beforeAll(async () => {
    const root = checkout()
    surfaces = temporary()
    const { code: exit, stderr } = await command(root, surfaces, '--package', 'setup')
    expect(stderr).toBe('')
    expect(exit).toBe(0)
    software = JSON.parse(readFileSync(path.join(root, 'versions/setup.json'), 'utf-8')) as VersionsFile
  })

  function replace(body: string, kind: 'commit' | 'tree' = 'commit', from = surfaces) {
    const dir = temporary()
    const pages = path.join(dir, 'content')
    mkdirSync(pages)
    const file = path.join(pages, 'index.mdx')
    writeFileSync(file, body)
    const log = partsFor({ software, slug: 'ecosystem/packages/setup', version: 'v1.0', source: { kind } }, { websiteRoot: dir, snapshot: dir, pages }, { surfaces: from })
    return { log, text: readFileSync(file, 'utf-8') }
  }

  it('has the options and the list in the place of the tags, and the same prose', () => {
    const { text, log } = replace(PAGE)
    expect(text).not.toContain('FromSource')
    expect(text).toMatch(/^---\ntitle: Setup\n---\n\n## Options\n\nBefore\.\n\n\| Option/)
    expect(text).toContain('\n\nAfter.\n\n## Parts\n\n')
    expect(text.endsWith('\n\n## Folder\n\nText.\n')).toBe(true)
    expect(log).toContain('2 parts from the code (config, parts)')
    expect(log).toContain('with no description: hidden, limits, rules[].on')
  })

  it('has every option, with its type, its default and its whole text, and a link from the table', () => {
    const { text } = replace(PAGE)
    const { sections } = parsePage(text)
    const names = ['folder', 'level', 'hidden', 'limits', 'rules', 'dir']
    expect(sections.filter(({ depth }) => depth === 3).map(({ heading }) => heading)).toEqual(names)
    for (const { anchor, heading } of sections.filter(({ depth }) => depth === 3)) expect(text).toContain(`| [\`${heading}\`](#${anchor}) |`)
    expect(text).toContain('### `folder` [#config-folder]\n\nType: `string`. Optional.\n\nWhere the files are.\n- a folder\n- a disk\n\n### `level`')
    expect(text).toContain('Type: `number`. Optional. Default: `1`.')
    expect(text).toContain('**Deprecated.** Use `folder`.')
    expect(text).not.toContain('@example')
    expect(text).toContain('| `items` | `number` | No | The most items. |')
  })

  it('keeps the anchors of the headings above the tag', () => {
    const { text } = replace(PAGE.replace('\n## Folder\n\nText.\n', '').replace('## Options', '## Folder\n\nText.\n\n## Options'))
    expect(text).toContain('[`folder`](#folder-1)')
    expect(parsePage(text).sections.filter(({ heading }) => heading === 'folder').map(({ anchor }) => anchor)).toEqual(['folder-1'])
  })

  it('leaves its anchor to a heading below the tag', () => {
    const { text } = replace(PAGE)
    expect(text).toContain('[`folder`](#config-folder)')
    expect(text).toContain('### `folder` [#config-folder]\n')
    expect(parsePage(text).sections.find(({ heading }) => heading === 'Folder')?.anchor).toBe('folder')
  })

  it('has each item of the list once, and the text of each column', () => {
    const { text } = replace(PAGE)
    expect(text).toContain('- **Name:** The text to write.')
    expect(text).toContain('| Name | Aliases | Uses |\n| --- | --- | --- |\n| `setup/axle` | `bar`, `rod` | `axle` (version 1) |\n| `setup/wheel` | — | `wheel` (version 1) |\n')
  })

  it('changes nothing in a page with no tag, and needs no surface for it', () => {
    const body = '## Options\n\n```mdx\n<FromSource entry="config" />\n```\n'
    expect(replace(body, 'commit', temporary())).toEqual({ log: undefined, text: body })
  })

  it.each([
    ['whose surface was not built', PAGE, 'the surface of the entry "config" was not built'],
    ['whose entry does not exist', PAGE.replace('"config"', '"nope"'), 'declares no entry "nope"'],
  ])('with a tag %s stops a published version, and has a notice in a preview', (_, body, problem) => {
    const empty = temporary()
    expect(() => replace(body, 'commit', empty)).toThrow(/index\.mdx.*npm run docs:surface -- --package setup/)
    expect(() => replace(body, 'commit', empty)).toThrow(problem)
    const { text, log } = replace(body, 'tree', empty)
    expect(text).toContain('<Callout')
    expect(text).toContain('npm run docs:surface -- --package setup')
    expect(text).not.toContain('<FromSource')
    expect(log).toContain(problem)
  })
})

describe('the options', () => {
  it('describe an object with a name once, and link to it', () => {
    const { text } = part(type('Config', object({ first: ref('type:Rule'), all: { kind: 'array', items: ref('type:Rule') }, mode: ref('type:Mode') })), [
      type('Rule', object({ name: { type: string, description: 'Its name.' }, mode: ref('type:Mode') })),
      type('Mode', { kind: 'union', of: [{ kind: 'literal', value: 'on' }, { kind: 'literal', value: 'off' }] }),
    ])
    expect(text.match(/^#### `Rule`$/gm)).toHaveLength(1)
    expect(text).toContain('Type: [`Rule[]`](#rule). Required.')
    expect(text).toContain('Type: `"on" | "off"`. Required.')
    expect(text).toContain('| `mode` | `"on" \\| "off"` | Yes |')
  })

  it('give the path of a field inside an object with no name', () => {
    const inner: TypeNode = { kind: 'object', fields: [], index: { key: string, value: object({ size: string }) } }
    const { text, undescribed } = part(type('Config', object({ audio: object({ voice: object({ id: string }), list: { kind: 'array', items: object({ at: string }) }, by: inner }) })))
    for (const name of ['voice', 'voice.id', 'list[].at', 'by.*.size']) expect(text).toContain(`| \`${name}\` |`)
    expect(undescribed).toContain('audio.voice.id')
  })

  it('link to the pages of a choice, when the fields are its values', () => {
    const pages = new Map(['llm', 'text', 'ocr'].map((name) => [name, { title: `\`config\` of \`${name === 'text' ? 'llm' : name}\``, href: `/made/api/config/${name === 'text' ? 'llm' : name}` }]))
    const models = type('Models', object({ llm: object({ secret: string }), text: object({ secret: string }), ocr: object({}) }))
    const { text } = part(type('Config', object({ models: ref('type:Models') })), [models], [pages])
    expect(text).toContain('| `llm`, `text` | [`config` of `llm`](/made/api/config/llm) |')
    expect(text).not.toContain('secret')
  })

  it('end when a type contains itself', () => {
    const { text } = part(type('Config', object({ tree: ref('type:Tree') })), [type('Tree', object({ children: { kind: 'array', items: ref('type:Tree') } }))])
    expect(text).toContain('| `children` | [`Tree[]`](#tree) |')
  })

  it('find the pages of a choice in the reference of the line', () => {
    const snapshot = temporary()
    const dir = path.join(snapshot, '.reference/api/pages/model-config')
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'llama.json'), JSON.stringify({ kind: 'symbol', entries: [{ value: { name: 'config', by: 'type', values: ['"llm"', '"llama"'], type: 'Config' } }] }))
    const [pages] = choicePages(snapshot, 'made')
    expect(pages.get('llm')).toEqual({ title: '`config` of `llama`', href: '/made/api/model-config/llama' })
  })
})

describe('a text of the code', () => {
  it('has no tag and no expression outside its code', () => {
    expect(escaped('Use <b> or {x}, as `<b>{x}`.\n\n```json\n{ "a": 1 }\n```\n{')).toBe('Use \\<b> or \\{x\\}, as `<b>{x}`.\n\n```json\n{ "a": 1 }\n```\n\\{')
    expect(escaped('In ~/a.')).toBe('In ~/a.')
    expect(escaped('In ~/a or ~/b.')).toBe('In \\~/a or \\~/b.')
  })

  it('fits in a cell, with its paragraphs and its list', () => {
    expect(cell('One\ntwo | three.\n\nFour:\n- a\n- b')).toBe('One two \\| three.<br />Four:<br />- a<br />- b')
    expect(code('a `b`')).toBe('`` a `b` ``')
  })

  it('ends a list before the next sentence', () => {
    expect(separated('One of:\n- a, which\n  is long.\n- b.\nDefaults to a.')).toBe('One of:\n- a, which\n  is long.\n- b.\n\nDefaults to a.')
  })
})

it('no script of the parts names a package, a page or an option', () => {
  const packages = readPackages(path.join(WEBSITE, 'versions'))
  const names = new Set(packages.flatMap((item) => [item.name, item.package, ...item.entries.map(({ id }) => id), ...item.entries.map(({ entry }) => entry)]))
  const dir = path.join(WEBSITE, 'scripts', 'parts')
  const files = readdirSync(dir)
  expect(files.length).toBeGreaterThan(3)
  for (const file of files) {
    const text = readFileSync(path.join(dir, file), 'utf-8').replace(/\/\*[\s\S]*?\*\/|\s\/\/ .*$/gm, '')
    const strings = [...text.matchAll(/'([^'\n]*)'|"([^"\n]*)"/g)].map((match) => match[1] ?? match[2])
    expect(strings.filter((value) => names.has(value)), file).toEqual([])
    expect(['qvac', 'loadModel', 'modelConfig', 'deviceDefaults', 'plugins'].filter((name) => text.includes(name)), file).toEqual([])
  }
})
