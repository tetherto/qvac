/**
 * The ids of the surface.
 *
 *   fn:translate                         a symbol of the first entry
 *   python/fn:load_model                 a symbol of another entry
 *   fn:translate.params.from             a parameter, or a field at any depth
 *   fn:loadModel#modelType=llm           a part of a choice
 *   command:serve#--port                 an option
 *
 * An id depends on names and on the entry, never on a position or on a file.
 */
import type { Field, Param, Surface, SurfaceSymbol, SymbolKind, TypeNode } from './ir'

export const symbolId = (prefix: string, kind: SymbolKind, name: string): string => `${prefix}${kind}:${name}`

/** What an entry writes before its ids. The first entry of a package writes nothing. */
export const entryPrefix = (entry: string, first: boolean): string => (first ? '' : `${entry}/`)

export type Node = SurfaceSymbol | Field | TypeNode

export interface Found {
  symbol: SurfaceSymbol
  /** The symbol, one of its parameters or fields, or one part of a choice. */
  node: Node
}

export type Index = ReadonlyMap<string, SurfaceSymbol>

export const indexOf = (surface: Pick<Surface, 'symbols'>): Index =>
  new Map(surface.symbols.map((symbol) => [symbol.id, symbol]))

/** The type behind a reference, a list or an optional value. */
function open(type: TypeNode, index: Index): TypeNode[] {
  const seen = new Set<string>()
  const visit = (node: TypeNode): TypeNode[] => {
    if (node.kind === 'array') return visit(node.items)
    if (node.kind === 'union') return node.choice ? [node] : node.of.flatMap(visit)
    if (node.kind !== 'ref' || seen.has(node.id)) return [node]
    seen.add(node.id)
    const target = index.get(node.id)?.type
    return target ? visit(target) : [node]
  }
  return visit(type)
}

function fieldOf(types: readonly TypeNode[], name: string): Field | undefined {
  for (const type of types) {
    if (type.kind === 'object') {
      const found = type.fields.find((field) => field.name === name)
      if (found) return found
    }
    // A field that every part of a choice has is the same field.
    if (type.kind === 'union') {
      for (const part of type.of) if (part.kind === 'object') {
        const found = part.fields.find((field) => field.name === name)
        if (found) return found
      }
    }
  }
  return undefined
}

const partName = (by: string, values: readonly unknown[]) => `${by}=${values.length === 0 ? '*' : values.map(String).join('|')}`

/** A part of a choice, by any of its values, at any depth of the given types. */
function partOf(types: readonly TypeNode[], selector: string, index: Index): TypeNode | undefined {
  const [by, value] = [selector.slice(0, selector.indexOf('=')), selector.slice(selector.indexOf('=') + 1)]
  const seen = new Set<TypeNode>()
  let level = [...types]
  while (level.length > 0) {
    const opened = level.flatMap((type) => open(type, index)).filter((type) => !seen.has(type))
    for (const type of opened) {
      seen.add(type)
      if (type.kind !== 'union' || type.choice?.by !== by) continue
      const at = type.choice.values.findIndex(
        (values) => values.map(String).includes(value) || partName(by, values) === selector,
      )
      if (at >= 0) return type.of[at]
    }
    level = opened.flatMap((type) => (type.kind === 'object' ? type.fields.map((field) => field.type) : []))
  }
  return undefined
}

/** What an id points to, or `null`. */
export function find(index: Index, id: string): Found | null {
  // A name can have the separators (`POST /v1/models.json`), so the longest symbol wins.
  let end = id.length
  let symbol = index.get(id)
  while (!symbol && end > 0) {
    end = Math.max(id.lastIndexOf('.', end - 1), id.lastIndexOf('#', end - 1))
    if (end < 0) return null
    symbol = index.get(id.slice(0, end))
  }
  if (!symbol) return null
  const steps = id.slice(end).match(/#[^#]*?(?=\.[A-Za-z_$]|#|$)|\.[^.#]+/g) ?? []
  const params: Param[] = (symbol.signatures ?? []).flatMap((signature) => signature.params)
  let node: Node = symbol
  let types: TypeNode[] = params.length > 0 ? [] : symbol.type ? open(symbol.type, index) : []
  for (const [position, step] of steps.entries()) {
    const name = step.slice(1)
    let next: Field | TypeNode | undefined
    if (step.startsWith('#') && name.includes('=')) {
      next = partOf(position === 0 && params.length > 0 ? params.map((param) => param.type) : types, name, index)
    } else if (position === 0 && params.length > 0) {
      next = params.find((param) => param.name === name || param.flags?.split(/[ ,]+/).includes(name))
    } else {
      next = fieldOf(types, name)
    }
    if (!next) return null
    node = next
    types = open('kind' in next ? next : next.type, index)
  }
  return { symbol, node }
}

/** The ids of the parts of every choice in the parameters of a symbol. */
export function partIds(symbol: SurfaceSymbol, index: Index): string[] {
  const ids: string[] = []
  const seen = new Set<string>()
  const visit = (type: TypeNode): void => {
    if (type.kind === 'ref') {
      if (seen.has(type.id)) return
      seen.add(type.id)
      const target = index.get(type.id)?.type
      if (target) visit(target)
    } else if (type.kind === 'array') visit(type.items)
    else if (type.kind === 'object') type.fields.forEach((field) => visit(field.type))
    else if (type.kind === 'union') {
      if (type.choice) ids.push(...type.choice.values.map((values) => `${symbol.id}#${partName(type.choice!.by, values)}`))
      type.of.forEach(visit)
    }
  }
  for (const { params } of symbol.signatures ?? []) params.forEach((param) => visit(param.type))
  return [...new Set(ids)]
}
