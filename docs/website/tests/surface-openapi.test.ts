import { beforeAll, describe, expect, it } from 'vitest'
import { find } from '../scripts/surface/ids'
import { build, checkout, command, edit, signatures, symbol, temporary, type Built } from './surface-helpers'

let http: Built
beforeAll(async () => {
  http = await build(checkout(), 'tool', 'http')
})

describe('an HTTP API', () => {
  it('has each endpoint, with what goes in the path, in the query and in the body', () => {
    const get = symbol(http, 'http/endpoint:GET /items/{id}')
    expect(get).toMatchObject({ call: 'GET /items/{id}', description: 'Read an item', group: 'Items' })
    expect(get.signatures?.[0].params.map(({ name, in: place, optional }) => [name, place, optional])).toEqual([
      ['id', 'path', false],
      ['full', 'query', true],
    ])
    expect(find(http.index, 'http/endpoint:GET /items/{id}.id')?.node).toMatchObject({ description: 'The item.' })
  })

  it('has the body once when its formats carry the same', () => {
    const post = symbol(http, 'http/endpoint:POST /items')
    expect(signatures(post)).toEqual(['(body: { file: string; size?: integer = 2 }) => Response'])
    expect(post.signatures?.[0].params[0]).toMatchObject({ in: 'body', media: ['application/json', 'multipart/form-data'] })
  })

  it('has the answers, with the types that the document names', () => {
    expect(symbol(http, 'http/endpoint:GET /items/{id}').responses).toEqual([
      { status: '200', description: 'The item', type: { kind: 'ref', id: 'http/type:Item' }, media: ['application/json'] },
      { status: '404', description: 'No such item' },
    ])
  })

  it('says which endpoints do not describe their answer', () => {
    expect(http.notes.map(({ id, message }) => `${id} ${message}`)).toEqual([
      'http/endpoint:GET /stream declares no answer of success',
      'http/endpoint:POST /items does not describe its answer',
    ])
  })

  it('stops with 2 when the module has no such function', async () => {
    const root = checkout()
    edit(root, 'versions/tool.json', '#renderSpec', '#nope')
    expect(await command(root, temporary(), '--package', 'tool', '--entry', 'http')).toMatchObject({ code: 2, stderr: expect.stringContaining('exports no function nope') })
  })
})
