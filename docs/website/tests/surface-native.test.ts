import { beforeAll, describe, expect, it } from 'vitest'
import { find, partIds } from '../scripts/surface/ids'
import type { TypeNode } from '../scripts/surface/ir'
import { build, checkout, command, edit, FIXTURES, show, signatures, symbol, temporary, type Built } from './surface-helpers'

let kotlin: Built
let swift: Built
beforeAll(async () => {
  ;[kotlin, swift] = await Promise.all([build(FIXTURES, 'rpc', 'kotlin'), build(FIXTURES, 'rpc', 'swift')])
}, 60_000)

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
      'class:RpcClient', 'class:RpcClient.describe', 'class:RpcClient.missing', 'class:RpcClient.readStream', 'class:RpcClient.run', 'class:RpcEngines', 'class:RpcEngines.each', 'class:RpcEngines.open', 'class:RpcEngines.start', 'class:RpcLink', 'class:RpcLink.send', 'type:RpcEvent', 'type:RpcMessage',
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

/** The names of the types and the cases that a value of a type is written with, by the path to it. */
function names(type: TypeNode, { index }: Built, at = 'request'): Record<string, string> {
  const own = [...(type.written?.cases ?? []), ...(type.written?.name ? [type.written.name] : [])].join(' > ')
  const inside =
    type.kind === 'object' ? type.fields.map((field) => names(field.type, { index } as Built, `${at}.${field.name}`))
    : type.kind === 'union' ? type.of.map((part, number) => names(part, { index } as Built, `${at}[${number}]`))
    : type.kind === 'array' ? [names(type.items, { index } as Built, `${at}[]`)]
    : []
  return Object.assign(own ? { [at]: own } : {}, ...inside)
}

describe('how a reader writes a call', () => {
  it('has the classes that the client generates, and the cases around them', () => {
    expect(names(symbol(kotlin, 'kotlin/type:OpenRequest').type!, kotlin)).toEqual({
      request: 'OpenRequest',
      'request[0]': 'OpenRequest.ByEngine > OpenEngine',
      'request[0][0]': 'OpenEngine.Text > OpenText',
      'request[0][0].config': 'OpenTextConfig',
      'request[0][0].config.maxSize': 'Long',
      'request[0][1]': 'OpenEngine.Other > OpenOther',
      'request[0][1].config': 'JsonObject',
      'request[1]': 'OpenRequest.ById > OpenById',
    })
    expect(names(symbol(swift, 'swift/type:OpenRequest').type!, swift)).toMatchObject({ 'request[0][0]': 'OpenEngine.text > OpenText', 'request[1]': 'OpenRequest.byId > OpenById' })
    expect(names(symbol(kotlin, 'kotlin/type:DescribeResponse').type!, kotlin)).toMatchObject({ 'request.b[0]': 'DescribeResponseB.ONE', 'request.b[1]': 'DescribeResponseB.TWO' })
  })

  it('does not give these names to an option that takes any object', () => {
    const config = symbol(kotlin, 'kotlin/class:RpcEngines.open').signatures![0].params[1]
    expect(names(config.type, kotlin)).toEqual({})
  })

  it('does not say of an option what only one of its parts says', async () => {
    const root = checkout()
    edit(root, 'packages/rpc/schema.json', '"const": "text"', '"const": "text", "description": "The engine for text."')
    const { index } = await build(root, 'rpc', 'kotlin')
    expect(index.get('kotlin/class:RpcEngines.open')?.signatures?.[0].params[0]).not.toHaveProperty('description')
  })

  it('has the words of the language: to wait, and to say that it can fail', () => {
    const first = (built: Built, id: string) => symbol(built, id).signatures![0]
    expect(first(kotlin, 'kotlin/class:RpcEngines.open')).toMatchObject({ async: true })
    expect(first(kotlin, 'kotlin/class:RpcEngines.start')).not.toHaveProperty('async')
    expect(first(kotlin, 'kotlin/class:RpcEngines.start').params[0].type).toMatchObject({ signatures: [{ async: true }] })
    expect(first(kotlin, 'kotlin/class:RpcClient.missing')).toMatchObject({ async: true })
    expect(first(swift, 'swift/class:RpcEngines.open')).toMatchObject({ async: true, throws: true, params: [{ name: 'engine', by: 'position' }, { name: 'with' }] })
    expect(first(swift, 'swift/class:RpcEngines.open').params[1]).not.toHaveProperty('by')
    expect(first(swift, 'swift/class:RpcEngines.start')).not.toHaveProperty('async')
    expect(first(swift, 'swift/class:RpcEngines.each').params[0].type).toMatchObject({ signatures: [{ async: true, throws: true, params: [{ type: { name: 'integer' } }, { type: { name: 'string' } }] }] })
    expect(symbol(swift, 'swift/class:RpcEngines').type).toMatchObject({ fields: [{ name: 'last', async: true, throws: true }] })
  })

  it('keeps the number that the language asks for', () => {
    expect(symbol(kotlin, 'kotlin/class:RpcEngines.start').signatures![0].returns).toMatchObject({ args: [{ index: { value: { items: { name: 'integer', written: { name: 'Long' } } } } }] })
  })
})

describe('what is not read', () => {
  it.each([
    ['kotlin', 'packages/rpc-kotlin/src/commonMain/kotlin/demo/RpcClient.kt', '/** Starts here. */', 'fun interface Lost { fun call(): Int }\n\n/** Starts here. */', 'fun interface Lost'],
    ['kotlin', 'packages/rpc-kotlin/src/commonMain/kotlin/demo/RpcClient.kt', '/** Starts here. */', 'context(Scope)\nfun lost(): Int = 1\n\n/** Starts here. */', 'context(Scope)'],
    ['swift', 'packages/rpc-swift/Sources/Rpc/RpcClient.swift', '  func secret() {}', '  public subscript(at: Int) -> Int { 1 }', 'public subscript(at: Int)'],
  ])('is reported, with its place: %s', async (entry, file, from, to, text) => {
    const root = checkout()
    edit(root, file, from, to)
    const { notes } = await build(root, 'rpc', entry)
    expect(notes).toContainEqual(expect.objectContaining({ kind: 'syntax', message: expect.stringContaining(text), source: expect.objectContaining({ file }) }))
  })

  it('has the differences between the contract and what the client generates', async () => {
    const root = checkout()
    edit(root, 'packages/rpc-kotlin/generated/Types.kt', 'data class DescribeRequest(val name: String)', 'data class DescribeRequest(val title: String)')
    edit(root, 'packages/rpc-kotlin/generated/Types.kt', 'suspend fun RpcCaller.`missing`', 'suspend fun RpcCaller.`other`')
    const { notes } = await build(root, 'rpc', 'kotlin')
    const messages = notes.filter(({ kind }) => kind === 'generated').map(({ message }) => message)
    expect(messages).toContain('has `name` in the contract, and `DescribeRequest` does not')
    expect(messages).toContain('has no function for the method `missing` of the contract')
  })

  it.each(['kotlin', 'swift'])('stops the build when the generator did not run: %s', async (entry) => {
    const root = checkout()
    edit(root, 'versions/rpc.json', entry === 'kotlin' ? '"packages/rpc-kotlin/generated"' : '"packages/rpc-swift/Sources/Rpc/Generated"', '"packages/nope"')
    expect(await command(root, temporary(), '--package', 'rpc', '--entry', entry)).toMatchObject({ code: 2, stderr: expect.stringContaining('what `prepare` of the entry') })
  })
})

describe('the class that a reader starts from', () => {
  it.each(['kotlin#RpcClient', 'swift/Sources#RpcClient'])('has to be in the sources: %s', async (entry) => {
    const root = checkout()
    edit(root, 'versions/rpc.json', `packages/rpc-${entry}`, `packages/rpc-${entry.split('#')[0]}#Nope`)
    expect(await command(root, temporary(), '--package', 'rpc', '--entry', entry.split(/[/#]/)[0])).toMatchObject({ code: 2, stderr: expect.stringContaining('declares no class Nope') })
  })
})
