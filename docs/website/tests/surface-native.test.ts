import { beforeAll, describe, expect, it } from 'vitest'
import { find, partIds } from '../scripts/surface/ids'
import { build, checkout, command, edit, FIXTURES, show, signatures, symbol, temporary, type Built } from './surface-helpers'

let kotlin: Built
let swift: Built
beforeAll(async () => {
  ;[kotlin, swift] = await Promise.all([build(FIXTURES, 'rpc', 'kotlin'), build(FIXTURES, 'rpc', 'swift')])
})

const own = ({ symbols }: Built) => symbols.filter(({ id }) => !/type:(Open|Read|Describe|Node)/.test(id)).map(({ id }) => id.split('/')[1])

describe('a client in Kotlin', () => {
  it('has what the published modules declare as public, and the methods with no written form', () => {
    expect(own(kotlin)).toEqual([
      'class:RpcClient', 'class:RpcClient.close', 'class:RpcClient.describe', 'class:RpcClient.missing', 'class:RpcClient.readStream', 'class:RpcEngines', 'class:RpcEngines.open', 'class:RpcEngines.reopen', 'class:RpcEngines.start',
      'class:RpcEvent.End', 'class:RpcEvent.Text', 'class:RpcFailure', 'class:RpcLink', 'class:RpcLink.send', 'class:RpcMessage', 'class:RpcMessage.user', 'type:RpcCaller', 'type:RpcEvent', 'type:RpcMode',
    ])
    expect(signatures(symbol(kotlin, 'kotlin/class:RpcClient.readStream'))).toEqual(['(request: kotlin/type:ReadStreamRequest) => Flow<kotlin/type:ReadStreamResponse>'])
  })

  it('has each form of a function, called from where a reader starts', () => {
    const open = symbol(kotlin, 'kotlin/class:RpcEngines.open')
    expect(open).toMatchObject({ call: 'client.engines.open', calls: ['open'], same: 'fn:open', description: 'Opens an engine, see `OpenRequest`.', throws: [{ type: 'RpcFailure', description: 'when it does not open.' }] })
    expect(open.signatures).toHaveLength(2)
    expect(open.signatures?.[0]).toMatchObject({ returnsDescription: 'the id.' })
    expect(open.signatures?.[0].params.map(({ name, optional }) => [name, optional])).toEqual([['engine', false], ['config', true], ['tags', true]])
    expect(open.signatures?.[0].params[1]).toMatchObject({ description: 'options of the engine, one by one.', from: 'contract' })
  })

  it('describes an open option with the contract', () => {
    expect(partIds(symbol(kotlin, 'kotlin/class:RpcEngines.open'), kotlin.index)).toContain('kotlin/class:RpcEngines.open#engine=text')
    expect(find(kotlin.index, 'kotlin/class:RpcEngines.open#engine=text.maxSize')?.node).toMatchObject({ description: 'Tokens of context.' })
  })

  it('reads the types of the language', () => {
    expect(signatures(symbol(kotlin, 'kotlin/class:RpcEngines.reopen'))).toEqual(['(engine: string) => string'])
    expect(signatures(symbol(kotlin, 'kotlin/class:RpcEngines.start'))).toEqual(['(onEnd?: (value: integer) => void = {}) => Flow<{ [string]: (integer)[] }>'])
    expect(symbol(kotlin, 'kotlin/class:RpcEngines.start').deprecated).toMatchObject({ replacement: 'open' })
    expect(show(symbol(kotlin, 'kotlin/type:RpcEvent').type)).toBe('kotlin/class:RpcEvent.Text | kotlin/class:RpcEvent.End')
    expect(show(symbol(kotlin, 'kotlin/type:RpcMode').type)).toBe('"FAST" | "SAFE"')
    expect(signatures(symbol(kotlin, 'kotlin/class:RpcMessage.user'))).toEqual(['(text: string) => kotlin/class:RpcMessage'])
    expect(signatures(symbol(kotlin, 'kotlin/class:RpcClient'))).toEqual(['(link: kotlin/class:RpcLink, name?: string = "main") => kotlin/class:RpcClient'])
  })
})

describe('a client in Swift', () => {
  it('has what is public, and the methods with no written form', () => {
    expect(own(swift)).toEqual([
      'class:RpcClient', 'class:RpcClient.describe', 'class:RpcClient.missing', 'class:RpcClient.readStream', 'class:RpcClient.run', 'class:RpcEngines', 'class:RpcEngines.open', 'class:RpcEngines.start', 'class:RpcLink', 'class:RpcLink.send', 'type:RpcEvent', 'type:RpcMessage',
    ])
    expect(swift.notes.filter(({ kind }) => kind === 'syntax')).toEqual([])
  })

  it('has each form of a function, with the names that a reader writes', () => {
    const open = symbol(swift, 'swift/class:RpcEngines.open')
    expect(open).toMatchObject({ call: 'client.engines.open', calls: ['open'], same: 'fn:open', description: 'Opens an engine, see `OpenRequest`.', throws: [{ description: 'when it does not open.' }] })
    expect(open.signatures?.[0].params.map(({ name, optional }) => [name, optional])).toEqual([['engine', false], ['with', true]])
    expect(open.signatures?.[0].params[1]).toMatchObject({ description: 'options of the engine, one by one.', from: 'contract' })
    expect(signatures(open)[1]).toBe('(request: swift/type:OpenRequest) => string')
  })

  it('reads the types of the language', () => {
    expect(signatures(symbol(swift, 'swift/class:RpcEngines.start'))).toEqual(['(onEnd?: (value: integer) => void | null) => AsyncStream<{ [string]: (integer)[] }>'])
    expect(show(symbol(swift, 'swift/type:RpcEvent').type)).toBe('{ text: string } | { part: { index: integer; last: boolean } } | "end"')
    expect(show(symbol(swift, 'swift/type:RpcMessage').type)).toBe('{ role: string; empty: swift/type:RpcMessage }')
  })
})

describe('the class that a reader starts from', () => {
  it.each(['kotlin#RpcClient', 'swift/Sources#RpcClient'])('has to be in the sources: %s', async (entry) => {
    const root = checkout()
    edit(root, 'versions/rpc.json', `packages/rpc-${entry}`, `packages/rpc-${entry.split('#')[0]}#Nope`)
    expect(await command(root, temporary(), '--package', 'rpc', '--entry', entry.split(/[/#]/)[0])).toMatchObject({ code: 2, stderr: expect.stringContaining('declares no class Nope') })
  })
})
