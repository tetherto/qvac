/**
 * What the adapters of Kotlin and of Swift share: the syntax tree of a file, the
 * form in which both describe what a file declares, and how that becomes the
 * surface. No tool of the two languages is needed.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import * as path from 'node:path'
import { parse, registerDynamicLanguage, type SgNode } from '@ast-grep/napi'
import { SurfaceError, type Entry } from './adapters/adapter'
import { Client, type Language } from './client'
import type { Contract } from './contract'
import { Generated } from './generated'
import { symbolId } from './ids'
import { union, type Deprecation, type Field, type Note, type Param, type Source, type SurfaceSymbol, type TypeNode } from './ir'

export type Node = SgNode

let registered = false
/** The tree of a text. `holes` are the parts that the grammar does not know, by what takes their place. */
export function treeOf(language: 'kotlin' | 'swift', text: string, holes: readonly [RegExp, string][] = []): Node {
  if (!registered) {
    const require = createRequire(import.meta.url)
    registerDynamicLanguage({ kotlin: require('@ast-grep/lang-kotlin'), swift: require('@ast-grep/lang-swift') })
    registered = true
  }
  // The same length, so that the lines and the columns stay.
  const known = holes.reduce((value, [pattern, place]) => value.replace(pattern, (found) => place.padEnd(found.length)), text)
  return parse(language, known).root()
}

export const named = (node: Node): Node[] => node.children().filter((child) => child.isNamed())
export const first = (node: Node, ...kinds: string[]): Node | undefined => named(node).find((child) => kinds.includes(String(child.kind())))
export const all = (node: Node, ...kinds: string[]): Node[] => named(node).filter((child) => kinds.includes(String(child.kind())))

/** Something that the source declares and that is not read: the first line of it, and its place. */
export interface Unread {
  text: string
  /** The type that it is in. */
  of?: string
  source: Source
}

/**
 * The parts of a file that the grammar, or the adapter, does not know. `known`
 * has the kinds of what a file and a body of a type declare. In the code of a
 * function only a part with a declaration counts: it can hide what follows.
 */
export function unreadIn(tree: Node, file: string, known: ReadonlySet<string>): Unread[] {
  const found: Unread[] = []
  const add = (node: Node, of?: string) => found.push({ ...(of && { of }), text: node.text().split('\n')[0].slice(0, 80), source: { file, line: node.range().start.line + 1 } })
  const visit = (node: Node, declares: boolean, code: boolean, of?: string): void => {
    let before = false
    for (const child of named(node)) {
      const kind = String(child.kind())
      const lost = declares ? !known.has(kind) : kind === 'ERROR' && (!code || DECLARES.test(child.text()))
      // The parts that follow one that is lost are the rest of it.
      if (lost && !before) add(child, of)
      before = lost && declares
      if (lost) continue
      const inside = /_body$/.test(kind) && declares === false ? first(node, 'type_identifier', 'user_type')?.text() : undefined
      visit(child, /^(class|enum_class|protocol)_body$/.test(kind), code || kind === 'function_body' || kind === 'computed_property', inside ?? of)
    }
  }
  visit(tree, true, false)
  return found
}
const DECLARES = /\b(fun|func|class|interface|object|struct|enum|protocol)\s+\w/

/** The text after the `=` that follows a parameter, or that is in it. */
export function defaultOf(items: readonly Node[], at: number): string | undefined {
  const next = items.slice(at + 1).find((item) => !/comment$/.test(String(item.kind())))
  const equals = next?.text() === '=' ? items.indexOf(next) : -1
  return equals < 0 ? undefined : items[equals + 1]?.text()
}

/** What an expression builds, when it is a call to a class: `Message("user")`. */
export function builtBy(node: Node | undefined): TypeNode | undefined {
  if (!node) return undefined
  const own = String(node.kind()) === 'call_expression' ? node : first(node, 'call_expression')
  const called = own && named(own)[0]
  return called && String(called.kind()) === 'simple_identifier' && /^[A-Z]/.test(called.text()) ? { kind: 'external', name: called.text() } : undefined
}

/** The files of a folder, in order. */
export const filesOf = (root: string, folder: string, extension: string): string[] =>
  readdirSync(path.join(root, folder), { recursive: true, encoding: 'utf-8' })
    .filter((file) => file.endsWith(extension))
    .map((file) => path.posix.join(folder, file.split(path.sep).join('/')))
    .sort()

export const textOf = (root: string, file: string): string => readFileSync(path.join(root, file), 'utf-8')

/** The files that the generator of a client writes from the contract. */
export function generatedBy(root: string, entry: Entry, extension: string): string[] {
  if (!entry.generated) throw new SurfaceError(`the entry "${entry.id}" has types of a contract, and does not say in \`generated\` where its package writes them`)
  const files = existsSync(path.join(root, entry.generated)) ? filesOf(root, entry.generated, extension) : []
  if (files.length === 0) throw new SurfaceError(`${entry.generated} has no sources. Its package writes them: run what \`prepare\` of the entry "${entry.id}" says`)
  return files
}

/** What a comment says of a function, and of each of its parameters. */
export interface Comment {
  description?: string
  params: Map<string, string>
  returns?: string
  throws: { type?: string; description?: string }[]
}

/** Reads the tags of a comment. `tag` splits a line that starts one. */
export function commentOf(text: string, tag: (line: string) => { kind: 'param' | 'returns' | 'throws' | 'other'; name?: string; text: string } | undefined): Comment {
  const comment: Comment = { params: new Map(), throws: [] }
  const body: string[] = []
  const later: (() => void)[] = []
  let add = (line: string): unknown => body.push(line)
  for (const line of text.split('\n')) {
    const found = tag(line)
    if (!found) {
      add(line)
      continue
    }
    const lines = [found.text]
    add = (next) => lines.push(next)
    const value = () => lines.join(' ').replace(/\s+/g, ' ').trim()
    later.push(() => {
      if (found.kind === 'param' && found.name) comment.params.set(found.name, value())
      if (found.kind === 'returns') comment.returns = value()
      if (found.kind === 'throws') comment.throws.push({ ...(found.name && { type: found.name }), ...(value() && { description: value() }) })
    })
  }
  later.forEach((run) => run())
  const description = body.join('\n').trim()
  if (description) comment.description = description
  return comment
}

export interface Callable {
  name: string
  open: boolean
  comment: Comment
  deprecated?: Deprecation
  params: Param[]
  /** The name that a reader writes, by the one of the parameter in the body, where they differ. */
  labels?: ReadonlyMap<string, string>
  returns: TypeNode
  async?: boolean
  throws?: boolean
  /** The function that gives its result, when the source does not say what it returns. */
  gives?: string
  /** The names of types in its body, the methods that it calls of a client, and the functions of its package. */
  body: { types: string[]; client: string[]; own: string[] }
  source: Source
}

export interface Property extends Field {
  open: boolean
}

export interface Declared {
  name: string
  kind: 'class' | 'type'
  open: boolean
  comment: Comment
  deprecated?: Deprecation
  supers: string[]
  fields: Property[]
  methods: Callable[]
  /** How to build it. Empty: only the package does. */
  constructors: Callable[]
  /** The type behind a name, and the cases of an enum. */
  type?: TypeNode
  source: Source
}

/** What is added to a type outside its declaration. */
export interface Extension {
  of: string
  fields: Property[]
  methods: Callable[]
}

export interface File {
  types: Declared[]
  functions: Callable[]
  extensions: Extension[]
  unread: Unread[]
}

export interface Options extends Language {
  prefix: string
  contract?: Contract
  /** The class that a reader starts from. */
  start?: string
  /** What the package generates from the contract. */
  generated?: readonly File[]
  /** How a reader builds an object of a class. */
  build: (name: string) => string
}

const waits = ({ async, throws }: Pick<Callable, 'async' | 'throws'>) => ({ ...(async && { async }), ...(throws && { throws }) })
const lower = (name: string) => name.replace(/^[A-Z]+(?=[A-Z][a-z])|^[A-Z]/, (start) => start.toLowerCase())

/** The contract and the comments name a parameter as the body does, and a reader writes its label. */
function relabel(form: SurfaceSymbol, labels: ReadonlyMap<string, string> | undefined): void {
  if (!labels?.size) return
  const label = (name: string) => labels.get(name) ?? name
  for (const signature of form.signatures ?? []) {
    signature.params = signature.params.map((param) => {
      const { type } = param
      const own = param.from === 'contract' && type.kind === 'union' && type.choice && signature.params.some(({ name }) => name === type.choice?.by)
      return { ...param, name: label(param.name), ...(own && { type: { ...type, choice: { ...type.choice!, by: label(type.choice!.by) } } }) }
    })
  }
}

/** The surface of what some files declare. */
export function assemble(files: readonly File[], options: Options): { symbols: SurfaceSymbol[]; notes: Note[] } {
  const generated = options.generated && new Generated(options.generated)
  const client = new Client(options.prefix, options.contract, options, generated)
  const notes: Note[] = [...files, ...(options.generated ?? [])].flatMap(({ unread }) => unread.filter(({ of }) => !of || !options.open.has(of)).map(({ text, source }) => ({ kind: 'syntax', message: `\`${text}\` is not read`, source })))
  const types = new Map(files.flatMap((file) => file.types.filter(({ name }) => !options.open.has(name))).map((type) => [type.name, { ...type, fields: [...type.fields], methods: [...type.methods] }]))
  const functions = files.flatMap((file) => file.functions)
  for (const { of, fields, methods } of files.flatMap((file) => file.extensions)) {
    const type = types.get(of)
    if (type) {
      type.fields.push(...fields)
      type.methods.push(...methods)
    } else if (!options.open.has(of)) functions.push(...methods.map((method) => ({ ...method, name: `${of}.${method.name}` })))
  }

  // The start takes what its parents have: a reader calls it there.
  const start = options.start ? types.get(options.start) : undefined
  const line = new Set<string>()
  const climb = (name: string): void => {
    const type = types.get(name)
    if (!type || line.has(name)) return
    line.add(name)
    type.supers.forEach(climb)
  }
  if (start) climb(start.name)
  const root = start && lower(start.name.replace(/^.*[a-z](?=[A-Z][a-z]+$)/, ''))

  // How a reader gets to an object: `client.models`, for the class of that property.
  const calls = new Map<string, string>()
  const reach = (name: string, call: string): void => {
    if (calls.has(name)) return
    calls.set(name, call)
    for (const field of types.get(name)?.fields ?? []) {
      if (field.open && field.type.kind === 'external' && types.get(field.type.name)?.methods.some(({ open }) => open)) reach(field.type.name, `${call}.${field.name}`)
    }
  }
  if (root) for (const name of line) reach(name, root)

  const shown = (type: Declared): boolean => type.open && !type.name.split('.').slice(0, -1).some((_, at, outer) => types.get(outer.slice(0, at + 1).join('.'))?.open === false)
  for (const type of types.values()) if (shown(type)) client.declared.set(type.name, symbolId(options.prefix, type.kind, type.name))

  const facts = (item: Pick<Declared, 'comment' | 'deprecated' | 'source'>) => ({
    exported: true,
    ...(item.comment.description && { description: item.comment.description }),
    ...(item.deprecated && { deprecated: item.deprecated }),
    source: item.source,
  })

  /** The names behind a function: in its body, and then in the functions of the package that it calls. */
  const uses = (item: Callable, owner?: Declared): string[][] => {
    const levels: string[][] = []
    const seen = new Set<Callable>()
    let level = [item]
    while (level.length > 0) {
      const next: Callable[] = []
      const names: string[] = []
      for (const { body } of level) {
        names.push(...body.types, ...body.client)
        for (const name of body.own) {
          const near = owner?.methods.filter((method) => method.name === name) ?? []
          next.push(...(near.length > 0 ? near : functions.filter((found) => found.name === name || found.name.endsWith(`.${name}`))))
        }
      }
      level.forEach((found) => seen.add(found))
      levels.push(names)
      level = next.filter((found) => !seen.has(found))
    }
    return levels
  }

  /** What a function returns: its own type, or the one of the function that it ends in. */
  const returns = (item: Callable, owner?: Declared): TypeNode => {
    if (!item.gives) return item.returns
    const near = (owner?.methods ?? functions).filter((found) => found.name === item.gives && !found.gives).map((found) => found.returns)
    return new Set(near.map((type) => JSON.stringify(type))).size === 1 ? near[0] : item.returns
  }

  /** One symbol for the functions of a name: each one is a form of it. */
  const callable = (items: readonly Callable[], symbol: Omit<SurfaceSymbol, 'exported'>, owner?: Declared): void => {
    const [main] = [...items].sort((a, b) => Number(!a.comment.description) - Number(!b.comment.description))
    const forms = items.map((item): SurfaceSymbol => {
      const methods = client.calls(uses(item, owner))
      const form: SurfaceSymbol = {
        ...symbol,
        exported: true,
        signatures: [
          client.signature({
            ...(items.length > 1 && item.comment.description && { description: item.comment.description }),
            params: item.params.map((param) => {
              const text = param.description ?? item.comment.params.get(param.name)
              return { ...param, ...(text && { description: text }) }
            }),
            returns: returns(item, owner),
            ...waits(item),
            ...(item.comment.returns && { returnsDescription: item.comment.returns }),
          }),
        ],
        ...(methods.length > 0 && { calls: methods }),
      }
      client.fill(form)
      relabel(form, item.labels)
      return form
    })
    const methods = [...new Set(forms.flatMap((form) => form.calls ?? []))].sort()
    const throws = main.comment.throws
    client.add({
      ...symbol,
      ...facts(main),
      signatures: forms.flatMap((form) => form.signatures ?? []),
      ...(methods.length > 0 && { calls: methods }),
      ...(throws.length > 0 && { throws }),
    })
  }
  const byName = (items: readonly Callable[]): Map<string, Callable[]> => {
    const found = new Map<string, Callable[]>()
    for (const item of items.filter(({ open }) => open)) found.set(item.name, [...(found.get(item.name) ?? []), item])
    return found
  }

  for (const type of types.values()) {
    if (!shown(type)) continue
    const id = symbolId(options.prefix, type.kind, type.name)
    const call = calls.get(type.name) ?? lower(type.name.split('.').pop() as string)
    const symbol: SurfaceSymbol = { id, kind: type.kind, name: type.name, ...facts(type) }
    client.add(symbol)
    const open = type.fields.filter((field) => field.open)
    const fields = open.map(({ open: _, ...field }) => ({ ...field, type: client.resolve(field.type) }))
    const own = type.supers.filter((name) => types.has(name)).map((name) => client.resolve({ kind: 'external', name }))
    symbol.type = type.type ? client.resolve(type.type) : { kind: 'object', fields, ...(own.length > 0 && { also: own }) }
    const constructors = type.constructors.filter((item) => item.open)
    if (type.kind === 'class') {
      // An object that a property of another gives is reached through it.
      symbol.call = calls.has(type.name) && type.name !== options.start ? call : options.build(type.name)
      if (constructors.length > 0) {
        symbol.signatures = constructors.map((item) => client.signature({ params: item.params, returns: { kind: 'external', name: type.name }, ...waits(item) }))
      }
    }
    const methods = byName(type.methods)
    if (methods.size > 0) symbol.members = [...methods.keys()].map((name) => `${id}.${name}`)
    for (const [name, items] of methods) callable(items, { id: `${id}.${name}`, kind: 'method', name, call: `${call}.${name}` }, type)
  }
  for (const [name, items] of byName(functions)) {
    const parts = name.split('.')
    callable(items, { id: symbolId(options.prefix, 'fn', name), kind: 'fn', name, call: parts.length > 1 ? `${lower(parts[0])}.${parts.slice(1).join('.')}` : name })
  }

  // The package generates one function for each method. The ones with no written form are its only way.
  if (start && root) {
    const covered = new Set([...client.symbols.values()].flatMap((symbol) => symbol.calls ?? []))
    const owner = symbolId(options.prefix, start.kind, start.name)
    for (const { name } of options.contract?.methods ?? []) {
      const id = `${owner}.${name}`
      if (covered.has(name) || client.symbols.has(id)) continue
      const own = generated?.method(name)
      if (!own) {
        notes.push({ kind: 'generated', id: owner, message: `has no function for the method \`${name}\` of the contract` })
        continue
      }
      const form = client.signature({ params: own.params, returns: own.returns, ...waits(own) })
      client.add({ id, kind: 'method', name, exported: true, call: `${root}.${name}`, calls: [name], signatures: [form] })
      const symbol = client.symbols.get(owner) as SurfaceSymbol
      symbol.members = [...(symbol.members ?? []), id]
    }
  }
  return { symbols: [...client.symbols.values()], notes: [...notes, ...(generated?.notes ?? [])] }
}

/** A case of an enum: its name, or its name with what it carries. */
export const caseOf = (name: string, values: readonly Field[]): TypeNode =>
  values.length === 0
    ? { kind: 'literal', value: name }
    : { kind: 'object', fields: [{ name, type: values.length === 1 ? values[0].type : { kind: 'object', fields: [...values] }, optional: false }] }

export const nullable = (type: TypeNode): TypeNode => union([type, { kind: 'literal', value: null }])
