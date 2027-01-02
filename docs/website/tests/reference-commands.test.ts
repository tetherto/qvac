/**
 * The reference of a command line. It reads the package of the fixtures. To
 * read the real ones too, from surfaces that were built:
 *
 *   REFERENCE_SURFACES=.surface npx vitest run tests/reference-commands.test.ts
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import * as path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { run } from '../scripts/build-reference'
import { commandFiles, type CommandsInput } from '../scripts/reference/commands'
import type { ReferenceFiles } from '../scripts/reference/files'
import { modelsOf, referencePackages } from '../scripts/reference/interfaces'
import { referenceFor } from '../scripts/reference/line'
import { entriesOf, forwardsTo, missingSurfaces, readCollections, readSurfaces } from '../scripts/reference/load'
import type { Surface } from '../scripts/surface/ir'
import type { ReferenceView, ViewCommand } from '../src/lib/reference-view'
import type { VersionsFile } from '../src/lib/versions-file'
import { checkout, command, edit, temporary } from './surface-helpers'

let root: string
let surfaces: string
let surface: Surface
const make = (more: Partial<CommandsInput> = {}) =>
  commandFiles({ package: '@demo/tool', version: 'v1.2', base: '/tool/cli', surfaces: [surface], forwards: [], ...more })
const FORWARD = { package: '@demo/front', command: 'front tools' }

beforeAll(async () => {
  root = checkout()
  surfaces = temporary()
  expect((await command(root, surfaces, '--package', 'tool')).code).toBe(0)
  surface = JSON.parse(readFileSync(path.join(surfaces, 'tool/commands.json'), 'utf-8')) as Surface
}, 60_000)

const cardOf = (files: ReferenceFiles, slug: string) => {
  const card = files.cards.get(slug)
  if (card === undefined) throw new Error(`there is no card ${slug}. There are: ${[...files.cards.keys()].join(', ')}`)
  return card
}
const commandsOf = (files: ReferenceFiles, slug: string): ViewCommand[] => {
  const view = files.pages.find((page) => page.slug === slug)?.view
  if (view?.kind !== 'command') throw new Error(`there is no page ${slug}`)
  return view.commands
}

describe('the reference of the commands', () => {
  it('has a page for each top-level command, with its subcommands inside', () => {
    const files = make()
    expect(files.pages.map(({ slug }) => slug)).toEqual(['serve', 'store', 'index'])
    expect(commandsOf(files, 'store').map(({ id, name }) => [id, name])).toEqual([
      ['', 'tool store'],
      ['list', 'tool store list'],
      ['remove', 'tool store remove'],
    ])
    expect(files.folders.get('')).toMatchObject({ title: 'CLI', pages: ['serve', 'store'] })
  })

  it('has a page for a command that the code adds', () => {
    const added = { ...surface.symbols[0], id: 'command:added', name: 'added', call: 'tool added', members: undefined }
    expect(make({ surfaces: [{ ...surface, symbols: [...surface.symbols, added] }] }).pages.map(({ slug }) => slug)).toContain('added')
  })

  it('has nothing that the help hides', () => {
    const text = JSON.stringify([make().pages, [...make().cards]])
    expect(text).not.toContain('debug')
    expect(text).not.toContain('--secret')
  })

  it('lists every command and subcommand, each one with its link', () => {
    const view = make().pages.find(({ slug }) => slug === 'index')?.view as ReferenceView
    expect(view.kind === 'index' && view.groups[0].rows.map(({ name, href }) => [name, href])).toEqual([
      ['tool serve', '/tool/cli/serve'],
      ['tool serve old', '/tool/cli/serve#old'],
      ['tool store', '/tool/cli/store'],
      ['tool store list', '/tool/cli/store#list'],
      ['tool store remove', '/tool/cli/store#remove'],
    ])
    expect(cardOf(make(), 'index')).toContain('- [tool store remove](/tool/cli/store.md): Removes a file.')
  })
})

describe('the page and the card of a command', () => {
  it('say how to write it, and each argument and option', () => {
    const card = cardOf(make(), 'serve')
    expect(card).toContain('tool serve <file> [extras...] --mode <mode> [options] [command]')
    expect(card).toContain('- `<file>`: The file to serve. Required.')
    expect(card).toContain('- `[extras...]`: Other files. Repeatable.')
    expect(card).toContain('- `-p, --port <number>`: The port. Default: `8080`.')
    expect(card).toContain('- `--origin <origin>`: A trusted origin. Repeatable.')
    expect(card).toContain('- `--mode <mode>`: How it runs. Required. One of: `fast`, `safe`.')
    const [serve] = commandsOf(make(), 'serve')
    expect(serve.usage).toEqual(['tool serve <file> [extras...] --mode <mode> [options] [command]'])
    expect(serve.options.find(({ name }) => name === '--mode <mode>')).toMatchObject({ type: 'fast | safe', optional: false })
    expect(serve.options.find(({ name }) => name === '--origin <origin>')).toMatchObject({ repeatable: true, optional: true })
  })

  it('say that it is deprecated, once, with the text that names what to use', () => {
    expect(commandsOf(make(), 'serve')[1]).toMatchObject({ id: 'old', deprecated: 'Use `serve`.' })
    expect(commandsOf(make(), 'serve')[1].description).toBeUndefined()
    expect(cardOf(make(), 'serve')).toContain('## tool serve old\n\nDeprecated. Use `serve`.')
  })

  it('say when a subcommand runs without its name', () => {
    expect(cardOf(make(), 'store')).toContain('It also runs when you write only `tool store`.')
  })

  it('say that they are complete, and that exit codes are not there', () => {
    for (const [, card] of make().cards) expect(card).toMatch(/Complete list of public commands of @demo\/tool v1\.2, generated from its source code.*Exit codes are not part of this reference\./)
  })
})

describe('the words of a command', () => {
  it('are the ones of the package that forwards to it, and then its own', () => {
    const files = make({ forwards: [FORWARD] })
    expect(commandsOf(files, 'store')[1]).toMatchObject({ name: 'front tools store list', usage: ['front tools store list', 'tool store list'] })
    expect(cardOf(files, 'store')).toContain('`front tools` needs the package `@demo/front`. `tool` comes with `@demo/tool`.')
    expect(files.pages.find(({ slug }) => slug === 'store')?.front).toMatchObject({ title: 'front tools store', names: expect.arrayContaining(['tool store', 'front tools store remove', 'tool store remove']) })
  })

  it('are only its own, when no package forwards to it', () => {
    expect(commandsOf(make(), 'store')[1].usage).toEqual(['tool store list'])
    expect(cardOf(make(), 'store')).not.toContain('needs the package')
  })

  it('are in the main form in a text of the code', () => {
    const symbols = surface.symbols.map((symbol) => (symbol.name === 'store' ? { ...symbol, description: 'Like tool serve, on disk. A tool store.' } : symbol))
    expect(commandsOf(make({ surfaces: [{ ...surface, symbols }], forwards: [FORWARD] }), 'store')[0].description).toBe('Like front tools serve, on disk. A front tools store.')
  })

  it('come from the values of the collections', () => {
    const versions = path.join(root, 'versions')
    writeFileSync(path.join(versions, 'front.json'), JSON.stringify({ package: '@demo/front', kind: 'platform', interfaces: ['cli'], path: '/ecosystem/packages/front', paths: ['packages/front/docs/users'], lines: [], forwards: [{ package: '@demo/tool', command: 'front tools' }] }))
    expect(forwardsTo('@demo/tool', readCollections(versions))).toEqual([FORWARD])
    const out = temporary()
    expect(run(['--versions', versions, '--surfaces', surfaces, '--out', out, '--package', 'tool'])).toMatchObject({ code: 0, stderr: '' })
    expect(readFileSync(path.join(out, 'tool/cli/cards/serve.md'), 'utf-8')).toContain('# front tools serve (@demo/tool preview)')
  })
})

it('a package with two interfaces has the two references', async () => {
  const both = checkout()
  const file = path.join(both, 'versions/kit.json')
  const kit = JSON.parse(readFileSync(file, 'utf-8')) as VersionsFile & { interfaces: string[]; surface: object[] }
  kit.interfaces.push('cli')
  kit.surface.push({ id: 'commands', adapter: 'commander', interface: 'cli', entry: 'packages/tool/src/index.ts' })
  writeFileSync(file, JSON.stringify(kit))
  const built = temporary()
  expect((await command(both, built, '--package', 'kit')).code).toBe(0)
  const websiteRoot = temporary()
  const pages = path.join(websiteRoot, 'content/docs/kit/(v1.0)')
  const snapshot = path.join(websiteRoot, '.lines/kit/v1.0')
  mkdirSync(pages, { recursive: true })
  writeFileSync(path.join(pages, 'index.mdx'), '---\ntitle: A\npageType: index\n---\n')
  const said = referenceFor({ software: kit, slug: 'kit', version: 'v1.0', folder: '(v1.0)', source: { kind: 'commit' } }, { websiteRoot, snapshot, pages }, { surfaces: built })
  expect(said).toMatch(/API reference with \d+ pages.*\n.*CLI reference with 3 pages and 3 cards/)
  for (const folder of ['api', 'cli']) {
    expect(existsSync(path.join(pages, folder, 'meta.json'))).toBe(true)
    expect(JSON.parse(readFileSync(path.join(snapshot, '.reference', folder, 'reference.json'), 'utf-8'))).toMatchObject({ base: `/kit/${folder}` })
  }
}, 60_000)

it('a command or an option that the code adds with no description is reported', async () => {
  const changed = checkout()
  edit(changed, 'packages/tool/src/index.ts', "program.command('debug'", "program.command('bare').option('--quiet').action(() => undefined)\nprogram.command('debug'")
  const built = temporary()
  const { code, stdout } = await command(changed, built, '--package', 'tool', '--entry', 'commands', '--before', surfaces)
  expect(code).toBe(0)
  expect(stdout).toMatch(/description.*bare/s)
  const next = JSON.parse(readFileSync(path.join(built, 'tool/commands.json'), 'utf-8')) as Surface
  expect(make({ surfaces: [next] }).report()).toContain('2 with no description\n    bare --quiet\n    bare')
}, 60_000)

it('no script of the reference names a program or a package of this project', () => {
  const dir = path.resolve(import.meta.dirname, '../scripts/reference')
  const files = readdirSync(dir, { recursive: true, encoding: 'utf-8' }).filter((file) => file.endsWith('.ts'))
  expect(files.filter((file) => /qvac/i.test(readFileSync(path.join(dir, file), 'utf-8')))).toEqual([])
})

describe('nothing of the surface is lost', () => {
  const real = process.env.REFERENCE_SURFACES && path.resolve(process.env.REFERENCE_SURFACES)
  const packages = real ? referencePackages().filter((item) => entriesOf(item, 'cli').length > 0 && missingSurfaces(item, real, 'cli').length === 0) : []
  const check = (files: ReferenceFiles, read: Surface[]) => {
    const shown = files.pages.flatMap(({ view }) => (view.kind === 'command' ? view.commands : []))
    for (const symbol of read.flatMap(({ symbols }) => symbols)) {
      // The name is whole: after it come only arguments and options.
      const page = shown.find(({ usage }) => {
        const own = usage.at(-1) as string
        return own.startsWith(symbol.call as string) && /^( [<[-].*)?$/.test(own.slice(symbol.call?.length))
      })
      expect(page, symbol.id).toBeDefined()
      const params = symbol.signatures?.flatMap((signature) => signature.params) ?? []
      expect([...(page?.arguments ?? []), ...(page?.options ?? [])].length, symbol.id).toBe(params.length)
      const text = [...files.cards].map(([, card]) => card).join('\n')
      for (const { flags } of params) if (flags) expect(text).toContain(`- \`${flags}\``)
    }
  }
  it('in the package of the fixtures', () => check(make(), [surface]))
  it.each(packages.map((item) => [item.name, item] as const))('in %s', (_, item) => {
    const model = modelsOf(item).find((one) => one.interface === 'cli')
    const files = model?.build(item, { surfaces: real as string, version: 'v1.0', base: `/${item.name}/cli`, forwards: [] }) as ReferenceFiles
    check(files, readSurfaces(item, real as string, 'cli').map((read) => read.surface))
  })
})
