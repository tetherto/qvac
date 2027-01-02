import { beforeAll, describe, expect, it } from 'vitest'
import { find, partIds } from '../scripts/surface/ids'
import { build, checkout, command, edit, FIXTURES, show, signatures, symbol, temporary, type Built } from './surface-helpers'

let python: Built
beforeAll(async () => {
  python = await build(FIXTURES, 'rpc', 'python')
}, 60_000)
const param = (id: string, name: string) => symbol(python, id).signatures?.[0].params.find((item) => item.name === name)

describe('a client in Python', () => {
  it('has what the package exports, and the functions that it generates', () => {
    expect(python.symbols.filter(({ kind, exported }) => kind === 'fn' && exported).map(({ name }) => name)).toEqual(['describe', 'inspect', 'open', 'read', 'read_stream'])
    expect(signatures(symbol(python, 'python/fn:read_stream'))).toEqual(['(transport: Transport, params: python/type:ReadStreamRequest) => AsyncIterator<python/type:ReadStreamResponse>'])
  })

  it('has a class with its fields, its methods and how to build it', () => {
    const run = symbol(python, 'python/class:Run')
    expect(signatures(run)).toEqual(['(text: string, size?: integer = 2) => python/class:Run'])
    expect(show(run.type)).toBe('{ text: string; size?: integer = 2; done: boolean }')
    expect(symbol(python, 'python/class:Run.stop')).toMatchObject({ call: 'run.stop', description: 'Ends it.' })
  })

  it('reads aliases, defaults, and what the text says of each parameter', () => {
    expect(param('python/fn:open', 'mode')).toMatchObject({ default: "'fast'", type: { kind: 'union' } })
    expect(param('python/fn:open', 'engine')?.description).toBe('`engine` is a name of an engine, or of a plugin.')
  })

  it('describes an open option with the contract, one type for each part, in the names of Python', () => {
    expect(param('python/fn:open', 'config')).toMatchObject({ from: 'contract' })
    expect(partIds(symbol(python, 'python/fn:open'), python.index)).toEqual(['python/fn:open#engine=text', 'python/fn:open#engine=*'])
    expect(find(python.index, 'python/fn:open#engine=text.max_size')?.node).toMatchObject({ description: 'Tokens of context.' })
  })

  it('takes the options that a function passes on', () => {
    expect(signatures(symbol(python, 'python/fn:read'))).toEqual(['(transport: Transport, data: string (base64), page?: integer | null) => (string)[]'])
  })

  it('has how each one is called', () => {
    const form = (id: string) => symbol(python, id).signatures![0]
    expect(form('python/fn:open')).toMatchObject({ async: true, params: [{ name: 'transport' }, { name: 'engine', by: 'name' }, {}, {}, {}, {}] })
    expect(form('python/fn:open').params[0]).not.toHaveProperty('by')
    expect(form('python/fn:read')).not.toHaveProperty('async')
    expect(form('python/fn:read').params[1]).toMatchObject({ name: 'data', by: 'name' })
    expect(form('python/fn:read_stream')).not.toHaveProperty('async')
  })

  it('does not narrow an option that its author describes', async () => {
    const root = checkout()
    const file = 'packages/rpc-python/src/rpc/api.py'
    edit(root, file, '    engine: str,', '    engine: Any,')
    const described = (await build(root, 'rpc', 'python')).index.get('python/fn:open')?.signatures?.[0].params[1]
    expect(described).toMatchObject({ name: 'engine', type: { kind: 'primitive', name: 'unknown' } })
    expect(described).not.toHaveProperty('from')
  })

  it('says what stays open', () => {
    expect(param('python/fn:open', 'logger')?.type).toEqual({ kind: 'primitive', name: 'unknown' })
    expect(param('python/fn:open', 'extra')?.type).toMatchObject({ kind: 'opaque', text: 'Any' })
  })
})

describe('the links to the first entry', () => {
  const same = () => Object.fromEntries(python.symbols.filter(({ kind }) => kind === 'fn').map(({ name, same: equal }) => [name, equal]))

  it('come from the method of the contract, and not from a function that gives access to all', () => {
    expect(same()).toMatchObject({ open: 'fn:open', read: 'fn:read', read_stream: 'fn:read' })
  })

  it('are not made when the method and the name disagree', () => {
    expect(same()).toMatchObject({ describe: undefined, inspect: 'fn:inspect' })
    expect(python.notes.map(({ id, message }) => `${id} ${message}`)).toEqual([
      'python/fn:describe is not linked: by its method it can be fn:inspect, and by its name fn:describe. Declare it in `links`',
    ])
  })

  it('are the ones that a person declares', async () => {
    const root = checkout()
    edit(root, 'versions/rpc.json', '"client": "python",', '"client": "python", "links": { "python/fn:describe": "fn:inspect" },')
    const built = await build(root, 'rpc', 'python')
    expect(symbol(built, 'python/fn:describe').same).toBe('fn:inspect')
  })

  it('stop the build when they name something that is not there', async () => {
    const root = checkout()
    edit(root, 'versions/rpc.json', '"client": "python",', '"client": "python", "links": { "python/fn:describe": "fn:nope" },')
    expect(await command(root, temporary(), '--package', 'rpc', '--entry', 'python')).toMatchObject({ code: 2, stderr: expect.stringContaining('"fn:nope", which the first entry does not have') })
  })
})
