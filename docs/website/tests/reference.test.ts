import { beforeAll, describe, expect, it } from 'vitest'
import type { Reference } from '../scripts/reference/build'
import type { Choice, SurfaceSymbol, TypeNode } from '../scripts/surface/ir'
import { cardOf, fn, fromSource, literal, long, make, object, ref, string, type } from './reference-helpers'
import { checkout } from './surface-helpers'

let kit: Reference
let rpc: Reference
beforeAll(async () => {
  const root = checkout()
  ;[kit, rpc] = await Promise.all([fromSource(root, 'kit'), fromSource(root, 'rpc')])
}, 60_000)
/** The cards of the functions, without the lists. */
const filesOf = (reference: Reference) => [...reference.cards.keys()].filter((file) => file !== 'index')
const row = (reference: Reference, slug: string) => reference.index.find((item) => item.slug === slug)

describe('the pages', () => {
  it('join the equal functions of every language', () => {
    expect(row(rpc, 'open')?.names).toEqual({ 'js-ts': ['open'], python: ['open'], kotlin: ['client.engines.open'], swift: ['client.engines.open'] })
  })

  it('join what only the clients have by the method of the contract', () => {
    expect(row(rpc, 'missing')?.names).toEqual({ kotlin: ['client.missing'], swift: ['client.missing'] })
  })

  it('give a page to a function that cannot be joined, and report it', () => {
    expect(Object.keys(row(rpc, 'reopen')?.names ?? {})).toEqual(['kotlin'])
    expect(rpc.report.alone).toEqual(['kotlin/class:RpcEngines.reopen'])
  })

  it('never put two functions in one address', () => {
    const slugs = rpc.index.map(({ slug }) => slug)
    expect(new Set(slugs).size).toBe(slugs.length)
    expect(rpc.report.clashes).toHaveLength(1)
  })
})

describe('the cards', () => {
  it('have the version, the import, the texts, the types and the errors', () => {
    const text = cardOf(kit, 'open')
    for (const part of ['# open (@demo/kit v1.0, TypeScript)', 'Complete public API of @demo/kit v1.0', 'import { open } from "@demo/kit";', '// Opens a session.', 'open(options: OpenOptions, extra?: Extra): Promise<Session>', '// returns: The open session.', '// throws OpenError: When the file does not exist.', 'type Source = {', 'retries?: number; // How many times to try again.']) {
      expect(text).toContain(part)
    }
  })

  it('say a default that the syntax does not say', () => {
    expect(cardOf(kit, 'configure')).toContain('device?: "cpu" | "gpu"; // Where it runs. Default: "gpu".')
    expect(cardOf(rpc, 'open/python')).toContain('max_size: int = 512 # Tokens of context.')
  })

  it('say that the code declares no error, and not that there is none', () => {
    expect(cardOf(kit, 'close')).toContain('The code declares no error. It can still fail with one.')
    expect(cardOf(kit, 'open')).not.toContain('declares no error')
  })

  it('are in the syntax of each language', () => {
    expect(cardOf(rpc, 'inspect/python')).toContain('await inspect(transport: Transport, name: str) -> dict[str, str | None]')
    expect(cardOf(rpc, 'missing/kotlin')).toContain('suspend client.missing(request: MissingRequest): MissingResponse')
    expect(cardOf(rpc, 'missing/swift')).toContain('try await client.missing(_ request: MissingRequest) -> MissingResponse')
    expect(cardOf(rpc, 'open/swift')).toContain('import Rpc')
    expect(cardOf(rpc, 'open/kotlin')).toContain('import demo.*')
  })

  it('have no language in the address when the package has one', () => {
    expect([...kit.cards.keys()]).toContain('open')
    expect([...rpc.cards.keys()]).toContain('open/typescript')
  })

  it('mark what is deprecated, in the form of call that it is of', () => {
    expect(cardOf(kit, 'configure')).toContain('// Deprecated. Use `open` instead.')
    expect(cardOf(kit, 'read')).toContain('// Deprecated. Use `open` instead.\n// Reads a list.')
    expect(row(kit, 'read')?.deprecated).toBeUndefined()
  })

  it('do not repeat an object that names itself', () => {
    expect(cardOf(rpc, 'rpc-message/kotlin').match(/class RpcMessage\(/g)).toHaveLength(1)
  })

  it('show the type when the text says something else, and report it', () => {
    const reference = make([fn('run', { options: object({ mode: { type: { kind: 'union', of: [literal('a'), literal('b')] }, optional: true, description: 'How it runs. Defaults to `c`.' } }) })])
    expect(cardOf(reference, 'run')).toContain('mode?: "a" | "b"')
    expect(reference.report.conflicts).toHaveLength(1)
  })

  it('show what has no text, and report it', () => {
    const reference = make([fn('run', { id: string })])
    expect(cardOf(reference, 'run')).toContain('run(id: string): string')
    expect(reference.report.undescribed).toEqual(['fn:run.id'])
  })
})

describe('a value that can be absent', () => {
  const absent: TypeNode = { kind: 'primitive', name: 'undefined' }
  const maybe: TypeNode = { kind: 'union', of: [absent, string] }

  it('is said in what is returned, and not twice in an optional field', () => {
    const run = fn('run', {}, { signatures: [{ params: [{ name: 'speed', type: maybe, optional: true }], returns: { kind: 'external', name: 'Promise', args: [maybe] } }] })
    expect(cardOf(make([run]), 'run')).toContain('run(speed?: string): Promise<string | undefined>')
  })
})

it('writes the other arguments of a function as the language does', () => {
  const log = fn('log', { '...args': { kind: 'array', items: string } })
  expect(cardOf(make([log]), 'log')).toContain('log(...args: string[]): string')
})

it('has no card for a type that is only a name of the platform', () => {
  const reference = make([fn('run', { data: ref('type:Buffer') }), type('Buffer', { kind: 'external', name: 'Buffer' })])
  expect(cardOf(reference, 'run')).toContain('run(data: Buffer): string')
  expect(cardOf(reference, 'run')).not.toContain('type Buffer')
  expect(reference.types).toEqual([])
})

describe('a shared type', () => {
  const users = (count: number) => Array.from({ length: count }, (_, at) => fn(`use${'abcdefg'[at]}`, { shared: ref('type:Shared') }))
  const shared = type('Shared', object({ id: string }))

  it('is a link when as many functions as the limit use it', () => {
    const reference = make([...users(5), shared])
    expect(cardOf(reference, 'usea')).toContain('[Shared](/made/api/types/shared.md)')
    expect(cardOf(reference, 'usea')).not.toContain('type Shared')
    expect(reference.types[0].types.map(({ name }) => name)).toEqual(['Shared'])
  })

  it('is declared in each card below the limit, and is not in the list', () => {
    const reference = make([...users(4), shared])
    expect(cardOf(reference, 'usea')).toContain('type Shared = {')
    expect(reference.types).toEqual([])
  })

  it('is in the list when no function uses it', () => {
    expect(make([fn('run'), shared]).types[0].types.map(({ name }) => name)).toEqual(['Shared'])
  })

  it('keeps its name when an object inside it has none', () => {
    const control = type('Control', { kind: 'union', of: [string, object(long('tone'))] })
    const reference = make([fn('run'), control, type('Options', object({ control: (control.type as Extract<TypeNode, { kind: 'union' }>).of[1] }))])
    const types = reference.types[0].types
    expect(types.filter(({ name }) => name === 'Control')).toEqual([expect.objectContaining({ invented: false, type: expect.objectContaining({ kind: 'union' }) })])
    expect(cardOf(reference, 'types/control')).toMatch(/^type Control = string \| /m)
  })

  it('has a card of its own, which links to the other shared ones', () => {
    const reference = make([...users(5), type('Shared', object({ other: ref('type:Other') }), { description: 'What is shared. More.' }), type('Other', object({ id: string })), type('SHARED', string)])
    expect(cardOf(reference, 'types/shared')).toContain('type Shared = {\n  other: Other;\n};')
    expect(cardOf(reference, 'types/shared')).toContain('[Other](/made/api/types/other.md)')
    expect(cardOf(reference, 'types')).toContain('- [Shared](/made/api/types/shared.md): What is shared.')
    expect(cardOf(reference, 'types')).not.toContain('type Shared')
    // Two names that give the same address.
    expect(reference.cards.has('types/shared-2')).toBe(true)
  })
})

describe('the split of a long card', () => {
  const chosen = (choice: Choice, of: TypeNode[]): TypeNode => ({ kind: 'union', of, choice })
  const config = chosen({ by: 'engine', values: [['text'], ['image', 'picture'], ['sound']] }, [object(long('text')), object(long('image')), object(long('sound'))])
  const engine: TypeNode = { kind: 'union', of: [literal('text'), literal('image'), literal('picture'), literal('sound')] }

  it('gives a card to each form that a parameter selects', () => {
    const reference = make([fn('open', { options: object({ engine, config }) })])
    expect(filesOf(reference)).toEqual(['open', 'config/text', 'config/image', 'config/sound'])
    expect(cardOf(reference, 'open')).toContain('- `"image"` or `"picture"`: /made/api/config/image.md')
    expect(cardOf(reference, 'open')).not.toContain('image3')
    expect(cardOf(reference, 'config/image')).toContain('image3: string; // The value 3 of image')
    expect(cardOf(reference, 'config/image')).toContain('Part of: [open](/made/api/open.md)')
    expect(reference.report.large).toEqual([])
  })

  it('finds the field that changes, when the whole object is the choice', () => {
    const whole = chosen({ by: 'engine', values: [['text'], ['image'], ['sound']] }, ['text', 'image', 'sound'].map((name) => object({ engine: literal(name), source: { type: string, description: 'Where it is.' }, config: object(long(name)) })))
    const reference = make([fn('open', { options: whole })])
    expect(filesOf(reference)).toEqual(['open', 'config/text', 'config/image', 'config/sound'])
    expect(cardOf(reference, 'open')).toContain('source: string; // Where it is.')
  })

  it('applies again to a part that is long', () => {
    const inner = chosen({ by: 'voice', values: [['low'], ['high']] }, [object(long('low')), object(long('high'))])
    const nested = chosen({ by: 'engine', values: [['text'], ['sound']] }, [object(long('text')), object({ voice: string, extra: inner })])
    const reference = make([fn('open', { options: object({ engine, config: nested }) })])
    expect(filesOf(reference)).toEqual(['open', 'config/text', 'config/sound', 'config/sound/low', 'config/sound/high'])
  })

  it('does not apply below the limit, which is of the contract', () => {
    const symbols = [fn('open', { options: object({ engine, config }) })]
    expect(filesOf(make(symbols, { card: 100_000 }))).toEqual(['open'])
  })

  it('does not apply to the forms of a returned value', () => {
    const reference = make([fn('open', {}, { signatures: [{ params: [], returns: object({ engine, config }) }] })])
    expect(filesOf(reference)).toEqual(['open'])
    expect(reference.report.large.map(({ card }) => card)).toEqual(['open'])
  })

  it('does not apply when one part is almost the whole', () => {
    const uneven = chosen({ by: 'engine', values: [['text'], ['image']] }, [object(long('text', 60)), object({ size: string })])
    const reference = make([fn('open', { options: object({ engine, config: uneven }) })])
    expect(filesOf(reference)).toEqual(['open'])
    expect(reference.report.large).toHaveLength(1)
  })

  it('reports a long card that has no part', () => {
    const reference = make([fn('open', { options: object(long('value', 60)) })])
    expect(filesOf(reference)).toEqual(['open'])
    expect(reference.report.large.map(({ card }) => card)).toEqual(['open'])
  })

  it('gives a card to each method of a long object', () => {
    const methods = ['send', 'stop', 'wait'].map((name) => fn(name, { options: object(long(name)) }, { id: `object:Session.${name}`, kind: 'method', call: `session.${name}` }))
    const session = type('Session', object({ id: string }), { id: 'object:Session', kind: 'object', members: methods.map(({ id }) => id) })
    const reference = make([session, ...methods])
    expect(filesOf(reference)).toEqual(['session', 'session/send', 'session/stop', 'session/wait'])
    expect(cardOf(reference, 'session')).toContain('[send](/made/api/session/send.md)')
    expect(reference.pages).toHaveLength(1)
  })

  it('never gives the name of the choice to another type', () => {
    const open = fn('open', { engine: { kind: 'union', of: [literal('text'), literal('image'), literal('sound')] }, config })
    const other = fn('open', { config: object(long('other')) }).signatures as NonNullable<SurfaceSymbol['signatures']>
    const text = cardOf(make([{ ...open, signatures: [...(open.signatures ?? []), ...other] }]), 'open')
    expect(text).toContain('config: Config)')
    expect(text).not.toMatch(/^type Config = /m)
  })

  it('has the same parts in every language', () => {
    const swift = { ...fn('open', { options: object({ engine, config }) }, { id: 'swift/fn:open', same: 'fn:open' }) }
    const reference = make({ 'js-ts': [fn('open', { options: object({ engine, config: object({ size: string }) }) })], swift: [swift] })
    expect([...reference.cards.keys()]).toContain('config/image/swift')
    expect(reference.pages.find(({ slug }) => slug === 'config/image')?.entries.map(({ client }) => client)).toEqual(['swift'])
  })
})

it('two builds are equal', async () => {
  const again = await fromSource(checkout(), 'rpc')
  expect([...again.cards]).toEqual([...rpc.cards])
  expect(again.index).toEqual(rpc.index)
}, 60_000)
