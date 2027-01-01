/**
 * The hashes of the surface. Equal facts give equal hashes: the order of the
 * fields, the spaces of a text and the place in the source do not count.
 */
import { createHash } from 'node:crypto'
import { find, type Index, type Node } from './ids'
import { refsOf, walk, type Hashes, type SurfaceSymbol, type TypeNode } from './ir'

/** Derived from other facts, or not a public fact. */
const IGNORED = new Set(['source', 'hash', 'same', 'calls'])

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** The canonical form of a node. */
export function canonical(value: unknown, key = ''): string {
  if (Array.isArray(value)) {
    const items = value.map((item) => canonical(item))
    return `[${(key === 'fields' || key === 'of' || key === 'members' ? items.sort(compare) : items).join(',')}]`
  }
  if (value !== null && typeof value === 'object') {
    const choice = key === 'choice'
    return `{${Object.entries(value)
      // The values of a choice repeat what its parts say, in an order that does not count.
      .filter(([name, item]) => item !== undefined && !IGNORED.has(name) && !(choice && name === 'values'))
      .sort(([a], [b]) => compare(a, b))
      .map(([name, item]) => `${JSON.stringify(name)}:${canonical(item, name)}`)
      .join(',')}}`
  }
  if (typeof value === 'string' && (key === 'description' || key === 'returnsDescription' || key === 'message')) {
    return JSON.stringify(value.replace(/\s+/g, ' ').trim())
  }
  return JSON.stringify(value)
}

const digest = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16)

/** Every symbol that is reached from some ids, in order. Ends with cycles. */
function reached(from: Iterable<string>, index: Index): string[] {
  const seen = new Set<string>()
  const pending = [...from]
  while (pending.length > 0) {
    const id = pending.pop() as string
    if (seen.has(id)) continue
    seen.add(id)
    const symbol = index.get(id)
    if (symbol) pending.push(...refsOf(symbol))
  }
  return [...seen].sort(compare)
}

function refsIn(node: Node): Set<string> {
  if ('id' in node && 'exported' in node) return refsOf(node)
  const ids = new Set<string>()
  walk('optional' in node ? node.type : (node as TypeNode), (type) => void (type.kind === 'ref' && ids.add(type.id)))
  return ids
}

/** The hashes of any node. */
export function hashesOf(node: Node, index: Index, ownOf = (id: string) => digest(canonical(index.get(id) ?? id))): Hashes {
  const own = digest(canonical(node))
  const others = reached(refsIn(node), index)
  return { own, full: others.length === 0 ? own : digest([own, ...others.map(ownOf)].join()) }
}

/** The hashes of what an id points to, at any depth, or `null`. */
export function hashAt(index: Index, id: string): Hashes | null {
  const found = find(index, id)
  return found && hashesOf(found.node, index)
}

/** The same symbols, each one with its hashes. */
export function withHashes(symbols: readonly SurfaceSymbol[]): SurfaceSymbol[] {
  const index = new Map(symbols.map((symbol) => [symbol.id, symbol]))
  const cache = new Map<string, string>()
  const ownOf = (id: string) => {
    const known = cache.get(id)
    if (known) return known
    const own = digest(canonical(index.get(id) ?? id))
    cache.set(id, own)
    return own
  }
  return symbols.map((symbol) => ({ ...symbol, hash: hashesOf(symbol, index, ownOf) }))
}
