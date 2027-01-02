import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import * as path from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { diff } from '../scripts/surface/diff'
import { find, partIds } from '../scripts/surface/ids'
import { build, checkout, command, edit, FIXTURES, show, signatures, symbol, temporary, type Built } from './surface-helpers'

const MAIN = 'packages/kit/src/index.ts'
const SCHEMAS = 'packages/kit/src/schemas.ts'

let kit: Built
// Each test reads a whole package, which is slow on a busy machine.
vi.setConfig({ testTimeout: 30_000 })

beforeAll(async () => {
  kit = await build(checkout(), 'kit', 'js')
}, 60_000)

describe('the symbols of a module', () => {
  it('are what a reader can import, without what is internal', () => {
    expect(kit.symbols.filter(({ exported }) => exported).map(({ id }) => id)).toEqual([
      'class:OpenError', 'class:OpenError.label', 'const:LIMIT', 'const:MODEL_A', 'fn:close', 'fn:configure', 'fn:loose', 'fn:open', 'fn:read', 'fn:start',
      'object:Part', 'object:Part.load', 'object:Session', 'object:Session.part', 'object:Session.send', 'object:counter', 'object:counter.add', 'type:OpenOptions', 'type:Settings', 'type:Source', 'type:Status',
    ])
  })

  it('have their texts, and never an example', () => {
    expect(symbol(kit, 'fn:open')).toMatchObject({
      description: 'Opens a session.',
      throws: [{ type: 'OpenError', description: 'When the file does not exist.' }],
      signatures: [{ returnsDescription: 'The open session.' }],
      source: { file: MAIN },
    })
    expect(symbol(kit, 'fn:configure').deprecated).toEqual({ message: 'Use {@link open} instead.', replacement: 'open' })
    expect(symbol(kit, 'fn:close').throws).toBeUndefined()
    expect(kit.text).not.toContain("url: 'a'")
  })

  it('keep each form of call, with its text', () => {
    expect(signatures(symbol(kit, 'fn:read'))).toEqual(['(key: string) => number', '(key: (string)[]) => (number)[]'])
    expect(symbol(kit, 'fn:read').signatures?.map(({ description }) => description)).toEqual(['Reads a number.', 'Reads a list.'])
  })

  it('are deprecated only when no form of call is left', () => {
    expect(symbol(kit, 'fn:read').deprecated).toBeUndefined()
    expect(symbol(kit, 'fn:read').signatures?.map(({ deprecated }) => deprecated)).toEqual([undefined, { message: 'Use {@link open} instead.', replacement: 'open' }])
  })

  it('show how to call the method of an object', () => {
    expect(symbol(kit, 'object:Session')).toMatchObject({ members: ['object:Session.send', 'fn:close', 'object:Session.part'] })
    expect(symbol(kit, 'object:Session.send')).toMatchObject({ call: 'session.send', description: 'Sends a text.' })
    // `part` is a method, and what it returns has methods too.
    expect(symbol(kit, 'object:Part.load')).toMatchObject({ call: 'part.load', throws: [{ type: 'OpenError', description: 'When the session is closed.' }] })
    expect(symbol(kit, 'object:counter.add').call).toBe('counter.add')
    expect(show(symbol(kit, 'object:Session').type)).toBe('{ id: string }')
  })

  it('leave out what a class takes from a library, and what is private', () => {
    expect(show(symbol(kit, 'class:OpenError').type)).toBe('{ code: 7 }')
  })

  it('group a constant by the choice that it belongs to', () => {
    expect(symbol(kit, 'const:MODEL_A').group).toBe('image')
    expect(symbol(kit, 'const:LIMIT').group).toBe('index')
  })
})

describe('the types', () => {
  it('are read from a schema, with its defaults and descriptions', () => {
    expect(show(symbol(kit, 'type:Settings').type)).toBe('{ config: { size?: number; seed?: number }; device?: "cpu" | "gpu" = "gpu" }')
    const describe = (id: string) => (find(kit.index, id)?.node as { description?: string }).description
    expect(describe('type:Settings.device')).toBe('Where it runs.')
    expect(describe('type:Settings.config.size')).toBe('Tokens of context.')
    expect(describe('type:Settings.config.seed')).toBe('Repeats a result.')
    expect(describe('type:Source.retries')).toBe('How many times to try again.')
    expect(describe('fn:configure.input.verbose')).toBe('Writes more.')
  })

  it('are one object when they are combined, and name what comes from a library', () => {
    expect(signatures(symbol(kit, 'fn:open'))).toEqual(['(options: type:OpenOptions, extra?: { tree: type:Tree; level: number }) => Promise<object:Session>'])
    expect(signatures(symbol(kit, 'fn:start'))).toEqual(['() => { requestId: string } & Promise<type:Source>'])
    expect(signatures(symbol(kit, 'object:Session.send'))).toEqual(['(text: string, options?: { signal?: AbortSignal }) => AsyncGenerator<string>'])
    expect(signatures(symbol(kit, 'fn:configure'))[0]).toMatch(/parser: ZodType/)
  })

  it('that contain themselves are a reference', () => {
    expect(symbol(kit, 'type:Tree')).toMatchObject({ exported: false })
    expect(show(symbol(kit, 'type:Tree').type)).toBe('{ name: string; children?: (type:Tree)[] }')
  })

  it('mark a choice in a parameter, and not in a returned value', () => {
    expect(partIds(symbol(kit, 'fn:open'), kit.index)).toEqual(['fn:open#engine=text|chat', 'fn:open#engine=image'])
    expect(find(kit.index, 'fn:open#engine=image.config.steps')?.node).toMatchObject({ default: '20', description: 'Steps of the image.' })
    expect(show(symbol(kit, 'type:Status').type)).toMatch(/^\{ result: \{ status: "ready"/)
  })

  it('that cannot be resolved stay, and are reported', async () => {
    expect(signatures(symbol(kit, 'fn:loose'))).toEqual(['(value: ?any) => void'])
    const { code, stdout } = await command(checkout(), temporary(), '--package', 'kit', '--json')
    expect(code).toBe(0)
    expect(JSON.parse(stdout)).toMatchObject([
      {
        entry: 'js',
        unresolved: [{ id: 'fn:loose', source: { file: MAIN } }],
        undescribed: ['fn:loose'],
        notes: [{ kind: 'subpath', message: expect.stringContaining('./extra') }],
      },
    ])
  })
})

describe('a change in the source', () => {
  it.each([
    ['a new optional parameter', MAIN, 'close(id: string)', 'close(id: string, force?: boolean)', 'fn:close', ['fn:close.force additive']],
    ['a type', MAIN, 'close(id: string)', 'close(id: number)', 'fn:close', ['fn:close.id breaking']],
    ['a text', MAIN, 'Closes a session.', 'Closes one session.', 'fn:close', ['fn:close doc-only']],
    ['the text of a schema', SCHEMAS, 'Where it runs.', 'The device.', 'fn:configure', ['type:Settings.device doc-only']],
    ['the default of a schema', SCHEMAS, 'default(3)', 'default(5)', 'fn:open', ['type:Source.retries default']],
    ['the body of a function', MAIN, 'Promise.resolve(void id)', 'Promise.resolve(void [id])', 'fn:close', []],
    ['the place of a function', MAIN, 'import type { ZodType', '\n\n\nimport type { ZodType', 'fn:close', []],
  ])('%s', async (_, file, from, to, id, expected) => {
    const root = checkout()
    edit(root, file, from, to)
    const after = await build(root, 'kit', 'js')
    expect(diff(kit, after).map((change) => `${change.id} ${change.class}`)).toEqual(expected)
    expect(symbol(after, id).hash?.full !== symbol(kit, id).hash?.full).toBe(expected.length > 0)
  })
})

describe('the command', () => {
  it('writes the same bytes in two folders', async () => {
    expect((await build(checkout(), 'kit', 'js')).text).toBe(kit.text)
  })

  it.each([
    [['--package', 'nope'], /no package "nope" declares a surface\. There are: /],
    [['--package', 'kit', '--entry', 'nope'], /"kit" has no entry "nope"/],
    [['--entry', 'js'], /--entry needs --package/],
    [['--pakage', 'kit'], /pakage/],
  ])('stops with 2 on the arguments %j', async (argv, message) => {
    const { code, stderr } = await command(FIXTURES, temporary(), ...argv)
    expect(code).toBe(2)
    expect(stderr).toMatch(message)
  })

  it('leaves no file when an entry cannot be built', async () => {
    const [root, out] = [checkout(), temporary()]
    expect((await command(root, out, '--package', 'kit', '--entry', 'js')).code).toBe(0)
    edit(root, 'versions/kit.json', 'src/index.ts', 'src/nope.ts')
    expect(await command(root, out, '--package', 'kit', '--entry', 'js')).toMatchObject({ code: 2, stderr: expect.stringContaining('src/nope.ts') })
    expect(existsSync(path.join(out, 'kit', 'js.json'))).toBe(false)
  })

  it('stops with 2 when a package of the repository is another one', async () => {
    const root = checkout()
    writeFileSync(path.join(root, 'pnpm-lock.yaml'), "importers:\n\n  packages/kit:\n    dependencies:\n      '@demo/base':\n        specifier: ^1.0.0\n        version: link:../base\n\npackages:\n")
    const place = (dir: string, version: string) => {
      mkdirSync(path.join(root, dir), { recursive: true })
      writeFileSync(path.join(root, dir, 'package.json'), JSON.stringify({ name: '@demo/base', version }))
    }
    place('packages/base', '1.1.0')
    expect(await command(root, temporary(), '--package', 'kit')).toMatchObject({ code: 2, stderr: expect.stringContaining('@demo/base is not installed') })
    place('old', '1.0.0')
    mkdirSync(path.join(root, 'packages/kit/node_modules/@demo'), { recursive: true })
    symlinkSync(path.join(root, 'old'), path.join(root, 'packages/kit/node_modules/@demo/base'))
    expect(await command(root, temporary(), '--package', 'kit')).toMatchObject({ code: 2, stderr: expect.stringContaining('@demo/base resolves to 1.0.0 outside the repository') })
  })
})
