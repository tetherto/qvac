import * as path from 'node:path'
import ts from 'typescript'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { diff } from '../scripts/surface/diff'
import { find } from '../scripts/surface/ids'
import { build, checkout, command, edit, show, symbol, temporary, type Built } from './surface-helpers'

// Each test reads a whole package, which is slow on a busy machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 })

const PARTS = 'packages/setup/src/parts.ts'
const textOf = (surface: Built, id: string) => (find(surface.index, id)?.node as { description?: string } | undefined)?.description

/** A checkout with the package compiled, as a package that depends on it reads it: its declarations have no comment of a schema. */
function compiled(): string {
  const root = checkout()
  const file = path.join(root, 'packages/setup/src/config.ts')
  ts.createProgram([file], { declaration: true, outDir: path.join(root, 'packages/setup/dist'), rootDir: path.dirname(file), module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, target: ts.ScriptTarget.ESNext, strict: true, skipLibCheck: true }).emit()
  edit(root, 'versions/setup.json', 'src/config.ts', 'dist/config.d.ts')
  return root
}

describe.each([
  ['its source', checkout],
  ['its declarations', compiled],
])('the options of a file, read from %s', (_, make) => {
  let config: Built
  beforeAll(async () => {
    config = await build(make(), 'setup', 'config')
  })
  const text = (path: string) => textOf(config, `type:SetupConfig.${path}`)

  it('have the comment above each field, without its example', () => {
    expect(symbol(config, 'type:SetupConfig').description).toBe('The options of the file `setup.config.json`.')
    expect(text('folder')).toBe('Where the files are.\n- a folder\n- a disk')
    expect(text('rules')).toBe('What to change, in order.')
  })

  it('have the text of the schema when there are both, and no comment of the code', () => {
    expect(text('level')).toBe('The level of the schema.')
    expect(text('hidden')).toBeUndefined()
  })

  it('have the comments at every depth, also in a schema that another one uses', () => {
    expect(text('limits.items')).toBe('The most items.')
    expect(text('rules.set')).toBe('What it sets.')
    const rules = find(config.index, 'type:SetupConfig.rules')?.node
    expect(JSON.stringify(rules)).toContain('"The size."')
  })

  it('have the text of a schema that several fields share', () => {
    expect(text('rules.on.system')).toBe('Where it runs.')
  })

  it('say which one is deprecated', () => {
    expect(find(config.index, 'type:SetupConfig.dir')?.node).toMatchObject({ deprecated: { message: 'Use `folder`.', replacement: 'folder' } })
  })

  it('keep the comments when a schema extends another one, except in what it replaces', async () => {
    const root = make()
    edit(root, 'versions/setup.json', '#SetupConfig', '#MoreConfig')
    const more = await build(root, 'setup', 'config')
    const own = (path: string) => textOf(more, `type:MoreConfig.${path}`)
    expect(own('folder')).toMatch(/^Where the files are/)
    expect(own('limits.items')).toBe('The most items.')
    expect(own('level')).toBeUndefined()
    expect(own('limits.wait')).toBeUndefined()
  })
})

describe('a list that a function returns', () => {
  it('has every item, with its values and the texts of its type', async () => {
    const parts = await build(checkout(), 'setup', 'parts')
    expect(parts.symbols.map(({ id, kind, type }) => `${kind} ${id} ${show(type)}`)).toEqual([
      'const parts/const:setup/axle { name: "setup/axle"; aliases: ["bar", "rod"]; uses: [{ id: "axle"; version: 1 }] }',
      'const parts/const:setup/wheel { name: "setup/wheel"; aliases: []; uses: [{ id: "wheel"; version: 1 }] }',
    ])
    const [axle] = parts.symbols
    expect(axle.type).toMatchObject({ fields: [{ description: 'The text to write.' }, { description: 'Other names.' }, { type: { items: [{ fields: [{ description: 'What it needs.' }, {}] }] } }] })
  })

  it.each([
    ['does not exist', '#nope', 'nope'],
    ['fails', '#failing', 'the parts are lost'],
    ['returns no list of objects', '#text', 'cannot be read'],
    ['has no name', '', 'names no function'],
  ])('stops with 2 when the function %s', async (_, name, message) => {
    const root = checkout()
    edit(root, 'versions/setup.json', '#listParts', name)
    const { code, stderr } = await command(root, temporary(), '--package', 'setup', '--entry', 'parts')
    expect(code).toBe(2)
    expect(stderr).toContain(PARTS)
    expect(stderr).toContain(message)
  })

  it('is compared by item', async () => {
    const root = checkout()
    const before = await build(root, 'setup', 'parts')
    edit(root, PARTS, "['wheel', 'axle']", "['wheel', 'brake']")
    edit(root, PARTS, 'version: 1', 'version: 2')
    const after = await build(root, 'setup', 'parts')
    expect(new Set(diff(before, after).map(({ symbol: id }) => id))).toEqual(new Set(['parts/const:setup/axle', 'parts/const:setup/brake', 'parts/const:setup/wheel']))
  })
})
