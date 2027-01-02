import { indexOf } from '../scripts/surface/ids'
import type { Surface, SurfaceSymbol, TypeNode } from '../scripts/surface/ir'
import { buildReference, type Input, type Reference } from '../scripts/reference/build'
import { command, temporary } from './surface-helpers'
import { readFileSync } from 'node:fs'
import * as path from 'node:path'

export const string: TypeNode = { kind: 'primitive', name: 'string' }
export const ref = (id: string): TypeNode => ({ kind: 'ref', id })
export const literal = (value: string): TypeNode => ({ kind: 'literal', value })

type Fields = Record<string, TypeNode | { type: TypeNode; description?: string; optional?: boolean; default?: string }>
const fieldsOf = (fields: Fields) => Object.entries(fields).map(([name, value]) => ('kind' in value ? { name, type: value, optional: false } : { name, optional: false, ...value }))
export const object = (fields: Fields): TypeNode => ({ kind: 'object', fields: fieldsOf(fields) })

export const fn = (name: string, params: Fields = {}, more: Partial<SurfaceSymbol> = {}): SurfaceSymbol => ({
  id: `fn:${name}`, kind: 'fn', name, call: name, exported: true, description: `Does ${name}.`, signatures: [{ params: fieldsOf(params), returns: string }], ...more,
})
export const type = (name: string, node: TypeNode, more: Partial<SurfaceSymbol> = {}): SurfaceSymbol => ({ id: `type:${name}`, kind: 'type', name, exported: true, type: node, ...more })

/** As many fields as a card needs to be long, each one with a text. */
export const long = (prefix: string, count = 30): Fields =>
  Object.fromEntries(Array.from({ length: count }, (_, at) => [`${prefix}${at}`, { type: string, description: `The value ${at} of ${prefix}, with a text of some words.` }]))

export const surface = (client: string, symbols: SurfaceSymbol[]): Surface =>
  ({ package: '@demo/made', interface: 'api', client, entry: 'packages/made/src/index.ts', symbols, notes: [] }) as unknown as Surface

export function make(symbols: SurfaceSymbol[] | Record<string, SurfaceSymbol[]>, limits: Partial<Input['limits']> = {}): Reference {
  const sides = Array.isArray(symbols) ? { 'js-ts': symbols } : symbols
  return buildReference({
    package: '@demo/made',
    version: 'v1.2',
    base: '/made/api',
    entries: Object.entries(sides).map(([client, own]) => ({ entry: 'packages/made/src/index.ts', surface: surface(client, own) })),
    limits: { card: 800, shared: 5, ...limits },
  })
}

/** The reference of a package of the fixtures, from its source code. */
export async function fromSource(root: string, name: string, limits: Input['limits'] = { card: 3000, shared: 5 }): Promise<Reference> {
  const out = temporary()
  const { code, stderr } = await command(root, out, '--package', name)
  if (code !== 0) throw new Error(stderr)
  const values = JSON.parse(readFileSync(path.join(root, 'versions', `${name}.json`), 'utf-8')) as { package: string; surface: { id: string; client?: string; entry: string }[] }
  const entries = values.surface.filter(({ client }) => client).map(({ id, entry }) => ({ entry, surface: JSON.parse(readFileSync(path.join(out, name, `${id}.json`), 'utf-8')) as Surface }))
  return buildReference({ package: values.package, version: 'v1.0', base: `/${name}/api`, entries, limits })
}

export function cardOf(reference: Reference, file: string): string {
  const found = reference.cards.get(file)
  if (found === undefined) throw new Error(`there is no card ${file}. There are: ${[...reference.cards.keys()].join(', ')}`)
  return found
}

export { indexOf }
