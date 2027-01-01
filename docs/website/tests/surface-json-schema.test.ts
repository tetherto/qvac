import { beforeAll, describe, expect, it } from 'vitest'
import { find, partIds } from '../scripts/surface/ids'
import { build, command, checkout, edit, FIXTURES, show, signatures, symbol, temporary, type Built } from './surface-helpers'

let rpc: Built
beforeAll(async () => {
  rpc = await build(FIXTURES, 'rpc', 'contract')
})

describe('a contract in JSON Schema', () => {
  it('has one symbol for each method, with the form of its answer', () => {
    expect(signatures(symbol(rpc, 'contract/method:readStream'))).toEqual(['(request: { data: string (base64); old?: never; page?: integer | null }) => Stream<[string, number]>'])
    expect(signatures(symbol(rpc, 'contract/method:describe'))).toEqual(['(request: { name: string }) => Reply<{ a: string; b?: 1 | 2 }>'])
  })

  it('marks the choice of a request, with a part for any other value, and not the one of an answer', () => {
    const open = symbol(rpc, 'contract/method:open')
    expect(partIds(open, rpc.index)).toEqual(['contract/method:open#engine=text', 'contract/method:open#engine=*'])
    expect(find(rpc.index, 'contract/method:open#engine=text.config.maxSize')?.node).toMatchObject({ default: '512', description: 'Tokens of context.' })
    expect(show(open.signatures?.[0].returns)).toBe('Reply<{ kind: "a" } | { kind: "b" }>')
  })

  it('ends a schema that contains itself in a reference', () => {
    expect(show(symbol(rpc, 'contract/type:Node').type)).toBe('{ next?: contract/type:Node }')
  })

  it('marks what the contract does not define', () => {
    expect(signatures(symbol(rpc, 'contract/method:missing'))[0]).toMatch(/^\(request: \?schema\.json#\/\$defs\/nope\)/)
  })

  it('stops with 2, and says what to run, when its files were not written', async () => {
    const root = checkout()
    edit(root, 'versions/rpc.json', 'manifest.json', 'contract.json')
    expect(await command(root, temporary(), '--package', 'rpc', '--entry', 'contract')).toMatchObject({ code: 2, stderr: expect.stringContaining('packages/rpc/contract.json does not exist') })
  })
})
