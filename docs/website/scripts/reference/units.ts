/**
 * Which symbols share a page. The functions of every language that are the same
 * are together, by the links of the surface. Nothing is joined by a guess.
 */
import type { Index } from '../surface/ids'
import type { Surface, SurfaceSymbol } from '../surface/ir'
import { isError } from './declare'
import { kebab, plain, shown } from './names'

export interface Side {
  client: string
  surface: Surface
  index: Index
  /** Its file or folder, from the root of the repository. */
  entry: string
}

/** What one page is about. */
export interface Unit {
  slug: string
  title: string
  kind: 'function' | 'object'
  /** By language: the functions, and the object when the page is of one. */
  sides: Map<string, { functions: SurfaceSymbol[]; object?: SurfaceSymbol }>
}

export interface Units {
  units: Unit[]
  /** Functions that have a page of their own because nothing says what they are equal to. */
  alone: string[]
  /** Two symbols that want the same address. */
  clashes: string[]
}

const isFunction = (symbol: SurfaceSymbol) => symbol.exported && symbol.kind === 'fn'
const isMethod = (symbol: SurfaceSymbol) => symbol.exported && symbol.kind === 'method'

/** An object that a reader calls, and not an error or plain data. */
const isObject = (symbol: SurfaceSymbol, index: Index) =>
  symbol.exported && (symbol.kind === 'object' || symbol.kind === 'class') && (symbol.members?.length ?? 0) > 0 && !isError(symbol, index)

export function unitsOf(sides: readonly Side[], reserved: readonly string[] = []): Units {
  const units: Unit[] = []
  const alone: string[] = []
  const clashes: string[] = []
  const slugs = new Map<string, Unit>()
  const byId = new Map<string, Unit>()

  const add = (title: string, kind: Unit['kind'], client: string): Unit => {
    let slug = kebab(title)
    if (slugs.has(slug) || reserved.includes(slug)) {
      const other = slugs.get(slug)
      const own = `${slug}-${other?.kind === kind ? client : kind}`
      clashes.push(`"${title}" (${client}) is at ${own}, because ${slug} is of ${other ? `another ${other.kind}` : 'a list of the reference'}`)
      slug = own
    }
    const unit: Unit = { slug, title, kind, sides: new Map() }
    slugs.set(slug, unit)
    units.push(unit)
    return unit
  }
  const sideOf = (unit: Unit, client: string) => {
    const known = unit.sides.get(client)
    if (known) return known
    const side: { functions: SurfaceSymbol[]; object?: SurfaceSymbol } = { functions: [] }
    unit.sides.set(client, side)
    return side
  }

  const [main, ...clients] = sides
  for (const symbol of main.surface.symbols.filter(isFunction)) {
    const unit = add(shown(symbol.name), 'function', main.client)
    sideOf(unit, main.client).functions.push(symbol)
    byId.set(symbol.id, unit)
  }
  const objects = new Map<string, Unit>()
  for (const side of sides) {
    for (const symbol of side.surface.symbols.filter((item) => isObject(item, side.index))) {
      const key = plain(shown(symbol.name))
      const unit = objects.get(key) ?? add(shown(symbol.name), 'object', side.client)
      objects.set(key, unit)
      sideOf(unit, side.client).object = symbol
      byId.set(symbol.id, unit)
      if (side === main) for (const id of symbol.members ?? []) if (!byId.has(id)) byId.set(id, unit)
    }
  }

  // The functions of the clients with no equal in the main entry, by the method that they call or by name.
  const loose = new Map<string, Unit>()
  for (const { client, surface } of clients) {
    for (const symbol of surface.symbols.filter((item) => isFunction(item) || isMethod(item))) {
      if (symbol.same) {
        const unit = byId.get(symbol.same)
        if (unit) {
          sideOf(unit, client).functions.push(symbol)
          continue
        }
      }
      // A method that calls no method of the contract is described with its object.
      if (symbol.kind === 'method' && symbol.calls?.length !== 1) continue
      const keys = [...(symbol.calls?.length === 1 ? [`method ${symbol.calls[0]}`] : []), `name ${plain(shown(symbol.name))}`]
      const unit = keys.map((key) => loose.get(key)).find((item) => item !== undefined) ?? add(shown(symbol.name), 'function', client)
      for (const key of keys) if (!loose.has(key)) loose.set(key, unit)
      if (!unit.sides.has(client) && unit.sides.size === 0) alone.push(symbol.id)
      sideOf(unit, client).functions.push(symbol)
    }
  }
  return { units: units.sort((a, b) => (a.slug < b.slug ? -1 : 1)), alone: alone.filter((id) => [...loose.values()].some((unit) => unit.sides.size === 1 && [...unit.sides.values()].some(({ functions }) => functions.some((item) => item.id === id)))), clashes }
}
