/**
 * What a change leaves with no description: the symbols that are new or have
 * other facts than before, and their parameters and fields. What was there
 * before, and did not change, is not the work of who made the change.
 */
import { canonical } from './hash'
import type { Gap } from './report'
import { type Field, type Param, type Surface, type SurfaceSymbol, type TypeNode } from './ir'

/** What a reader calls, so it needs a text of its own. */
export const CALLED = new Set(['fn', 'method', 'object', 'class', 'command', 'endpoint'])

/** The fields that are written in the symbol itself. A named type has its own symbol. */
function fieldsIn(type: TypeNode | undefined, at: string): { id: string; item: Field }[] {
  if (!type) return []
  if (type.kind === 'object') {
    return [
      ...type.fields.flatMap((item) => [{ id: `${at}.${item.name}`, item }, ...fieldsIn(item.type, `${at}.${item.name}`)]),
      ...(type.also ?? []).flatMap((item) => fieldsIn(item, at)),
      ...(type.index ? fieldsIn(type.index.value, `${at}.*`) : []),
    ]
  }
  if (type.kind === 'array') return fieldsIn(type.items, at)
  if (type.kind === 'tuple') return type.items.flatMap((item) => fieldsIn(item, at))
  if (type.kind === 'union') return type.of.flatMap((item) => fieldsIn(item, at))
  return []
}

/** What a reader gives or reads in a symbol, by its path. */
function partsOf(symbol: SurfaceSymbol): { id: string; item: Field | Param }[] {
  return [
    ...(symbol.signatures ?? []).flatMap(({ params }) => params.flatMap((item) => [{ id: `${symbol.id}.${item.name}`, item }, ...fieldsIn(item.type, `${symbol.id}.${item.name}`)])),
    ...fieldsIn(symbol.type, symbol.id),
  ]
}

export function newGaps(before: Pick<Surface, 'symbols'>, after: Pick<Surface, 'symbols'>): Gap[] {
  const known = new Map(before.symbols.map((symbol) => [symbol.id, symbol]))
  const gaps = new Map<string, Gap>()
  for (const symbol of after.symbols) {
    const old = known.get(symbol.id)
    if (old && canonical(old) === canonical(symbol)) continue
    const state = old ? 'changed' : 'new'
    const add = (id: string, kind: string) => void gaps.set(id, { id, message: `${kind} of a ${state} symbol`, ...(symbol.source && { source: symbol.source }) })
    // The client of a function that the first entry describes does not repeat its text.
    if (CALLED.has(symbol.kind) && symbol.exported && !symbol.description && !symbol.same) gaps.set(symbol.id, { id: symbol.id, message: state, ...(symbol.source && { source: symbol.source }) })
    for (const { id, item } of partsOf(symbol)) if (!item.description) add(id, 'part')
  }
  return [...gaps.values()]
}
