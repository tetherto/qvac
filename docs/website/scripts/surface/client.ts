/**
 * What the adapters of the clients of a contract share. Their sources name
 * types that are generated from the contract, and leave some options open: both
 * are described here with the contract, with the names of each language.
 */
import type { Contract } from './contract'
import type { Generated } from './generated'
import { canonical } from './hash'
import { symbolId } from './ids'
import { opaque, primitive, union, walk, type Choice, type Field, type Param, type Signature, type SurfaceSymbol, type TypeNode } from './ir'
import { typeOf, type Generated as Form } from './json-schema'

export interface Language {
  /** How the language writes the name of a field of the contract. */
  field: (name: string) => string
  /** The types that accept any value. */
  open: ReadonlySet<string>
}

/** A function as an adapter reads it. */
export interface Source {
  symbol: SurfaceSymbol
  /** The names in its body, and then in the ones of the functions that it calls, by distance. */
  uses: string[][]
}

const isOpen = (type: TypeNode): boolean => {
  let found = false
  walk(type, (node) => {
    if (node.kind === 'opaque') found = true
  })
  return found
}

const hasFields = (type: TypeNode): boolean => {
  let found = false
  walk(type, (node) => {
    if (node.kind === 'object' || node.kind === 'ref') found = true
  })
  return found
}

const distinct = (types: readonly TypeNode[]): TypeNode[] => [...new Map(types.map((type) => [canonical(type), type])).values()]

export class Client {
  readonly symbols = new Map<string, SurfaceSymbol>()
  /** The types and classes that the sources declare, by name. */
  readonly declared = new Map<string, string>()
  private readonly requests = new Map<string, TypeNode>()
  private readonly functions = new Map<string, string>()

  constructor(
    private readonly prefix: string,
    private readonly contract: Contract | undefined,
    private readonly language: Language,
    private readonly source?: Generated,
  ) {
    for (const { name, progress } of contract?.methods ?? []) {
      for (const own of [name, ...(progress ? [`${name}WithProgress`] : [])]) this.functions.set(language.field(own), name)
    }
  }

  add(symbol: SurfaceSymbol): void {
    this.symbols.set(symbol.id, symbol)
  }

  // Types

  /** A type as the source writes it, where every name is `external`, with its names resolved. */
  resolve(type: TypeNode): TypeNode {
    switch (type.kind) {
      case 'external':
        return this.named(type.name, type.args?.map((arg) => this.resolve(arg)))
      case 'array':
        return { ...type, items: this.resolve(type.items) }
      case 'tuple':
        return { ...type, items: type.items.map((item) => this.resolve(item)) }
      case 'union':
        return { ...union(type.of.map((part) => this.resolve(part))), ...(type.written && { written: type.written }) }
      case 'object':
        return {
          ...type,
          fields: type.fields.map((field) => ({ ...field, type: this.resolve(field.type) })),
          ...(type.index && { index: { key: this.resolve(type.index.key), value: this.resolve(type.index.value) } }),
        }
      case 'function':
        return { ...type, signatures: type.signatures.map((signature) => this.signature(signature)) }
      default:
        return type
    }
  }

  signature(signature: Signature): Signature {
    return { ...signature, params: signature.params.map((param) => ({ ...param, type: this.resolve(param.type) })), returns: this.resolve(signature.returns) }
  }

  private named(name: string, args?: TypeNode[]): TypeNode {
    if (this.language.open.has(name)) return opaque(name, 'the source accepts any value')
    const id = this.declared.get(name)
    if (id) return { kind: 'ref', id }
    return this.generated(name) ?? { kind: 'external', name, ...(args && { args }) }
  }

  /** A type that the client generates from the contract, by its title. */
  generated(title: string): TypeNode | undefined {
    const found = this.contract?.titled(title)
    if (!found) return undefined
    const id = symbolId(this.prefix, 'type', title)
    if (!this.symbols.has(id)) {
      const item: SurfaceSymbol = { id, kind: 'type', name: title, exported: true }
      this.add(item)
      item.type = this.described(found.schema, found.file, this.contract?.receiving(title) !== undefined, this.source?.named(title, id))
    }
    return { kind: 'ref', id }
  }

  /** A schema of the contract, with the names of the language. */
  private described(schema: unknown, file: string, choices: boolean, own?: Form): TypeNode {
    return this.rename(
      typeOf(
        schema,
        {
          choices,
          ref: (pointer) => {
            const found = this.contract?.at(pointer, file)
            const title = (found?.schema as { title?: string } | undefined)?.title
            return (title && this.generated(title)) || opaque(pointer, 'the contract does not define it')
          },
        },
        own,
      ),
    )
  }

  private rename(type: TypeNode): TypeNode {
    const fields = (own: readonly Field[]) => own.map((field) => ({ ...field, name: this.language.field(field.name), type: this.rename(field.type) }))
    switch (type.kind) {
      case 'object':
        return { ...type, fields: fields(type.fields), ...(type.index && { index: { key: type.index.key, value: this.rename(type.index.value) } }) }
      case 'array':
        return { ...type, items: this.rename(type.items) }
      case 'tuple':
        return { ...type, items: type.items.map((item) => this.rename(item)) }
      case 'union':
        return { ...type, of: type.of.map((part) => this.rename(part)), ...(type.choice && { choice: { ...type.choice, by: this.language.field(type.choice.by) } }) }
      default:
        return type
    }
  }

  // Methods of the contract

  /** The methods behind a function: the nearest ones in what it calls. */
  calls(uses: readonly (readonly string[])[]): string[] {
    for (const names of uses) {
      const found = names.flatMap((name) => this.functions.get(name) ?? this.contract?.receiving(name) ?? [])
      if (found.length > 0) return [...new Set(found)].sort()
    }
    return []
  }

  private request(method: string): TypeNode | undefined {
    if (!this.requests.has(method)) {
      const own = this.contract?.methods.find(({ name }) => name === method)
      const found = own && this.contract?.at(own.requestSchema, '')
      if (found?.schema === undefined) return undefined
      this.requests.set(method, this.described(found.schema, found.file, true))
    }
    return this.requests.get(method)
  }

  /** The type that the contract gives to an option. One for each part, when another parameter selects the part. */
  private option(method: string, name: string, params: ReadonlySet<string>): Field | undefined {
    const fields: Field[] = []
    let chosen: { of: Field[]; choice: Choice } | undefined
    const visit = (type: TypeNode | undefined): void => {
      if (type?.kind === 'ref') visit(this.symbols.get(type.id)?.type)
      else if (type?.kind === 'object') fields.push(...type.fields.filter((field) => field.name === name))
      else if (type?.kind === 'union') {
        const own = type.choice && params.has(type.choice.by) && type.choice.by !== name
          ? type.of.map((part) => (part.kind === 'object' ? part.fields.find((field) => field.name === name) : undefined))
          : []
        const at = own.flatMap((field, index) => (field ? [index] : []))
        if (type.choice && at.length > 1 && distinct(at.map((index) => own[index]!.type)).length > 1) {
          chosen ??= { of: at.map((index) => own[index]!), choice: { by: type.choice.by, values: at.map((index) => type.choice!.values[index]) } }
        }
        type.of.forEach(visit)
      }
    }
    visit(this.request(method))
    if (chosen) return { name, optional: chosen.of.some(({ optional }) => optional), type: { kind: 'union', of: chosen.of.map((field) => field.type), choice: chosen.choice } }
    if (fields.length === 0) return undefined
    const types = distinct(fields.map((field) => field.type)).filter((type) => type.kind !== 'primitive' || type.name !== 'never')
    if (types.length === 0) return undefined
    // What only some parts say is not true of the option.
    const [{ description, default: value, deprecated }] = fields
    const shared = (is: (field: Field) => boolean) => fields.every(is)
    return {
      name,
      type: union(types),
      optional: fields.some(({ optional }) => optional),
      ...(description && shared((field) => field.description === description) && { description }),
      ...(value && shared((field) => field.default === value) && { default: value }),
      ...(deprecated && shared((field) => field.deprecated !== undefined) && { deprecated }),
    }
  }

  /** Describes with the contract what the source of a function leaves open. */
  fill(symbol: SurfaceSymbol, named?: string): void {
    const [method, ...others] = symbol.calls ?? []
    for (const signature of symbol.signatures ?? []) {
      const names = new Set(signature.params.map((param) => param.name))
      signature.params = signature.params.flatMap((param): Param[] => {
        // With several methods, the contract does not say which one an option is for.
        const known = method && others.length === 0 ? method : undefined
        if (param.name === named) return known ? this.rest(known, param, names) : [param]
        const option = known && this.option(known, param.name, names)
        const description = param.description ?? (option ? option.description : undefined)
        const text = description ? { description } : {}
        if (!isOpen(param.type)) return [{ ...param, ...text }]
        // A type that accepts anything, with a text that says what: the contract has only what is sent after it is converted.
        if (param.type.kind === 'opaque' && (param.description || !option) && description && !(option && hasFields(option.type))) return [{ ...param, ...text, type: primitive('unknown') }]
        return [{ ...param, ...text, ...(option && { type: option.type, from: 'contract' as const }) }]
      })
    }
  }

  /** The options that a function passes on without naming them. */
  private rest(method: string, param: Param, names: ReadonlySet<string>): Param[] {
    const all = new Map<string, boolean>()
    const visit = (type: TypeNode | undefined): void => {
      if (type?.kind === 'object') for (const { name, optional } of type.fields) all.set(name, (all.get(name) ?? false) || optional)
      else if (type?.kind === 'union') type.of.forEach(visit)
    }
    visit(this.request(method))
    const constant = (type: TypeNode) => type.kind === 'literal'
    const params = [...all].flatMap(([name, optional]): Param[] => {
      const own = names.has(name) ? undefined : this.option(method, name, names)
      return own && !constant(own.type) ? [{ name, type: own.type, optional, ...(own.default && { default: own.default }), ...(own.description && { description: own.description }), from: 'contract', ...(param.by && { by: param.by }) }] : []
    })
    return params.length > 0 ? params : [param]
  }
}
