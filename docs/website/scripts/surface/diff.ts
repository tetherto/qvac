/**
 * Compares two surfaces of the same entry, and says what each change means for
 * who already uses the package.
 *
 * - `breaking`: code that works today can stop working.
 * - `additive`: something new, which existing code can ignore.
 * - `default`: the same call can behave in another way.
 * - `doc-only`: only the texts changed.
 */
import { canonical } from './hash'
import { indexOf, type Index } from './ids'
import type { Field, Param, Signature, Surface, SurfaceSymbol, TypeNode } from './ir'

export type ChangeClass = 'breaking' | 'additive' | 'default' | 'doc-only'

export interface Change {
  /** The symbol, parameter or field that changed. */
  id: string
  symbol: string
  class: ChangeClass
  message: string
}

/** Who gives the value: the reader (`in`), the package (`out`), or both. */
type Direction = 'in' | 'out' | 'both'

const same = (a: unknown, b: unknown) => canonical(a) === canonical(b)

/** In which direction each named type is used. */
function directions(index: Index): Map<string, Direction> {
  const found = new Map<string, Direction>()
  const visit = (type: TypeNode, way: Direction): void => {
    if (type.kind === 'ref') {
      const known = found.get(type.id)
      if (known === way || known === 'both') return
      const next = known ? both(known, way) : way
      found.set(type.id, next)
      const target = index.get(type.id)?.type
      if (target) visit(target, next)
    } else if (type.kind === 'object') {
      type.fields.forEach((field) => visit(field.type, way))
      type.also?.forEach((item) => visit(item, way))
      if (type.index) visit(type.index.value, way)
    } else if (type.kind === 'array') visit(type.items, way)
    else if (type.kind === 'tuple') type.items.forEach((item) => visit(item, way))
    else if (type.kind === 'union') type.of.forEach((item) => visit(item, way))
    else if (type.kind === 'external') type.args?.forEach((item) => visit(item, way))
    else if (type.kind === 'function') {
      // The reader writes a callback, so its parameters come from the package.
      const other = way === 'both' ? 'both' : way === 'in' ? 'out' : 'in'
      for (const { params, returns } of type.signatures) {
        params.forEach((param) => visit(param.type, other))
        visit(returns, way)
      }
    }
  }
  for (const { signatures = [], responses = [] } of index.values()) {
    for (const { params, returns } of signatures) {
      params.forEach((param) => visit(param.type, 'in'))
      visit(returns, 'out')
    }
    for (const { type } of responses) if (type) visit(type, 'out')
  }
  return found
}

/** The direction of a type that is used in two places. */
function both(a: Direction | undefined, b: Direction | undefined): Direction {
  if (a && b) return a === b ? a : 'both'
  return a ?? b ?? 'both'
}

class Comparison {
  readonly changes: Change[] = []
  constructor(private readonly symbol: string) {}

  private add(id: string, kind: ChangeClass, message: string): void {
    this.changes.push({ id, symbol: this.symbol, class: kind, message })
  }

  texts(id: string, before: Pick<Field, 'description' | 'deprecated'>, after: Pick<Field, 'description' | 'deprecated'>): void {
    if (!same({ description: before.description }, { description: after.description })) {
      this.add(id, 'doc-only', 'the description changed')
    }
    if (!same(before.deprecated, after.deprecated)) {
      this.add(id, 'doc-only', after.deprecated ? 'is deprecated' : 'is no longer deprecated')
    }
  }

  private waits(id: string, before: Pick<Field, 'async' | 'throws'>, after: Pick<Field, 'async' | 'throws'>): void {
    if (before.async !== after.async) this.add(id, 'breaking', after.async ? 'is now waited for' : 'is no longer waited for')
    if (before.throws !== after.throws) this.add(id, 'breaking', after.throws ? 'can now fail' : 'can no longer fail')
  }

  fields(id: string, before: readonly Field[], after: readonly Field[], way: Direction): void {
    const old = new Map(before.map((field) => [field.name, field]))
    for (const field of after) {
      const at = `${id}.${field.name}`
      const was = old.get(field.name)
      old.delete(field.name)
      if (!was) {
        const free = field.optional || way === 'out'
        this.add(at, free ? 'additive' : 'breaking', free ? 'was added' : 'was added, and is required')
        continue
      }
      if (was.optional && !field.optional) {
        this.add(at, way === 'out' ? 'additive' : 'breaking', 'is now required')
      } else if (!was.optional && field.optional) {
        this.add(at, way === 'in' ? 'additive' : 'breaking', 'is now optional')
      }
      if (was.default !== field.default) {
        this.add(at, 'default', `the default was ${was.default ?? 'not declared'} and is ${field.default ?? 'not declared'}`)
      }
      if ((was as Param).by !== (field as Param).by) this.add(at, 'breaking', 'is given in another way')
      this.waits(at, was, field)
      this.texts(at, was, field)
      this.type(at, was.type, field.type, way)
    }
    for (const name of old.keys()) this.add(`${id}.${name}`, 'breaking', 'was removed')
  }

  type(id: string, before: TypeNode, after: TypeNode, way: Direction): void {
    if (same(before, after)) return
    if (!same(before.written, after.written)) {
      const name = ({ written }: TypeNode) => [...(written?.cases ?? []), ...(written?.name ? [written.name] : [])].join(' > ') || 'nothing of its own'
      this.add(id, 'breaking', `was written as ${name(before)} and is ${name(after)}`)
      return this.type(id, { ...before, written: undefined }, { ...after, written: undefined }, way)
    }
    if (before.kind === 'object' && after.kind === 'object') {
      this.fields(id, before.fields, after.fields, way)
      const [old, now] = [before.also ?? [], after.also ?? []]
      if (old.length === now.length) old.forEach((part, at) => this.type(id, part, now[at], way))
      else this.add(id, 'breaking', 'the type changed')
      if (!same(before.index, after.index)) this.add(id, 'breaking', 'the type of its values changed')
      return
    }
    if (before.kind === 'array' && after.kind === 'array') return this.type(id, before.items, after.items, way)
    if (before.kind === 'function' && after.kind === 'function') {
      // The reader writes the callback, so the two directions change places.
      const other = way === 'in' ? 'out' : way === 'out' ? 'in' : 'both'
      return this.signatures(id, before.signatures, after.signatures, other, way)
    }
    if (before.kind === 'external' && after.kind === 'external' && before.name === after.name) {
      const [old, now] = [before.args ?? [], after.args ?? []]
      if (old.length === now.length) return old.forEach((arg, at) => this.type(id, arg, now[at], way))
    }
    if (before.kind === 'union' && after.kind === 'union' && before.choice && before.choice.by === after.choice?.by) {
      return this.parts(id, before, after, way)
    }
    const parts = (type: TypeNode) => new Set((type.kind === 'union' ? type.of : [type]).map((item) => canonical(item)))
    const [old, now] = [parts(before), parts(after)]
    const lost = [...old].some((item) => !now.has(item))
    if (!lost) this.add(id, 'additive', 'accepts more types than before')
    else this.add(id, 'breaking', 'the type changed')
  }

  /** Two choices by the same field: each part is compared with the one of the same value. */
  private parts(
    id: string,
    before: Extract<TypeNode, { kind: 'union' }>,
    after: Extract<TypeNode, { kind: 'union' }>,
    way: Direction,
  ): void {
    const by = after.choice!.by
    const keyed = (type: Extract<TypeNode, { kind: 'union' }>) =>
      new Map(type.choice!.values.flatMap((values, at) => (values.length > 0 ? values : ['*']).map((value) => [String(value), type.of[at]] as const)))
    const [old, now] = [keyed(before), keyed(after)]
    for (const [value, part] of now) {
      const was = old.get(value)
      if (!was) this.add(`${id}#${by}=${value}`, 'additive', 'was added')
      else this.type(`${id}#${by}=${value}`, was, part, way)
    }
    for (const value of old.keys()) if (!now.has(value)) this.add(`${id}#${by}=${value}`, 'breaking', 'was removed')
  }

  signatures(
    id: string,
    before: readonly Signature[],
    after: readonly Signature[],
    params: Direction = 'in',
    returns: Direction = 'out',
  ): void {
    if (before.length !== after.length) {
      const kept = before.every((signature) => after.some((other) => same(signature, other)))
      this.add(id, kept ? 'additive' : 'breaking', kept ? 'has a new form of call' : 'the forms of call changed')
      return
    }
    before.forEach((old, at) => {
      const now = after[at]
      this.texts(id, old, now)
      this.waits(id, old, now)
      this.fields(id, old.params, now.params, params)
      const order = (list: Signature) => list.params.filter((param) => !param.in).map((param) => param.name)
      const common = order(old).filter((name) => order(now).includes(name))
      if (order(now).filter((name) => common.includes(name)).join() !== common.join()) {
        this.add(id, 'breaking', 'the order of the parameters changed')
      } else if (order(now).slice(0, common.length).join() !== common.join()) {
        this.add(id, 'breaking', 'a new parameter comes before the existing ones')
      }
      for (const param of now.params) {
        const was = old.params.find(({ name }) => name === param.name)
        if (was && was.flags !== param.flags) this.add(`${id}.${param.name}`, 'breaking', 'is written in another way')
      }
      if (!same({ description: old.returnsDescription }, { description: now.returnsDescription })) {
        this.add(id, 'doc-only', 'the description of the returned value changed')
      }
      this.type(`${id}.returns`, old.returns, now.returns, returns)
    })
  }

  symbols(before: SurfaceSymbol, after: SurfaceSymbol, way: Direction): void {
    const { id } = after
    this.texts(id, before, after)
    if (before.call !== after.call) this.add(id, 'breaking', `is now called as ${after.call ?? after.name}`)
    if (before.exported !== after.exported) {
      this.add(id, after.exported ? 'additive' : 'breaking', after.exported ? 'is now exported' : 'is no longer exported')
    }
    this.signatures(id, before.signatures ?? [], after.signatures ?? [])
    if (before.type && after.type) this.type(id, before.type, after.type, way)
    else if (before.type || after.type) this.add(id, 'breaking', 'the type changed')
    if (!same(before.throws, after.throws)) this.add(id, 'doc-only', 'the declared errors changed')
    if (before.group !== after.group) this.add(id, 'doc-only', `is now in the group ${after.group ?? '(none)'}`)
    const old = new Map((before.responses ?? []).map((response) => [response.status, response]))
    for (const response of after.responses ?? []) {
      const at = `${id}.${response.status}`
      const was = old.get(response.status)
      old.delete(response.status)
      if (!was) this.add(at, 'additive', 'was added')
      else {
        this.texts(at, was, response)
        if (was.type && response.type) this.type(at, was.type, response.type, 'out')
        else if (was.type || response.type) this.add(at, was.type ? 'breaking' : 'additive', 'the body changed')
      }
    }
    for (const status of old.keys()) this.add(`${id}.${status}`, 'breaking', 'was removed')
  }
}

const key = (a: Change, b: Change) => (a.id < b.id ? -1 : a.id > b.id ? 1 : a.message < b.message ? -1 : 1)

/** Every change from one surface to another. Members are compared on their own. */
export function diff(before: Pick<Surface, 'symbols'>, after: Pick<Surface, 'symbols'>): Change[] {
  const [old, now] = [indexOf(before), indexOf(after)]
  const [oldWays, ways] = [directions(old), directions(now)]
  const changes: Change[] = []
  for (const [id, symbol] of now) {
    const was = old.get(id)
    if (!was) changes.push({ id, symbol: id, class: 'additive', message: 'was added' })
    else if (!same(was, symbol)) {
      const comparison = new Comparison(id)
      // A constant is given by the package. Of a type that no function uses, nothing is known.
      const way = symbol.kind === 'const' ? 'out' : both(oldWays.get(id), ways.get(id))
      comparison.symbols(was, symbol, way)
      const members = (item: SurfaceSymbol) => new Set(item.members ?? [])
      const known = same([...members(was)].sort(), [...members(symbol)].sort())
      if (comparison.changes.length === 0 && known) {
        changes.push({ id, symbol: id, class: 'breaking', message: 'changed in a way that is not classified' })
      }
      changes.push(...comparison.changes)
    }
  }
  for (const id of old.keys()) {
    if (!now.has(id)) changes.push({ id, symbol: id, class: 'breaking', message: 'was removed' })
  }
  return changes.sort(key)
}
