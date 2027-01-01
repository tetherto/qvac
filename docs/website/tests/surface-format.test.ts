import { describe, expect, it } from 'vitest'
import { diff } from '../scripts/surface/diff'
import { hashAt, withHashes } from '../scripts/surface/hash'
import { find, indexOf, partIds } from '../scripts/surface/ids'
import { primitive, surfaceSchema, type Field, type SurfaceSymbol, type TypeNode } from '../scripts/surface/ir'

const text = primitive('string')
const number = primitive('number')
const field = (name: string, type: TypeNode = text, more: Partial<Field> = {}): Field => ({ name, type, optional: false, ...more })
const object = (...fields: Field[]): TypeNode => ({ kind: 'object', fields })
const ref = (id: string): TypeNode => ({ kind: 'ref', id })

/** A function `load(options)` with a choice, a shared type that contains itself, and a returned object. */
function build(): SurfaceSymbol[] {
  return [
    {
      id: 'fn:load',
      kind: 'fn',
      name: 'load',
      exported: true,
      description: 'Loads a model.',
      signatures: [
        {
          params: [
            field('options', {
              kind: 'union',
              choice: { by: 'engine', values: [['llm', 'chat'], ['ocr']] },
              of: [
                object(
                  field('engine', { kind: 'union', of: [{ kind: 'literal', value: 'llm' }, { kind: 'literal', value: 'chat' }] }),
                  field('source', ref('type:Source')),
                  field('config', object(field('size', number, { optional: true, default: '8' }))),
                ),
                object(field('engine', { kind: 'literal', value: 'ocr' }), field('source', ref('type:Source'))),
              ],
            }),
          ],
          returns: { kind: 'external', name: 'Promise', args: [object(field('id'))] },
        },
      ],
      source: { file: 'a.ts', line: 1 },
    },
    {
      id: 'type:Source',
      kind: 'type',
      name: 'Source',
      exported: true,
      type: object(field('url'), field('parent', ref('type:Source'), { optional: true })),
    },
    { id: 'endpoint:GET /v1/a.json', kind: 'endpoint', name: 'GET /v1/a.json', exported: true },
    {
      id: 'command:serve',
      kind: 'command',
      name: 'serve',
      exported: true,
      signatures: [{ params: [{ ...field('port', number), in: 'option', flags: '-p, --port <number>' }], returns: primitive('void') }],
    },
  ]
}

const index = (symbols: SurfaceSymbol[]) => indexOf({ symbols })
const load = (symbols: SurfaceSymbol[]) => symbols[0].signatures![0]
const parts = (symbols: SurfaceSymbol[]) => (load(symbols).params[0].type as Extract<TypeNode, { kind: 'union' }>).of as Extract<TypeNode, { kind: 'object' }>[]
const source = (symbols: SurfaceSymbol[]) => symbols[1].type as Extract<TypeNode, { kind: 'object' }>

describe('the ids', () => {
  const symbols = index(build())

  it.each([
    ['fn:load', { name: 'load' }],
    ['fn:load.options', { name: 'options' }],
    ['fn:load.options.source.url', { name: 'url' }],
    ['fn:load.options.source.parent.parent.url', { name: 'url' }],
    ['fn:load#engine=ocr', { kind: 'object' }],
    ['fn:load#engine=chat.config.size', { name: 'size' }],
    ['fn:load#engine=llm|chat.config.size', { name: 'size' }],
    ['endpoint:GET /v1/a.json', { name: 'GET /v1/a.json' }],
    ['command:serve#--port', { name: 'port' }],
  ])('finds %s', (id, node) => {
    expect(find(symbols, id)?.node).toMatchObject(node)
  })

  it.each(['fn:nope', 'fn:load.nope', 'fn:load#engine=nope', 'fn:load#engine=ocr.config'])('does not find %s', (id) => {
    expect(find(symbols, id)).toBeNull()
  })

  it('lists the parts of a choice', () => {
    expect(partIds(build()[0], symbols)).toEqual(['fn:load#engine=llm|chat', 'fn:load#engine=ocr'])
  })
})

describe('the format', () => {
  const surface = (symbols: SurfaceSymbol[]) => ({ format: 1, package: '@qvac/demo', entry: 'js', adapter: 'typescript', symbols, notes: [] })

  it('accepts a complete surface', () => {
    expect(surfaceSchema.safeParse(surface(withHashes(build()))).error).toBeUndefined()
  })

  it('rejects an id that is defined twice', () => {
    const [first] = build()
    expect(surfaceSchema.safeParse(surface([first, first])).error?.issues[0].message).toContain('defined twice')
  })
})

/** Changes one fact, and compares. */
function change(edit: (symbols: SurfaceSymbol[]) => void, id = 'fn:load') {
  const [before, after] = [build(), build()]
  edit(after)
  const hash = (symbols: SurfaceSymbol[]) => withHashes(symbols).find((symbol) => symbol.id === id)?.hash
  return {
    changes: diff({ symbols: before }, { symbols: after }).map(({ id: at, class: kind }) => [at, kind]),
    own: hash(before)?.own !== hash(after)?.own,
    full: hash(before)?.full !== hash(after)?.full,
  }
}

describe('a public fact that changes', () => {
  it.each<[string, (symbols: SurfaceSymbol[]) => void, [string, string][]]>([
    ['a new optional parameter', (s) => load(s).params.push(field('signal', text, { optional: true })), [['fn:load.signal', 'additive']]],
    ['a new required parameter', (s) => load(s).params.push(field('signal')), [['fn:load.signal', 'breaking']]],
    ['a parameter that left', (s) => load(s).params.pop(), [['fn:load.options', 'breaking']]],
    ['a description', (s) => void (s[0].description = 'Loads one model.'), [['fn:load', 'doc-only']]],
    ['a deprecation', (s) => void (s[0].deprecated = { message: 'Use open().' }), [['fn:load', 'doc-only']]],
    ['a default', (s) => void ((parts(s)[0].fields[2].type as typeof s[1]['type'] & { fields: Field[] }).fields[0].default = '16'), [['fn:load.options#engine=llm.config.size', 'default'], ['fn:load.options#engine=chat.config.size', 'default']]],
    ['a type', (s) => void (parts(s)[1].fields[1].type = number), [['fn:load.options#engine=ocr.source', 'breaking']]],
    ['a function that is now waited for', (s) => void (load(s).async = true), [['fn:load', 'breaking']]],
    ['a function that can now fail', (s) => void (load(s).throws = true), [['fn:load', 'breaking']]],
    ['a parameter that now needs its name', (s) => void (load(s).params[0].by = 'name'), [['fn:load.options', 'breaking']]],
    ['the class that a reader writes', (s) => void (parts(s)[1].fields[1].type.written = { name: 'Source' }), [['fn:load.options#engine=ocr.source', 'breaking']]],
    ['a part that left', (s) => void (parts(s).pop(), (load(s).params[0].type as { choice: { values: unknown[] } }).choice.values.pop()), [['fn:load.options#engine=ocr', 'breaking']]],
    ['a returned field that is new', (s) => void (load(s).returns as { args: { fields: Field[] }[] }).args[0].fields.push(field('size')), [['fn:load.returns.size', 'additive']]],
    ['a returned field that left', (s) => void (load(s).returns as { args: { fields: Field[] }[] }).args[0].fields.pop(), [['fn:load.returns.id', 'breaking']]],
  ])('%s changes the hash, with its class', (_, edit, expected) => {
    const result = change(edit)
    expect(result.changes.sort()).toEqual(expected.sort())
    expect(result).toMatchObject({ own: true, full: true })
  })

  it('a field of a shared type changes only the full hash of who reaches it', () => {
    const result = change((symbols) => void source(symbols).fields.push(field('branch', text, { optional: true })))
    expect(result).toEqual({ changes: [['type:Source.branch', 'additive']], own: false, full: true })
  })

  it('a field of a type that the reader writes, now required, is breaking', () => {
    expect(change((symbols) => void source(symbols).fields.push(field('branch'))).changes).toEqual([['type:Source.branch', 'breaking']])
  })

  it('a symbol that appears or leaves', () => {
    expect(change((symbols) => void symbols.pop()).changes).toEqual([['command:serve', 'breaking']])
    expect(diff({ symbols: [] }, { symbols: build().slice(1, 2) })).toMatchObject([{ id: 'type:Source', class: 'additive' }])
  })
})

describe('what is not a public fact', () => {
  it.each<[string, (symbols: SurfaceSymbol[]) => void]>([
    ['another place in the source', (s) => void (s[0].source = { file: 'b.ts', line: 90 })],
    ['the spaces of a description', (s) => void (s[0].description = 'Loads  a\n model.')],
    ['the order of the fields', (s) => void source(s).fields.reverse()],
  ])('%s changes no hash', (_, edit) => {
    expect(change(edit)).toEqual({ changes: [], own: false, full: false })
  })
})

it('gives a hash to a parameter and to a part, and not only to the symbol', () => {
  const [before, after] = [build(), build()]
  parts(after)[1].fields[1].description = 'Where it is.'
  const at = (symbols: SurfaceSymbol[], id: string) => hashAt(index(symbols), id)
  expect(at(after, 'fn:load#engine=ocr')).not.toEqual(at(before, 'fn:load#engine=ocr'))
  expect(at(after, 'fn:load#engine=llm')).toEqual(at(before, 'fn:load#engine=llm'))
  expect(at(after, 'fn:nope')).toBeNull()
})
