/**
 * Reads the public names of a package of Python, from its syntax. A package can
 * generate modules from its contract, and they are not in the repository: what
 * it exports of them is described with the contract.
 */
import { existsSync } from 'node:fs'
import * as path from 'node:path'
import { ask } from '../child'
import { Client } from '../client'
import { symbolId } from '../ids'
import { type Field, type Signature, type Source as Place, type SurfaceSymbol, type TypeNode } from '../ir'
import { deprecation, SurfaceError, target, type Input, type Output } from './adapter'

interface Base {
  name: string
  exported: boolean
  description?: string | null
  deprecated?: string | null
  source: Place
}
interface Function extends Base {
  kind: 'function'
  signature: Signature
  /** The parameter that takes the options without a name. */
  rest?: string | null
  uses: string[][]
}
interface Class extends Base {
  kind: 'class'
  bases: string[]
  fields: Field[]
  methods: Function[]
  construct?: Function | null
  /** The fields that are the parameters of its constructor, when it declares none. */
  data?: string[] | null
}
interface Value extends Base {
  kind: 'const' | 'type'
  type: TypeNode
}
interface Answer {
  items: (Function | Class | Value)[]
  missing: string[]
  /** The modules that are not in the repository and that the package exports whole. */
  stars: string[]
  /** The names that the package takes out of them. */
  gone: string[]
  files: string[]
}

const KEYWORDS = new Set(
  'and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield'.split(' '),
)
/** The name of a field or a function of the contract. A keyword takes a `_`. */
function snake(name: string): string {
  const own = name.replace(/([^_])([A-Z][a-z]+)/g, '$1_$2').replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()
  return KEYWORDS.has(own) ? `${own}_` : own
}
const any: TypeNode = { kind: 'external', name: 'Any' }
const ERROR = /(Error|Exception|Warning)$/

export function python({ root, entry, prefix, contract }: Input): Output {
  const { file } = target(entry.entry)
  const full = path.join(root, file)
  if (!existsSync(full)) throw new SurfaceError(`${file} does not exist`)
  const answer = ask<Answer>({ script: 'python-read.py', with: 'python3', cwd: path.dirname(full), input: { file: full }, what: `the package of ${file}` })

  const client = new Client(prefix, contract, { field: snake, open: new Set(['Any', 'object']) })
  const near = (place: Place): Place => ({ ...place, file: path.relative(root, place.file).split(path.sep).join('/') })
  const idOf = (item: Class | Function | Value) => symbolId(prefix, item.kind === 'function' ? 'fn' : item.kind, item.name)
  for (const item of answer.items) if (item.kind === 'class') client.declared.set(item.name, idOf(item))

  const facts = (item: Base) => ({
    exported: item.exported,
    ...(item.description && { description: item.description }),
    ...(typeof item.deprecated === 'string' && { deprecated: deprecation(item.deprecated) }),
    source: near(item.source),
  })
  const callable = (item: Function, symbol: SurfaceSymbol): SurfaceSymbol => {
    const calls = client.calls(item.uses)
    symbol.signatures = [client.signature(item.signature)]
    if (calls.length > 0) symbol.calls = calls
    client.fill(symbol, item.rest ?? undefined)
    return symbol
  }

  for (const item of answer.items) {
    const id = idOf(item)
    if (item.kind === 'function') client.add(callable(item, { id, kind: 'fn', name: item.name, call: item.name, ...facts(item) }))
    else if (item.kind !== 'class') client.add({ id, kind: item.kind, name: item.name, ...facts(item), type: client.resolve(item.type) })
    else {
      const fields = item.fields.map((field) => ({ ...field, type: client.resolve(field.type) }))
      const construct = item.construct?.signature ?? (item.data ? { params: item.fields.filter(({ name }) => item.data?.includes(name)), returns: any } : undefined)
      const symbol: SurfaceSymbol = { id, kind: 'class', name: item.name, call: item.name, ...facts(item) }
      client.add(symbol)
      // The reader receives an error, and does not build it.
      if (construct && !ERROR.test(item.name)) symbol.signatures = [{ ...client.signature({ ...construct, returns: { kind: 'external', name: item.name } }) }]
      const also = item.bases.filter((base) => /^\w+$/.test(base) && !['object', 'BaseModel', 'Enum', 'Protocol'].includes(base)).map((base) => client.resolve({ kind: 'external', name: base }))
      symbol.type = { kind: 'object', fields, ...(also.length > 0 && { also }) }
      if (item.methods.length === 0) continue
      symbol.members = item.methods.map((method) => `${id}.${method.name}`)
      for (const method of item.methods) {
        client.add(callable(method, { id: `${id}.${method.name}`, kind: 'method', name: method.name, call: `${snake(item.name)}.${method.name}`, ...facts({ ...method, exported: item.exported }) }))
      }
    }
  }

  // The functions that the package generates, one for each method of the contract.
  const own = new Set([...answer.items.map(({ name }) => name), ...answer.gone])
  if (answer.stars.length > 0) {
    for (const { name, callShape, progress } of contract?.methods ?? []) {
      const forms = [{ name: snake(name), progress: false }, ...(progress ? [{ name: `${snake(name)}_with_progress`, progress: true }] : [])]
      for (const form of forms.filter((item) => !own.has(item.name))) {
        const symbol: SurfaceSymbol = { id: symbolId(prefix, 'fn', form.name), kind: 'fn', name: form.name, exported: true, call: form.name, calls: [name] }
        symbol.signatures = [generated(client, name, callShape, form.progress ? progress?.responseSchema : undefined)]
        client.add(symbol)
      }
    }
  }
  return { symbols: [...client.symbols.values()], notes: [], files: answer.files.map((item) => near({ file: item, line: 1 }).file) }
}

const pascal = (name: string) => name.split(/[:\-_]/).map((part) => part.slice(0, 1).toUpperCase() + part.slice(1)).join('')

/** The form of a generated function: the transport, the request, and what a duplex call sends after it. */
function generated(client: Client, method: string, callShape: string, progress?: string): Signature {
  const named = (name: string): TypeNode => client.resolve({ kind: 'external', name })
  const answer = named(`${pascal(method)}Response`)
  const event = progress && named(`${pascal(progress.split('/').pop()!.replace(/\.response$/, ''))}Response`)
  return {
    params: [
      { name: 'transport', type: named('Transport'), optional: false },
      { name: 'params', type: named(`${pascal(method)}Request`), optional: false },
      ...(callShape === 'duplex' ? [{ name: 'up', type: { kind: 'external' as const, name: 'AsyncIterable', args: [{ kind: 'external' as const, name: 'bytes' }] }, optional: false }] : []),
    ],
    returns: event
      ? { kind: 'external', name: 'AsyncIterator', args: [{ kind: 'union', of: [event, answer] }] }
      : callShape === 'request-reply'
        ? answer
        : { kind: 'external', name: 'AsyncIterator', args: [answer] },
    ...(!event && callShape === 'request-reply' && { async: true }),
  }
}
