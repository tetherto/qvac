/**
 * Reads a list of objects that a function of the package returns, as a catalog
 * (`<file>#<function>`). Each item is a constant with its values, and the
 * descriptions of its fields come from the type of the function.
 */
import * as path from 'node:path'
import { ask } from '../child'
import { packageOf } from '../entries'
import { symbolId } from '../ids'
import type { Field, SurfaceSymbol, TypeNode } from '../ir'
import { SurfaceError, target, type Input, type Output } from './adapter'
import { typescript } from './typescript'

type Item = Record<string, unknown>

const isItem = (value: unknown): value is Item => value !== null && typeof value === 'object' && !Array.isArray(value)

/** The first field whose text is different in every item. Without one, the place in the list names the item. */
function nameOf(items: readonly Item[]): (item: Item, at: number) => string {
  const unique = Object.keys(items[0] ?? {}).find((name) => items.every((item) => typeof item[name] === 'string' && item[name] !== '') && new Set(items.map((item) => item[name])).size === items.length)
  return (item, at) => (unique ? String(item[unique]) : String(at + 1))
}

export function records(input: Input): Output {
  const { root, entry, prefix } = input
  const { file, name } = target(entry.entry)
  if (!name) throw new SurfaceError(`${entry.entry} names no function: write <file>#<function>`)
  const { symbols, notes, files } = typescript(input)
  const index = new Map(symbols.map((symbol) => [symbol.id, symbol]))

  const open = (type: TypeNode | undefined): TypeNode | undefined => (type?.kind === 'ref' ? open(index.get(type.id)?.type) : type)
  const itemsOf = (type: TypeNode | undefined): TypeNode | undefined => {
    const own = open(type)
    if (own?.kind === 'external') return itemsOf(own.args?.[0])
    return own?.kind === 'array' ? own.items : undefined
  }
  /** A value as a type that accepts only it, with the texts of the type that the code declares. */
  const typeOf = (value: unknown, declared: TypeNode | undefined): TypeNode => {
    if (Array.isArray(value)) return { kind: 'tuple', items: value.map((item) => typeOf(item, itemsOf(declared))) }
    if (!isItem(value)) return { kind: 'literal', value: value as string | number | boolean | null }
    const own = open(declared)
    const fields = own?.kind === 'object' ? own.fields : []
    return {
      kind: 'object',
      fields: Object.entries(value).map(([key, item]): Field => {
        const { type, description, deprecated } = fields.find((field) => field.name === key) ?? {}
        return { name: key, type: typeOf(item, type), optional: false, ...(description && { description }), ...(deprecated && { deprecated }) }
      }),
    }
  }

  const items = ask<unknown>({ script: 'function-read.mjs', cwd: path.join(root, packageOf(root, file)), input: { file: path.join(root, file), name }, what: `the list of ${entry.entry}` })
  if (!Array.isArray(items) || !items.every(isItem)) throw new SurfaceError(`${entry.entry} does not return a list of objects`)
  const declared = itemsOf(symbols.find((symbol) => symbol.kind === 'fn' && symbol.name === name)?.signatures?.[0]?.returns)
  const own = nameOf(items)
  return {
    symbols: items.map((item, at): SurfaceSymbol => ({ id: symbolId(prefix, 'const', own(item, at)), kind: 'const', name: own(item, at), exported: true, type: typeOf(item, declared) })),
    notes,
    files,
  }
}
