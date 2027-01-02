/** The constants of a package: the ones of a catalogue, by group, and the others. */
import { shown } from './names'
import type { Literal, Surface, SurfaceSymbol, TypeNode } from '../surface/ir'
import { textOf } from './text'

export interface Catalogue {
  /** Constants that are many of the same kind, as the models: only their names. */
  groups: { name: string; names: string[] }[]
  constants: { name: string; value: string; description?: string }[]
}

/** The adapter groups a constant by a value of its own, or else by its file. One that has the values of several groups is a list of them. */
const isGrouped = (symbol: SurfaceSymbol, all: ReadonlySet<string>): boolean => {
  const values: Literal[] = symbol.type?.kind === 'object' ? symbol.type.fields.flatMap(({ type }) => (type.kind === 'literal' ? [type.value] : [])) : []
  return symbol.group !== undefined && values.includes(symbol.group) && new Set(values.filter((value) => typeof value === 'string' && all.has(value))).size === 1
}

/** A value in a line, short enough to read in a list. */
function valueOf(type: TypeNode | undefined, depth = 0): string {
  if (!type) return ''
  switch (type.kind) {
    case 'literal':
      return JSON.stringify(type.value)
    case 'object': {
      if (depth > 1) return '{…}'
      const fields = type.fields.map(({ name, type: own }) => `${name}: ${valueOf(own, depth + 1)}`)
      return `{ ${fields.join(', ')} }`
    }
    case 'array':
      return `${valueOf(type.items, depth + 1)}[]`
    case 'tuple':
      return `[${type.items.map((item) => valueOf(item, depth + 1)).join(', ')}]`
    case 'union':
      return type.of.map((item) => valueOf(item, depth + 1)).join(' | ')
    case 'external':
    case 'primitive':
      return type.name
    case 'ref':
      return shown(type.id.replace(/^.*:/, ''))
    case 'opaque':
      return type.text
    case 'function':
      return 'function'
  }
}

export function catalogueOf(surface: Surface): Catalogue {
  const constants = surface.symbols.filter((symbol) => symbol.exported && symbol.kind === 'const')
  const all = new Set(constants.flatMap(({ group }) => (group === undefined ? [] : [group])))
  const groups = new Map<string, string[]>()
  for (const symbol of constants.filter((symbol) => isGrouped(symbol, all))) groups.set(symbol.group as string, [...(groups.get(symbol.group as string) ?? []), symbol.name])
  return {
    groups: [...groups].map(([name, names]) => ({ name, names: names.sort() })).sort((a, b) => (a.name < b.name ? -1 : 1)),
    constants: constants
      .filter((symbol) => !isGrouped(symbol, all))
      .map((symbol) => ({ name: shown(symbol.name), value: valueOf(symbol.type), ...(textOf(symbol.description) && { description: textOf(symbol.description) }) })),
  }
}
