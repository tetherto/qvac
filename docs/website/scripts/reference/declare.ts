/**
 * From the surface of one language to what one card says: each object of a
 * signature gets a name and is declared once, below it.
 */
import { canonical } from '../surface/hash'
import type { Index } from '../surface/ids'
import { refsOf, walk, type Field, type Literal, type Param, type Signature, type SurfaceSymbol, type TypeNode } from '../surface/ir'
import { choiceKey, isChoice, lifted } from './choices'
import type { CallableDoc, EntryDoc, Expr, FieldDoc, Link, SignatureDoc, TypeDoc } from './doc'
import type { Language } from './language'
import { conflictOf, deprecationOf, textOf } from './text'
import { pascal, plain, shown, singular } from './names'

/** A choice of a parameter, as it was found. */
export interface FoundChoice {
  key: string
  name: string
  by: string
  /** The choice is the whole parameter, and not a value inside it. */
  whole: boolean
  values: Literal[][]
  of: TypeNode[]
}

export interface Places {
  language: Language
  index: Index
  /** The types that have a place of their own. */
  shared: ReadonlyMap<string, string>
  /** Where a function has its card, by the id of its symbol. */
  cards: ReadonlyMap<string, string>
  /** The public functions by name, to know one that is inside an object. */
  functions?: ReadonlyMap<string, { key: string; href: string }>
}

const isAbsent = (type: TypeNode): boolean =>
  (type.kind === 'primitive' && (type.name === 'undefined' || type.name === 'never')) || (type.kind === 'union' && type.of.every(isAbsent))

const isNullType = (type: TypeNode): boolean => (type.kind === 'literal' && type.value === null) || (type.kind === 'primitive' && (type.name === 'undefined' || type.name === 'null'))

/** An optional field says by itself that its value can be absent. */
const present = (type: TypeNode): TypeNode => {
  if (type.kind !== 'union' || type.choice || type.written) return type
  const of = type.of.filter((part) => !isAbsent(part))
  return of.length === 1 ? of[0] : { ...type, of }
}

/** A name for a type of the language, or of its platform: `type Buffer = Buffer` says nothing. */
export const isAlias = (symbol: SurfaceSymbol | undefined): boolean => symbol?.type?.kind === 'external' && !symbol.type.args && symbol.type.name === symbol.name

/** Whether a type is generated from the contract: nobody wrote it in the code. */
const isGenerated = (type: TypeNode, index: Index): boolean => type.kind === 'ref' && index.get(type.id) !== undefined && !index.get(type.id)?.source

/** An object is an error by what it extends, or by its name when it extends nothing. */
export function isError(symbol: SurfaceSymbol, index: Index, seen = new Set<string>()): boolean {
  if (symbol.kind !== 'class' || seen.has(symbol.id)) return false
  seen.add(symbol.id)
  const also = (symbol.type?.kind === 'object' && symbol.type.also) || []
  const parents = also.flatMap((type) => (type.kind === 'ref' ? [index.get(type.id)] : [])).filter((item) => item !== undefined)
  const error = /(Error|Exception)(?![a-z])/
  if (also.some((type) => type.kind === 'external' && /^(Error|Exception|Throwable)$/.test(type.name))) return true
  return parents.length > 0 ? parents.some((item) => isError(item, index, seen)) : error.test(symbol.name)
}

export class Declarer {
  readonly types: TypeDoc[] = []
  readonly choices: FoundChoice[] = []
  private readonly shared = new Map<string, Link>()
  private readonly names = new Map<string, string>()
  /** The types with no name in the code: one shape is declared once. */
  private readonly shapes = new Map<string, { doc: TypeDoc; hints: Set<string>; uses: { name: string }[] }>()
  private readonly nominal = new Map<string, string>()
  private readonly symbols = new Map<string, string>()
  readonly parts = new Map<string, FoundChoice>()

  constructor(
    private readonly places: Places,
    /** The choices that are not written here, because each part has its own card. */
    private readonly splits: ReadonlySet<string> = new Set(),
    /** The names of a list. A type with no name in the code never takes one of them. */
    private readonly reserved: ReadonlySet<string> = new Set(),
  ) {}

  entry(client: string, callables: CallableDoc[], more: Partial<EntryDoc> = {}): EntryDoc {
    this.nameShapes()
    return { client, callables, types: this.types, shared: [...this.shared.values()].sort((a, b) => (a.name < b.name ? -1 : 1)), parts: [], ...more }
  }

  // Names

  /** A name that no other type of the card has. An equal type keeps the one that it has. */
  private claim(name: string, type: TypeNode, owner: string, invented = false): { name: string; fresh: boolean } {
    const content = canonical(type)
    for (let attempt = 0; ; attempt++) {
      const own = attempt === 0 ? name : attempt === 1 && owner && !name.startsWith(owner) ? `${owner}${name}` : `${name}${attempt + 1}`
      if (invented && this.reserved.has(own)) continue
      const taken = this.names.get(own)
      if (taken === content) return { name: own, fresh: false }
      if (taken === undefined) {
        this.names.set(own, content)
        return { name: own, fresh: true }
      }
    }
  }

  /** A shape that several fields share takes the words that their names end with: `taeModelSrc` and `vaeModelSrc` are a `ModelSrc`. */
  private nameShapes(): void {
    for (const { doc, hints, uses } of this.shapes.values()) {
      if (hints.size < 2) continue
      const words = [...hints].map((hint) => hint.match(/[A-Z][a-z]*|[0-9]+/g) ?? [hint])
      const common: string[] = []
      for (let at = 1; words.every((own) => own.at(-at) !== undefined && own.at(-at) === words[0].at(-at)); at++) common.unshift(words[0].at(-at) as string)
      const name = common.join('')
      if (!/^[A-Z]/.test(name) || this.reserved.has(name) || this.types.some((type) => type !== doc && type.name === name)) continue
      doc.name = name
      for (const use of uses) use.name = name
    }
    this.shapes.clear()
  }

  // Types

  private literalsOnly(type: TypeNode): boolean {
    return type.kind === 'literal' || type.kind === 'primitive' || (type.kind === 'union' && type.of.every((part) => this.literalsOnly(part)))
  }

  private isSmall(fields: readonly Field[]): boolean {
    return fields.length <= 3 && fields.every((field) => !field.description && !field.deprecated && !field.default && this.literalsOnly(field.type) && (field.type.kind !== 'union' || field.type.of.length <= 3))
  }

  /** `hint` is the name of the type when the code gives none. */
  expr(type: TypeNode, hint: string, owner = '', input = false): Expr {
    const written = type.written && { written: type.written }
    switch (type.kind) {
      case 'primitive':
        return { kind: 'primitive', name: type.name, ...written }
      case 'literal':
        return { kind: 'literal', value: type.value, ...written }
      case 'opaque':
        return { kind: 'opaque', text: type.text, ...written }
      case 'external':
        return { kind: 'external', name: type.name, ...(type.args && { args: type.args.map((arg) => this.expr(arg, hint, owner, input)) }), ...written }
      case 'array':
        return { kind: 'array', items: this.expr(type.items, singular(hint), owner, input), ...written }
      case 'tuple':
        return { kind: 'tuple', items: type.items.map((item, at) => this.expr(item, `${hint}${at + 1}`, owner, input)), ...written }
      case 'function':
        return { kind: 'function', signatures: type.signatures.map((signature) => this.signature(signature, hint, false)), ...written }
      case 'ref':
        return { ...this.reference(type.id, input), ...written }
      case 'union':
        return this.union(type, hint, owner, input)
      case 'object':
        return this.object(type, hint, owner, input)
    }
  }

  private object(type: Extract<TypeNode, { kind: 'object' }>, hint: string, owner: string, input: boolean): Expr {
    const written = type.written && { written: type.written }
    const fields = type.fields.filter((field) => !isAbsent(field.type))
    const map: Expr | undefined = type.index && { kind: 'map', key: this.expr(type.index.key, hint, owner, input), value: this.expr(type.index.value, singular(hint), hint, input) }
    const also = (type.also ?? []).map((item) => this.expr(item, hint, owner, input))
    if (fields.length === 0 && (map || also.length > 0)) {
      const all = [...also, ...(map ? [map] : [])]
      return { ...(all.length === 1 ? all[0] : { kind: 'all' as const, of: all }), ...written }
    }
    let own: Expr
    if (this.places.language.inlineObjects && !type.written?.name && this.isSmall(fields)) own = { kind: 'object', fields: this.fields(fields, hint, input) }
    else {
      const shape: TypeNode = { kind: 'object', fields: type.fields }
      const known = type.written?.name ? undefined : this.shapes.get(canonical(shape))
      const { name, fresh } = known ? { name: known.doc.name, fresh: false } : this.claim(type.written?.name ?? hint, shape, owner, !type.written?.name)
      const named = { kind: 'named' as const, name, ...(type.written?.cases && { written: { cases: type.written.cases } }) }
      own = named
      known?.hints.add(hint)
      known?.uses.push(named)
      if (fresh) {
        const doc: TypeDoc = { name, invented: !type.written?.name }
        this.types.push(doc)
        if (this.mirrors(shape, doc)) return also.length === 0 && !map ? own : { kind: 'all', of: [...also, own, ...(map ? [map] : [])] }
        if (!type.written?.name) this.shapes.set(canonical(shape), { doc, hints: new Set([hint]), uses: [named] })
        doc.fields = this.fields(fields, name, input)
        const like = this.places.language.nominal && type.written?.name ? this.likeOf(shape, name) : undefined
        if (like) {
          delete doc.fields
          doc.like = like
        }
      }
    }
    const all = [...also, own, ...(map ? [map] : [])]
    return all.length === 1 ? own : { kind: 'all', of: all }
  }

  /**
   * A generated type often repeats another one under a longer name, with all the
   * types inside it. One line says so, in place of all of them.
   */
  private mirrors(type: TypeNode, doc: TypeDoc): boolean {
    if (!this.places.language.nominal || doc.invented) return false
    const text = JSON.stringify(type)
    if (!text.includes('"written"') || !text.includes(doc.name)) return false
    const key = text.split(doc.name).join('~')
    const known = this.nominal.get(key)
    if (known === undefined) this.nominal.set(key, doc.name)
    else Object.assign(doc, { like: known, mirrors: true })
    return known !== undefined
  }

  /** Another type of the card with the same fields, whatever their types are called. */
  private likeOf(type: TypeNode, name: string): string | undefined {
    const key = JSON.stringify(type, (field, value) => (field === 'written' && value ? { cases: value.cases?.map((item: string) => item.split('.').pop()) } : value))
    const known = this.nominal.get(key)
    if (!known) this.nominal.set(key, name)
    return known
  }

  private union(type: Extract<TypeNode, { kind: 'union' }>, hint: string, owner: string, input: boolean): Expr {
    const written = type.written && { written: type.written }
    // A value that can be absent is a fact, and the reader sees it after the others.
    const given = type.of.filter((part) => !isAbsent(part))
    if (given.length === 0) return { kind: 'primitive', name: 'undefined' }
    const of = type.of.some((part) => part.kind === 'primitive' && part.name === 'undefined') ? [...given, { kind: 'primitive', name: 'undefined' } as const] : given
    const choice = type.choice
    if (type.written?.name) {
      const doc: TypeDoc = { name: type.written.name, invented: false }
      const named: Expr = { kind: 'named', name: doc.name, ...(type.written.cases && { written: { cases: type.written.cases } }) }
      if (this.types.some((item) => item.name === doc.name && item.mirrors)) return named
      if (!this.names.has(doc.name) && this.mirrors({ ...type, written: undefined }, doc)) {
        this.types.push(doc)
        return named
      }
    }
    const objects = of.filter((part) => part.kind === 'object' && !part.written?.name).length
    const parts = of.map((part) => {
      const value = choice?.values[type.of.indexOf(part)]?.[0]
      const name = value !== undefined ? `${hint}${pascal(String(value))}` : objects > 1 ? `${hint}${of.indexOf(part) + 1}` : hint
      return this.expr(part, name, owner, input)
    })
    const own: Expr = parts.length === 1 ? parts[0] : { kind: 'union', of: parts, ...written }
    if (!type.written?.name || parts.every(isNullExpr)) return own
    // A language with no union gives a name to each one.
    const { name, fresh } = this.claim(type.written.name, type, owner)
    if (fresh) this.types.push({ name, invented: false, type: { ...own, written: undefined } })
    return { kind: 'named', name, ...(type.written.cases && { written: { cases: type.written.cases } }) }
  }

  /** A public function inside an object: it has the name and the forms of call of one with a card. */
  private published(name: string, type: TypeNode): Expr | undefined {
    const known = type.kind === 'function' ? this.places.functions?.get(name) : undefined
    if (!known || type.kind !== 'function' || known.key !== functionKey(type.signatures)) return undefined
    this.shared.set(known.href, { name, href: known.href })
    return { kind: 'named', name: `typeof ${name}`, href: known.href }
  }

  private reference(id: string, input: boolean): Expr {
    const symbol = this.places.index.get(id)
    if (!symbol) return { kind: 'opaque', text: shown(id.replace(/^.*:/, '')) }
    const name = shown(symbol.name)
    if (isAlias(symbol)) return { kind: 'external', name }
    const place = this.places.shared.get(id)
    // A type of the same card.
    if (place === '') return { kind: 'named', name }
    if (place) {
      this.shared.set(id, { name, href: place })
      return { kind: 'named', name, href: place }
    }
    const known = this.symbols.get(id)
    if (known) return { kind: 'named', name: known }
    if (!symbol.type && !symbol.members) return { kind: 'named', name }
    const own = this.claim(name, { kind: 'ref', id }, '').name
    this.symbols.set(id, own)
    const at = this.types.length
    const doc = this.symbol(symbol, own, input)
    this.types.splice(at, 0, doc)
    return { kind: 'named', name: own }
  }

  /** The object that the card is about. A type that names it again does not repeat it. */
  subject(symbol: SurfaceSymbol): TypeDoc {
    const name = shown(symbol.name)
    this.claim(name, { kind: 'ref', id: symbol.id }, '')
    this.symbols.set(symbol.id, name)
    return this.symbol(symbol, name)
  }

  /** The declaration of a symbol: a type, a class or an object. */
  symbol(symbol: SurfaceSymbol, name = shown(symbol.name), input = false): TypeDoc {
    const doc: TypeDoc = { name, invented: false, ...this.about(symbol) }
    const type = symbol.type && (input ? lifted(symbol.type) : symbol.type)
    if (type?.kind === 'object' && !(type.fields.length === 0 && type.index)) {
      doc.fields = this.fields(type.fields, name, input)
      if (type.also) doc.also = type.also.map((item) => this.expr(item, name, name, input))
      if (type.index) doc.also = [...(doc.also ?? []), { kind: 'map', key: this.expr(type.index.key, name, name, input), value: this.expr(type.index.value, singular(name), name, input) }]
    } else if (type) {
      const choice = input && isChoice(type) ? this.chosen(type, name, true) : undefined
      // Its parts are in other cards, and the card says where.
      if (!choice) doc.type = this.expr(type.written ? { ...type, written: undefined } : type, name, name, input)
    }
    const constructors = symbol.kind === 'class' || symbol.kind === 'object' ? (symbol.signatures ?? []) : []
    const fields = new Map((doc.fields ?? []).map((field) => [field.name, field]))
    for (const signature of constructors) for (const param of this.fields(signature.params, name, input)) {
      const field = fields.get(param.name)
      // What the constructor accepts is what the reader writes.
      if (field) Object.assign(field, { optional: param.optional, default: param.default ?? field.default, description: field.description ?? param.description, by: param.by })
    }
    const other = constructors.filter(({ params }) => params.length > 0 && !params.every((param) => fields.has(param.name)))
    if (other.length > 0) doc.constructors = other.map((signature) => this.signature(signature, name, input))
    const members = this.members(symbol)
    if (members.methods.length > 0) doc.methods = members.methods.map((item) => this.callable(item))
    if (members.links.length > 0) doc.links = members.links
    return doc
  }

  /** The methods of an object: the ones with a card of their own are links. */
  private members(symbol: SurfaceSymbol): { methods: SurfaceSymbol[]; links: Link[] } {
    const methods: SurfaceSymbol[] = []
    const links: Link[] = []
    for (const id of symbol.members ?? []) {
      const item = this.places.index.get(id)
      // The methods of a type that is not exported are not exported either, and the reader still calls them.
      if (!item || (symbol.exported && !item.exported)) continue
      const href = this.places.cards.get(id)
      if (href) links.push({ name: item.name, href })
      else methods.push(item)
    }
    return { methods, links }
  }

  // Fields and functions

  private about(item: { description?: string; deprecated?: SurfaceSymbol['deprecated'] }) {
    const description = textOf(item.description)
    return { ...(description && { description }), ...(item.deprecated && { deprecated: deprecationOf(item.deprecated) }) }
  }

  fields(fields: readonly (Field | Param)[], owner: string, input: boolean): FieldDoc[] {
    return fields
      .filter((field) => !isAbsent(field.type))
      .map((field) => {
        const given = field.optional ? present(field.type) : field.type
        const own = input ? lifted(given) : given
        const bare = own.kind === 'union' && !own.choice ? own.of.filter((part) => !isNullType(part)) : []
        const target = bare.length === 1 && isChoice(bare[0]) ? bare[0] : own
        const siblings = fields.some(({ name }) => isChoice(target) && plain(name) === plain(target.choice.by))
        // A parameter that is a choice by itself is the whole value of the reader.
        const whole = isChoice(target) && !siblings && owner === ''
        const chosen = !input ? undefined : isChoice(target) ? this.chosen(target, field.name, whole) : this.known(target, field.name)
        const type = chosen ?? this.published(field.name, own) ?? this.expr(own, pascal(field.name), owner, input)
        const conflict = conflictOf(field)
        return {
          name: field.name,
          type,
          optional: field.optional,
          ...(field.default !== undefined && { default: field.default }),
          ...this.about(field),
          ...(field.async && { async: true }),
          ...(field.throws && { throws: true }),
          ...('by' in field && field.by && { by: field.by }),
          ...(conflict && { conflict }),
        }
      })
  }

  /** Records a choice. Returns its name when its parts have cards of their own. */
  private chosen(type: Extract<TypeNode, { kind: 'union' }>, name: string, whole: boolean): Expr | undefined {
    const choice = type.choice
    if (!choice) return undefined
    const key = choiceKey(name, choice.by)
    const found: FoundChoice = { key, name, by: choice.by, whole, values: choice.values, of: type.of }
    if (!this.choices.some((item) => item.key === key)) this.choices.push(found)
    if (!this.splits.has(key)) return undefined
    const known = this.parts.get(key)
    // The same choice twice in a card, as in two forms of a function: every value stays.
    if (known) {
      const missing = choice.values.flatMap((values, at) => (known.values.some((own) => own.some((value) => values.includes(value))) || (values.length === 0 && known.values.some((own) => own.length === 0)) ? [] : [at]))
      this.parts.set(key, { ...known, values: [...known.values, ...missing.map((at) => choice.values[at])], of: [...known.of, ...missing.map((at) => type.of[at])] })
    } else this.parts.set(key, found)
    return this.partName(found)
  }

  /** No type of the card can have the name of a choice that is in other cards: the reader would take it for the choice. */
  private partName({ key, name }: FoundChoice): Expr {
    return { kind: 'named', name: this.claim(pascal(name), { kind: 'opaque', text: key, reason: 'choice' }, '').name }
  }

  /** The parts of a choice that has its own cards, in a place where nothing says which one it is. */
  private known(type: TypeNode, name: string): Expr | undefined {
    if (type.kind !== 'union') return undefined
    for (const found of this.parts.values()) {
      if (plain(found.name) !== plain(name)) continue
      const parts = new Set(found.of.map((part) => canonical(part)))
      if (type.of.filter((part) => !isNullType(part)).every((part) => parts.has(canonical(part)))) return this.partName(found)
    }
    return undefined
  }

  signature(signature: Signature, owner: string, input = true): SignatureDoc {
    const description = textOf(signature.description)
    const returnsDescription = textOf(signature.returnsDescription)
    return {
      ...(description && { description }),
      ...(signature.deprecated && { deprecated: deprecationOf(signature.deprecated) }),
      params: this.fields(signature.params, input ? '' : owner, input),
      returns: this.expr(signature.returns, 'Result', owner),
      ...(returnsDescription && { returnsDescription }),
      ...(signature.async && { async: true }),
      ...(signature.throws && { throws: true }),
    }
  }

  private sameAs(param: Param, model: SurfaceSymbol): Param {
    const name = param.type.kind === 'ref' ? shown(this.places.index.get(param.type.id)?.name ?? '') : ''
    return { ...param, type: { kind: 'external', name }, description: [param.description, `The generated type of the contract. Its fields are the options of \`${model.call ?? model.name}\`.`].filter(Boolean).join(' ') }
  }

  /** A function. `instead` has the texts of the same function, when this one has none. */
  callable(symbol: SurfaceSymbol, instead?: SurfaceSymbol, beside: readonly SurfaceSymbol[] = []): CallableDoc {
    // A function beside this one has the same options, written by hand: the generated type is not copied.
    const written = (item: SurfaceSymbol) => (item.signatures ?? []).some(({ params }) => params.length > 1 && !params.some(({ type }) => isGenerated(type, this.places.index)))
    const model = beside.find((item) => item !== symbol && written(item))
    const given = symbol.signatures ?? []
    const signatures = model ? given.map((signature) => ({ ...signature, params: signature.params.map((param) => (isGenerated(param.type, this.places.index) ? this.sameAs(param, model) : param)) })) : given
    const own = signatures.filter(({ params }) => !params.some(({ type }) => isGenerated(type, this.places.index)))
    const shownOnes = own.length > 0 ? own : signatures
    const name = pascal(shown(symbol.name))
    const about = this.about({ description: symbol.description ?? instead?.description, deprecated: symbol.deprecated })
    const docs = shownOnes.map((signature) => this.signature(signature, name))
    // With one text for every form, it is the one of the function.
    for (const item of docs) if (item.description === about.description) delete item.description
    return {
      id: symbol.id,
      call: shown(symbol.call ?? symbol.name),
      ...about,
      signatures: docs,
      generated: signatures
        .filter((signature) => !shownOnes.includes(signature))
        .flatMap(({ params }) => params.flatMap(({ type }) => (type.kind === 'ref' && isGenerated(type, this.places.index) ? [shown(this.places.index.get(type.id)?.name ?? '')] : []))),
      throws: symbol.throws?.map(({ type, description }) => ({ ...(type && { type }), ...(textOf(description) && { description: textOf(description) }) })) ?? null,
    }
  }
}

/** What tells a function from another one: its forms of call, without their texts. */
export const functionKey = (signatures: readonly Signature[]): string =>
  JSON.stringify(signatures.map(({ params, returns }) => ({ params, returns })), (field, value) => (field === 'description' || field === 'deprecated' ? undefined : value))

const isNullExpr = (type: Expr): boolean => type.kind === 'literal' && type.value === null

/** Every symbol that a card reaches, through types and not through functions that have a card. */
export function reachedFrom(symbols: readonly SurfaceSymbol[], index: Index, cards: ReadonlySet<string>): Set<string> {
  const seen = new Set<string>()
  const pending = [...symbols]
  while (pending.length > 0) {
    const symbol = pending.pop() as SurfaceSymbol
    for (const id of refsOf(symbol)) {
      if (seen.has(id) || cards.has(id)) continue
      const target = index.get(id)
      if (!target) continue
      seen.add(id)
      pending.push(target)
    }
  }
  return seen
}

/** The choices of a type, at any depth, to know whether one is there. */
export function hasChoice(type: TypeNode): boolean {
  let found = false
  walk(type, (node) => void (isChoice(node) && (found = true)))
  return found
}
