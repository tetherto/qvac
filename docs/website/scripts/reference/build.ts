/** Builds the reference of one package: what each page and each card says. */
import { indexOf } from '../surface/ids'
import { typesOf, type Literal, type Surface, type SurfaceSymbol, type TypeNode } from '../surface/ir'
import { card, complete, tokensOf, type Head } from './card'
import { partWith } from './choices'
import { Declarer, functionKey, isAlias, isError, reachedFrom, type FoundChoice, type Places } from './declare'
import type { EntryDoc, Link, PageDoc, PartsDoc, TypeDoc } from './doc'
import { listCards } from './indexes'
import type { Language } from './language'
import { LANGUAGES } from './languages'
import { catalogueOf, type Catalogue } from './lists'
import { kebab, pascal, plain, shown } from './names'
import { conflictOf, deprecationOf, firstSentence, textOf } from './text'
import { RESERVED, TYPES } from './places'
import { unitsOf, type Side, type Unit } from './units'

export interface Limits {
  /** The size from which a card is split, in tokens. */
  card: number
  /** How many functions and objects use a type for it to have a place of its own. */
  shared: number
}

export interface Input {
  package: string
  /** As the address of the version writes it: `v0.33`. */
  version: string
  /** The address of the reference: `/sdk/v0.33/api`. */
  base: string
  /** The surfaces of the interface, the main one first, each one with what it reads. */
  entries: { entry: string; surface: Surface }[]
  limits: Limits
}

export interface IndexRow {
  name: string
  slug: string
  kind: PageDoc['kind']
  description?: string
  deprecated?: string
  /** The names of the function in each language. */
  names: Record<string, string[]>
}

export interface TypeList {
  client: string
  types: TypeDoc[]
  /** The same, as a card has it. */
  entry: EntryDoc
}

export interface Report {
  /** With a page of their own, because nothing says what they are equal to. */
  alone: string[]
  clashes: string[]
  undescribed: string[]
  large: { card: string; tokens: number }[]
  conflicts: string[]
}

export interface Reference {
  package: string
  base: string
  release: string
  sentence: string
  clients: string[]
  index: IndexRow[]
  pages: PageDoc[]
  types: TypeList[]
  errors: TypeList[]
  /** The types that have a card, in each language. */
  typeCards: Map<string, { name: string; slug: string; description?: string }[]>
  catalogue: Catalogue
  /** The Markdown files, by their path inside the reference, without the extension. */
  cards: Map<string, string>
  report: Report
}

/** How much smaller the biggest piece has to be for a split to help. */
const HELPS = 0.8

/** As a reader looks for a name: the case only decides between two that are equal. */
const order = (name: string) => `${name.toLowerCase()} ${name}`
const byName = <T extends { name: string }>(items: T[]): T[] => items.sort((a, b) => (order(a.name) < order(b.name) ? -1 : order(a.name) > order(b.name) ? 1 : 0))

export function buildReference(input: Input): Reference {
  const release = `${input.package} ${input.version}`
  const sides: Side[] = input.entries.map(({ entry, surface }) => ({ client: surface.client as string, surface, index: indexOf(surface), entry }))
  const clients = sides.map(({ client }) => client)
  const missing = clients.filter((client) => !LANGUAGES[client])
  if (missing.length > 0) throw new Error(`the reference has no language for: ${missing.join(', ')}`)
  const several = clients.length > 1
  const language = (client: string): Language => LANGUAGES[client]
  const pathOf = (slug: string, client: string) => (several ? `${slug ? `${slug}/` : ''}${language(client).slug}` : slug)
  const hrefOf = (slug: string, client: string) => `${input.base}${pathOf(slug, client) ? `/${pathOf(slug, client)}` : ''}.md`

  const { units, alone, clashes } = unitsOf(sides, [...RESERVED, ...clients.map((client) => language(client).slug)])
  const report: Report = { alone, clashes, undescribed: [], large: [], conflicts: [] }
  const cards = new Map<string, string>()

  // Places: where each symbol of each language is described.

  const places = new Map<string, Places>()
  const listed = new Map<string, Set<string>>()
  /** The address of each type of the list, which has a card of its own. */
  const typeCards = new Map<string, Map<string, string>>()
  for (const side of sides) {
    const own = new Map<string, string>()
    for (const unit of units) for (const symbol of unit.sides.get(side.client)?.functions ?? []) own.set(symbol.id, hrefOf(unit.slug, side.client))
    const uses = new Map<string, number>()
    const reached = new Set<string>()
    for (const unit of units) {
      const at = unit.sides.get(side.client)
      if (!at) continue
      for (const id of reachedFrom([...at.functions, ...(at.object ? [at.object] : [])], side.index, new Set(own.keys()))) {
        reached.add(id)
        if (id !== at.object?.id) uses.set(id, (uses.get(id) ?? 0) + 1)
      }
    }
    const isType = (symbol: SurfaceSymbol | undefined): symbol is SurfaceSymbol => symbol !== undefined && ['type', 'class', 'object'].includes(symbol.kind) && !isError(symbol, side.index) && !isAlias(symbol)
    const objects = new Map(units.flatMap((unit) => (unit.sides.get(side.client)?.object ? [[unit.sides.get(side.client)?.object?.id as string, unit.slug] as const] : [])))
    const shared = new Map<string, string>()
    const inList = new Set<string>()
    const ownCards = new Map<string, string>()
    const slugs = new Set<string>()
    for (const symbol of side.surface.symbols.filter(isType)) {
      const many = (uses.get(symbol.id) ?? 0) >= input.limits.shared
      const object = objects.get(symbol.id)
      if (object) {
        if (many) shared.set(symbol.id, hrefOf(object, side.client))
      } else if (many || (symbol.exported && !reached.has(symbol.id))) {
        inList.add(symbol.id)
        const name = kebab(shown(symbol.name))
        let slug = `${TYPES}/${name}`
        for (let at = 2; slugs.has(slug); at++) slug = `${TYPES}/${name}-${at}`
        slugs.add(slug)
        ownCards.set(symbol.id, slug)
        if (many) shared.set(symbol.id, hrefOf(slug, side.client))
      }
    }
    listed.set(side.client, inList)
    typeCards.set(side.client, ownCards)
    const functions = new Map<string, { key: string; href: string }>()
    for (const symbol of side.surface.symbols) if (symbol.kind === 'fn' && own.has(symbol.id) && symbol.signatures) functions.set(symbol.name, { key: functionKey(symbol.signatures), href: own.get(symbol.id) as string })
    places.set(side.client, { language: language(side.client), index: side.index, shared, cards: own, functions })
  }

  // Cards

  const head = (title: string, client: string, symbols: readonly SurfaceSymbol[], from?: Link): Head => {
    const side = sides.find((item) => item.client === client) as Side
    return { title, release, imports: language(client).imports(symbols, { package: input.package, entry: side.entry }), ...(from && { from }) }
  }

  const put = (slug: string, client: string, text: string) => {
    const path = pathOf(slug, client)
    cards.set(path, text)
    const tokens = tokensOf(text)
    if (tokens > input.limits.card) report.large.push({ card: path, tokens })
  }

  interface Made {
    entry: EntryDoc
    declarer: Declarer
    text: string
  }
  type Make = (client: string, splits: ReadonlySet<string>) => Made | undefined

  const taken = new Map<string, string>()
  const pages: PageDoc[] = []

  /**
   * The cards of something in every language. When one is over the limit, a
   * choice of the reader goes to cards of its own, in all the languages.
   */
  const settle = (slug: string, title: string, kind: PageDoc['kind'], make: Make, symbolsOf: (client: string) => readonly SurfaceSymbol[], from?: Link): PageDoc => {
    const splits = new Set<string>()
    const size = (made: Made | undefined) => (made ? tokensOf(made.text) : 0)
    for (;;) {
      const over = clients.flatMap((client) => {
        const made = make(client, splits)
        return made && size(made) > input.limits.card ? [{ client, made }] : []
      })
      // The outer choice comes first: the reader makes it first.
      let best: string | undefined
      for (const { client, made } of over) {
        for (const choice of made.declarer.choices) {
          if (best || splits.has(choice.key) || choice.of.length < 2) continue
          const rest = size(make(client, new Set([...splits, choice.key])))
          const biggest = Math.max(rest, ...choice.of.map((type) => tokensOf(partText(client, choice, type))))
          if (biggest < size(made) * HELPS) best = choice.key
        }
      }
      if (!best) break
      splits.add(best)
    }

    const page: PageDoc = { slug, title, kind, entries: [], ...(from && { from }) }
    pages.push(page)
    const made = clients.flatMap((client) => {
      const own = make(client, splits)
      return own ? [{ client, ...own }] : []
    })
    // The parts, with the same address in every language.
    const parts = new Map<string, { name: string; list: { values: Literal[]; slug: string; sides: Map<string, { choice: FoundChoice; type: TypeNode }> }[] }>()
    for (const { client, declarer } of made) {
      for (const [key, choice] of declarer.parts) {
        const own = parts.get(key) ?? { name: choice.name, list: [] }
        parts.set(key, own)
        choice.values.forEach((values, at) => {
          if (values.length === 0) return
          let index = partWith(own.list, values)
          if (index < 0) index = own.list.push({ values, slug: kind === 'part' || choice.whole ? slug : kebab(choice.name), sides: new Map() }) - 1
          // The name that every language has for it, and not one that only some accept.
          const common = own.list[index].values.filter((value) => values.includes(value))
          own.list[index].values = common
          own.list[index].sides.set(client, { choice, type: choice.of[at] })
        })
      }
    }
    for (const { list } of parts.values()) {
      for (const part of list) {
        part.slug = `${part.slug}/${kebab(String(part.values[0]))}`
        const owner = taken.get(part.slug)
        if (owner !== undefined && owner !== slug) {
          report.clashes.push(`a part of ${slug} is at ${slug}/${part.slug}, because ${part.slug} is of ${owner}`)
          part.slug = `${slug}/${part.slug}`
        }
        taken.set(part.slug, slug)
      }
    }
    for (const { client, entry, declarer } of made) {
      entry.parts = [...parts].flatMap(([key, { list }]): PartsDoc[] => {
        const choice = declarer.parts.get(key)
        if (!choice) return []
        const other = choice.values.findIndex((values) => values.length === 0)
        return [
          {
            name: choice.name,
            by: choice.by,
            links: list.flatMap((part) => {
              const own = part.sides.get(client)
              const values = own && choice.values[choice.of.indexOf(own.type)]
              return values ? [{ name: pascal(String(part.values[0])), href: hrefOf(part.slug, client), values }] : []
            }),
            ...(other >= 0 && { other: new Declarer(places.get(client) as Places).expr(choice.of[other], pascal(choice.name)) }),
          },
        ]
      })
      page.entries.push(entry)
      const own = head(title, client, symbolsOf(client), from && { ...from, href: hrefOf(from.href, client) })
      entry.imports = [...own.imports]
      put(slug, client, card(entry, language(client), own))
    }
    for (const { name, list } of parts.values()) {
      for (const part of list) {
        const own: Make = (client, inside) => {
          const at = part.sides.get(client)
          return at && madePart(client, at.choice, at.type, inside)
        }
        settle(part.slug, `${name}: ${part.values[0]}`, 'part', own, () => [], { name: title, href: slug })
      }
    }
    return page
  }

  const madePart = (client: string, choice: FoundChoice, type: TypeNode, splits: ReadonlySet<string>): Made => {
    const declarer = new Declarer(places.get(client) as Places, splits)
    const [value] = declarer.fields([{ name: choice.name, type, optional: false }], '', true)
    const entry = declarer.entry(client, [], { value: { name: choice.name, by: choice.by, values: choice.values[choice.of.indexOf(type)] ?? [], type: value.type } })
    return { entry, declarer, text: card(entry, language(client), head(choice.name, client, [])) }
  }
  const partText = (client: string, choice: FoundChoice, type: TypeNode) => madePart(client, choice, type, new Set()).text

  const main = sides[0]
  const make = (unit: Unit): Make => (client, splits) => {
    const at = unit.sides.get(client)
    if (!at) return undefined
    const declarer = new Declarer(places.get(client) as Places, splits)
    const callables = at.functions.map((symbol) => declarer.callable(symbol, symbol.same ? main.index.get(symbol.same) : undefined, at.functions))
    const object = at.object && declarer.subject(at.object)
    // The methods with a card of their own are not copied in the one of their object.
    const entry = declarer.entry(client, callables, { ...(object && { object }) })
    return { entry, declarer, text: card(entry, language(client), head(unit.title, client, [...at.functions, ...(at.object ? [at.object] : [])])) }
  }

  const index: IndexRow[] = []
  for (const unit of units) {
    const symbolsOf = (client: string) => {
      const at = unit.sides.get(client)
      return at ? [...at.functions, ...(at.object?.kind === 'type' ? [] : at.object ? [at.object] : [])] : []
    }
    const page = settle(unit.slug, unit.title, unit.kind, make(unit), symbolsOf)
    if (unit.kind === 'object') methods(unit, page)
    const symbols = clients.flatMap(symbolsOf)
    const first = symbols.find(({ description }) => textOf(description))
    const own = unit.kind === 'object' ? (clients.map((client) => unit.sides.get(client)?.object).find((item) => textOf(item?.description)) ?? undefined) : first
    const deprecated = symbols.find((symbol) => symbol.deprecated && symbol === symbols[0])?.deprecated
    index.push({
      name: unit.title,
      slug: unit.slug,
      kind: unit.kind,
      ...(firstSentence(textOf(own?.description)) && { description: firstSentence(textOf(own?.description)) }),
      ...(deprecated && { deprecated: deprecationOf(deprecated).message }),
      names: Object.fromEntries(
        page.entries.map(({ client, callables, object }) => [client, unit.kind === 'object' ? [object?.name ?? callables[0].call] : [...new Set(callables.map(({ call }) => call))]]),
      ),
    })
  }

  /** An object over the limit: each method has its card, and the page keeps all of them. */
  function methods(unit: Unit, page: PageDoc): void {
    const over = page.entries.some(({ client }) => tokensOf(cards.get(pathOf(unit.slug, client)) ?? '') > input.limits.card)
    const count = Math.max(...page.entries.map(({ object }) => object?.methods?.length ?? 0))
    if (!over || count < 2) return
    page.methods = []
    for (const { client, object } of page.entries) {
      const at = unit.sides.get(client)
      if (!object || !at?.object || !object.methods) continue
      const side = places.get(client) as Places
      const links: PartsDoc['links'] = []
      const full = tokensOf(cards.get(pathOf(unit.slug, client)) ?? '')
      const made = object.methods.map(({ id }) => {
        const symbol = side.index.get(id) as SurfaceSymbol
        const declarer = new Declarer(side)
        const entry = declarer.entry(client, [declarer.callable(symbol)])
        const slug = `${unit.slug}/${kebab(shown(symbol.name))}`
        return { slug, symbol, entry, text: card(entry, language(client), head(`${unit.title}.${shown(symbol.name)}`, client, [symbol], { name: unit.title, href: hrefOf(unit.slug, client) })) }
      })
      if (made.some(({ text }) => tokensOf(text) >= full * HELPS)) continue
      for (const { slug, symbol, entry, text } of made) {
        report.large.splice(0, report.large.length, ...report.large.filter((item) => item.card !== pathOf(slug, client)))
        put(slug, client, text)
        page.methods.push({ slug, name: shown(symbol.name), entry })
        links.push({ name: shown(symbol.name), href: hrefOf(slug, client), values: [], ...(firstSentence(textOf(symbol.description)) && { description: firstSentence(textOf(symbol.description)) }) })
      }
      const declarer = new Declarer({ ...side, cards: new Map([...side.cards, ...links.map((link, n) => [made[n].symbol.id, link.href] as const)]) })
      const callables = at.functions.map((symbol) => declarer.callable(symbol, symbol.same ? main.index.get(symbol.same) : undefined))
      const short = declarer.entry(client, callables, { object: declarer.subject(at.object) })
      report.large = report.large.filter((item) => item.card !== pathOf(unit.slug, client))
      put(unit.slug, client, card(short, language(client), head(unit.title, client, [at.object])))
    }
  }

  // Lists

  const typeList = (side: Side, symbols: readonly SurfaceSymbol[], own: ReadonlySet<string>): TypeList => {
    const place = places.get(side.client) as Places
    const shared = new Map([...place.shared].map(([id, href]) => [id, own.has(id) ? '' : href]))
    for (const id of own) shared.set(id, '')
    const declarer = new Declarer({ ...place, shared }, new Set(), new Set(symbols.map(({ name }) => shown(name))))
    const docs = symbols.map((symbol) => declarer.symbol(symbol))
    const types = byName([...new Map([...docs, ...declarer.types].map((doc) => [doc.name, doc])).values()])
    declarer.types.splice(0, declarer.types.length, ...types)
    return { client: side.client, types, entry: declarer.entry(side.client, []) }
  }
  const types = sides.map((side) => {
    const own = listed.get(side.client) as Set<string>
    return typeList(side, side.surface.symbols.filter(({ id }) => own.has(id)), own)
  })
  for (const side of sides) {
    const own = typeCards.get(side.client) as Map<string, string>
    const place = places.get(side.client) as Places
    const shared = new Map([...place.shared, ...[...own].map(([id, slug]) => [id, hrefOf(slug, side.client)] as const)])
    for (const [id, slug] of own) {
      const symbol = side.index.get(id) as SurfaceSymbol
      const declarer = new Declarer({ ...place, shared })
      const entry = declarer.entry(side.client, [], { object: declarer.subject(symbol) })
      put(slug, side.client, card(entry, language(side.client), head(shown(symbol.name), side.client, symbol.exported ? [symbol] : [])))
    }
  }
  const errors = sides.map((side) => {
    const own = side.surface.symbols.filter((symbol) => symbol.exported && isError(symbol, side.index))
    return typeList(side, own, new Set(own.map(({ id }) => id)))
  })

  for (const side of sides) {
    for (const symbol of side.surface.symbols.filter(({ exported }) => exported)) {
      if (['fn', 'method', 'object', 'class'].includes(symbol.kind) && !textOf(symbol.description) && !(symbol.same && textOf(main.index.get(symbol.same)?.description))) report.undescribed.push(symbol.id)
      for (const { params } of symbol.signatures ?? []) for (const param of params) {
        if (!textOf(param.description)) report.undescribed.push(`${symbol.id}.${param.name}`)
        const conflict = conflictOf(param)
        if (conflict) report.conflicts.push(`${symbol.id}.${param.name}: ${conflict}`)
      }
    }
    const seen = new Set<string>()
    for (const symbol of side.surface.symbols) {
      const visit = (type: TypeNode): void => {
        if (type.kind === 'object') for (const field of type.fields) {
          const conflict = conflictOf(field)
          const key = `${field.name}: ${conflict}`
          if (conflict && !seen.has(key)) {
            seen.add(key)
            report.conflicts.push(`${symbol.id} … ${field.name}: ${conflict}`)
          }
          visit(field.type)
        }
        else if (type.kind === 'array') visit(type.items)
        else if (type.kind === 'union') type.of.forEach(visit)
      }
      typesOf(symbol).forEach(visit)
    }
  }
  report.conflicts = [...new Set(report.conflicts)]
  report.undescribed = [...new Set(report.undescribed)]

  const reference: Reference = {
    package: input.package,
    base: input.base,
    release,
    sentence: complete(release),
    clients,
    index: byName(index),
    pages,
    types: types.filter((list) => list.types.length > 0),
    errors: errors.filter((list) => list.types.length > 0),
    typeCards: new Map(sides.map((side) => [side.client, byName([...(typeCards.get(side.client) as Map<string, string>)].map(([id, slug]) => {
      const symbol = side.index.get(id) as SurfaceSymbol
      const description = firstSentence(textOf(symbol.description))
      return { name: shown(symbol.name), slug, ...(description && { description }) }
    }))])),
    catalogue: catalogueOf(main.surface),
    cards,
    report,
  }
  // The lists have no limit: a reader searches in them.
  for (const [file, text] of listCards(reference, pathOf, hrefOf)) cards.set(file, text)
  return reference
}

/** Whether two names are of the same thing, in any language. */
export const sameName = (a: string, b: string): boolean => plain(a) === plain(b)
