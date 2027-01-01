/**
 * Reads a package of Swift from its syntax. The entry is the folder of its
 * sources, and `#<name>` is the class that a reader starts from.
 */
import { existsSync } from 'node:fs'
import * as path from 'node:path'
import { primitive, union, type Field, type Param, type Source, type TypeNode } from '../ir'
import { all, assemble, builtBy, caseOf, commentOf, defaultOf, filesOf, first, generatedBy, named, nullable, textOf, treeOf, unreadIn, type Callable, type Declared, type File, type Node, type Property } from '../syntax'
import { deprecation, SurfaceError, target, type Input, type Output } from './adapter'

const PRIMITIVES: Readonly<Record<string, string>> = {
  String: 'string', Int: 'integer', Int8: 'integer', Int16: 'integer', Int32: 'integer', Int64: 'integer', UInt: 'integer', UInt8: 'integer', UInt16: 'integer', UInt32: 'integer', UInt64: 'integer',
  Float: 'number', Double: 'number', Bool: 'boolean', Void: 'void', Never: 'never',
}
const OPEN = new Set(['Any', 'JSONValue'])
const TYPES = ['user_type', 'optional_type', 'array_type', 'dictionary_type', 'tuple_type', 'function_type', 'existential_type', 'opaque_type', 'protocol_composition_type', 'metatype']

/** What the grammar does not know: the actor of a call, which a reader never passes, and the attributes before the type of a callback. */
const HOLES: readonly [RegExp, string][] = [[/@(Sendable|escaping|autoclosure|MainActor)(?=\s*(@\w+\s*)*\()/g, ''], [/\bisolated(?=\s+\()/g, ''], [/#isolation\b/g, 'nil']]

/** The names that the reader has to know, because the kind of the type does not say them. */
const numbers = /^(U?Int\d*|Float|Double)$/
/** What a file and the body of a type declare, and what is not public there. */
const KNOWN = new Set([
  'import_declaration', 'comment', 'multiline_comment', 'directive', 'class_declaration', 'protocol_declaration', 'typealias_declaration', 'function_declaration', 'property_declaration', 'init_declaration',
  'enum_entry', 'protocol_property_declaration', 'protocol_function_declaration', 'associatedtype_declaration', 'deinit_declaration',
])

const any: TypeNode = { kind: 'external', name: 'Any' }
const plain = (name: string) => name.replace(/`/g, '')

/** The words between the parameters and what a function returns. */
function waits(node: Node): { async?: boolean; throws?: boolean } {
  const words = node.children().filter((child) => !['parameter', 'function_body', 'modifiers'].includes(String(child.kind()))).map((child) => child.text())
  return { ...(words.includes('async') && { async: true }), ...(words.some((word) => /^(re)?throws\b/.test(word)) && { throws: true }) }
}

function typeOf(node: Node | undefined): TypeNode {
  const inner = () => first(node!, ...TYPES)
  switch (String(node?.kind())) {
    case 'optional_type':
      return nullable(typeOf(inner()))
    case 'array_type':
      return { kind: 'array', items: typeOf(inner()) }
    case 'dictionary_type': {
      const [key, value] = all(node!, ...TYPES)
      return { kind: 'object', fields: [], index: { key: typeOf(key), value: typeOf(value) } }
    }
    case 'existential_type':
    case 'opaque_type':
      return typeOf(inner())
    case 'tuple_type': {
      const items = all(node!, 'tuple_type_item')
      if (items.length === 0) return primitive('void')
      return items.length === 1 ? typeOf(first(items[0], ...TYPES)) : { kind: 'tuple', items: items.map((item) => typeOf(first(item, ...TYPES))) }
    }
    case 'function_type': {
      const [from, ...to] = all(node!, ...TYPES).filter((item) => item.text() !== 'async')
      const items = String(from?.kind()) === 'tuple_type' ? all(from, 'tuple_type_item').map((item) => first(item, ...TYPES)) : [from]
      return { kind: 'function', signatures: [{ params: items.map((item, at) => ({ name: at === 0 ? 'value' : `value${at + 1}`, type: typeOf(item), optional: false })), returns: typeOf(to.pop()), ...waits(node!) }] }
    }
    case 'user_type': {
      const name = all(node!, 'type_identifier').map((item) => plain(item.text())).join('.')
      const list = first(node!, 'type_arguments')
      const args = list ? all(list, ...TYPES).map(typeOf) : []
      if (PRIMITIVES[name]) return { ...primitive(PRIMITIVES[name]), ...(numbers.test(name) && { written: { name } }) }
      if (name === 'Array' || name === 'Set') return { kind: 'array', items: args[0] ?? any, ...(name === 'Set' && { written: { name } }) }
      if (name === 'Optional') return nullable(args[0] ?? any)
      if (name === 'Dictionary') return { kind: 'object', fields: [], index: { key: args[0] ?? any, value: args[1] ?? any } }
      return { kind: 'external', name, ...(args.length > 0 && { args }) }
    }
  }
  return node ? { kind: 'opaque', text: node.text(), reason: 'a form of type that is not known' } : any
}

const modifiers = (node: Node) => first(node, 'modifiers')?.text() ?? ''
const isOpen = (node: Node, whole = false) => {
  const words = modifiers(node).replace(/"[^"]*"/g, '')
  return /\b(public|open)\b(?!\()/.test(words) || (whole && !/\b(private|fileprivate|internal|package)\b(?!\()/.test(words))
}

function facts(node: Node, file: string): { comment: ReturnType<typeof commentOf>; source: Source; deprecated?: ReturnType<typeof deprecation> } {
  const lines: string[] = []
  let before = node.prev()
  let line = node.range().start.line
  while (before && String(before.kind()) === 'comment' && before.text().startsWith('///') && before.range().start.line === line - 1) {
    lines.unshift(before.text().trimEnd().replace(/^\/\/\/ ?/, ''))
    line -= 1
    before = before.prev()
  }
  let listing = false
  const comment = commentOf(lines.join('\n').replace(/``([^`]+)``/g, '`$1`'), (text) => {
    const tag = /^\s*- (Parameters|Parameter (\w+)|Returns|Throws):\s*(.*)$/.exec(text)
    if (tag) {
      listing = tag[1] === 'Parameters'
      return { kind: tag[2] ? 'param' : tag[1] === 'Returns' ? 'returns' : tag[1] === 'Throws' ? 'throws' : 'other', name: tag[2], text: tag[3] }
    }
    const item = listing && /^\s+- (\w+):\s*(.*)$/.exec(text)
    return item ? { kind: 'param', name: item[1], text: item[2] } : undefined
  })
  const old = /@available\([^)]*\bdeprecated\b(?:[^)]*message:\s*"([^"]*)")?/.exec(modifiers(node))
  return { comment, source: { file, line: node.range().start.line + 1 }, ...(old && { deprecated: deprecation(old[1] ?? '') }) }
}

function bodyOf(node: Node | undefined): Callable['body'] {
  const body: Callable['body'] = { types: [], client: [], own: [] }
  const visit = (item: Node): void => {
    const kind = String(item.kind())
    if (kind === 'call_expression') {
      const [called] = named(item)
      if (String(called?.kind()) === 'simple_identifier') body.own.push(plain(called.text()))
      if (String(called?.kind()) === 'navigation_expression') {
        const parts = named(called)
        const name = plain(parts[parts.length - 1].text().replace(/^\??\./, ''))
        if (/(^|\.)client$/.test(parts[0].text())) body.client.push(name)
        if (/^(self|client)$/.test(parts[0].text())) body.own.push(name)
      }
    }
    if ((kind === 'type_identifier' || kind === 'simple_identifier') && /^[A-Z]/.test(item.text())) body.types.push(item.text())
    named(item).forEach(visit)
  }
  if (node) visit(node)
  return body
}

/** A parameter can have two names: the one that a reader writes, and the one of the body. */
function paramsOf(node: Node): Param[] {
  const items = node.children()
  return items.flatMap((item, at) => {
    if (String(item.kind()) !== 'parameter') return []
    const names = all(item, 'simple_identifier').map((name) => plain(name.text()))
    const value = defaultOf(items, at)
    const many = item.text().trimEnd().endsWith('...')
    const type = typeOf(first(item, ...TYPES))
    return [
      {
        name: names[1] ?? names[0],
        type: many ? { kind: 'array' as const, items: type } : type,
        optional: value !== undefined || many,
        ...(names[0] === '_' && { by: 'position' as const }),
        ...(value !== undefined && value !== 'nil' && { default: value }),
      },
    ]
  })
}

function labelsOf(node: Node): Map<string, string> {
  const names = all(node, 'parameter').map((item) => all(item, 'simple_identifier').map((name) => plain(name.text())))
  return new Map(names.flatMap(([label, name]) => (name && label !== '_' ? [[name, label] as const] : [])))
}

function functionOf(node: Node, file: string, whole: boolean): Callable {
  const items = named(node)
  const last = items.map((item) => String(item.kind())).lastIndexOf('parameter')
  const start = last >= 0 ? last : items.findIndex((item) => String(item.kind()) === 'simple_identifier')
  const returns = items.slice(start + 1).find((item) => TYPES.includes(String(item.kind())))
  return {
    name: plain(first(node, 'simple_identifier')?.text() ?? 'init'),
    open: isOpen(node, whole),
    ...facts(node, file),
    params: paramsOf(node),
    labels: labelsOf(node),
    returns: returns ? typeOf(returns) : primitive('void'),
    ...waits(node),
    body: bodyOf(first(node, 'function_body')),
  }
}

function propertyOf(node: Node, file: string, whole: boolean): Property | undefined {
  const pattern = first(node, 'pattern')
  const name = pattern && first(pattern, 'simple_identifier')
  if (!name) return undefined
  const note = first(node, 'type_annotation')
  const constant = first(node, 'line_string_literal', 'integer_literal', 'boolean_literal', 'real_literal')
  const { description } = facts(node, file).comment
  // `var final: Run { get async throws }`
  const getter = /^\{\s*get\b([^{}]*)/.exec(first(node, 'computed_property', 'protocol_property_requirements')?.text() ?? '')?.[1] ?? ''
  return {
    name: plain(name.text()),
    open: isOpen(node, whole),
    type: note ? typeOf(first(note, ...TYPES)) : constant ? { kind: 'literal', value: constant.text().replace(/^"|"$/g, '') } : builtBy(node) ?? { kind: 'opaque', text: name.text(), reason: 'the source does not say its type' },
    optional: false,
    ...(description && { description }),
    ...(/\basync\b/.test(getter) && { async: true }),
    ...(/\bthrows\b/.test(getter) && { throws: true }),
  }
}

/** The cases of an enum, each one with what it carries. */
function casesOf(entry: Node): TypeNode[] {
  const found: TypeNode[] = []
  const items = named(entry)
  items.forEach((item, at) => {
    if (String(item.kind()) !== 'simple_identifier') return
    const carried = String(items[at + 1]?.kind()) === 'enum_type_parameters' ? named(items[at + 1]) : []
    const values: Field[] = []
    let label: string | undefined
    for (const child of carried) {
      if (String(child.kind()) === 'simple_identifier') label = child.text()
      else if (TYPES.includes(String(child.kind()))) {
        values.push({ name: label ?? `value${values.length > 0 ? values.length + 1 : ''}`, type: typeOf(child), optional: false })
        label = undefined
      }
    }
    found.push(caseOf(plain(item.text()), values))
  })
  return found
}

function typeDeclared(node: Node, file: string, outer: string | undefined, out: File, whole: boolean): void {
  const word = node.children().find((child) => ['struct', 'class', 'enum', 'extension', 'actor', 'protocol'].includes(child.text()))?.text()
  const body = first(node, 'class_body', 'enum_class_body', 'protocol_body')
  const isExtension = word === 'extension'
  const reference = isExtension ? first(node, 'user_type') : undefined
  const own = reference ? all(reference, 'type_identifier').map((item) => item.text()).join('.') : (first(node, 'type_identifier')?.text() ?? '')
  const name = outer && !isExtension ? `${outer}.${own}` : own
  const open = isOpen(node, whole)
  // What is inside a public extension, or a protocol, is public with it.
  const inherited = (isExtension || word === 'protocol') && open && /\bpublic\b/.test(`${modifiers(node)} ${word === 'protocol' ? 'public' : ''}`)
  const fields: Property[] = []
  const methods: Callable[] = []
  const constructors: Callable[] = []
  const cases: TypeNode[] = []
  for (const item of body ? named(body) : []) {
    const kind = String(item.kind())
    if (kind === 'enum_entry') cases.push(...casesOf(item))
    else if (kind === 'class_declaration' || kind === 'protocol_declaration') typeDeclared(item, file, name, out, inherited)
    else if (kind === 'typealias_declaration') aliasOf(item, file, name, out, inherited)
    else if (kind === 'init_declaration') constructors.push({ ...functionOf(item, file, inherited), name: 'init' })
    else if (kind === 'function_declaration' || kind === 'protocol_function_declaration') methods.push(functionOf(item, file, inherited))
    else if (kind === 'property_declaration' || kind === 'protocol_property_declaration') {
      const field = propertyOf(item, file, inherited)
      if (field) fields.push(field)
    }
  }
  if (isExtension) {
    out.extensions.push({ of: name, fields, methods })
    return
  }
  const supers = all(node, 'inheritance_specifier').flatMap((item) => (first(item, 'user_type') ? [all(first(item, 'user_type')!, 'type_identifier').map((part) => part.text()).join('.')] : []))
  // An error has no method that a reader calls, and a value that only the package builds is a type.
  const isClass = word !== 'enum' && (word === 'protocol' ? methods.length > 0 : methods.some((item) => item.open) || constructors.some((item) => item.open))
  const declared: Declared = { name, kind: isClass ? 'class' : 'type', open, ...facts(node, file), supers, fields, methods, constructors: isClass ? constructors : [] }
  if (cases.length > 0) declared.type = union(cases)
  out.types.push(declared)
}

function aliasOf(node: Node, file: string, outer: string | undefined, out: File, whole: boolean): void {
  const own = first(node, 'type_identifier')?.text()
  if (own) out.types.push({ name: outer ? `${outer}.${own}` : own, kind: 'type', open: isOpen(node, whole), ...facts(node, file), supers: [], fields: [], methods: [], constructors: [], type: typeOf(first(node, ...TYPES)) })
}

export function readSwift(text: string, file: string): File {
  const tree = treeOf('swift', text, HOLES)
  const out: File = { types: [], functions: [], extensions: [], unread: unreadIn(tree, file, KNOWN) }
  for (const node of named(tree)) {
    const kind = String(node.kind())
    if (kind === 'class_declaration' || kind === 'protocol_declaration') typeDeclared(node, file, undefined, out, false)
    else if (kind === 'typealias_declaration') aliasOf(node, file, undefined, out, false)
    else if (kind === 'function_declaration') out.functions.push(functionOf(node, file, false))
  }
  return out
}

export function swift({ root, entry, prefix, contract }: Input): Output {
  const { file: folder, name: start } = target(entry.entry)
  const files = existsSync(path.join(root, folder)) ? filesOf(root, folder, '.swift').filter((file) => !entry.generated || !file.startsWith(`${entry.generated}/`)) : []
  if (files.length === 0) throw new SurfaceError(`${folder} has no sources of Swift`)
  const read = files.map((file) => readSwift(textOf(root, file), file))
  const generated = contract && generatedBy(root, entry, '.swift').map((file) => readSwift(textOf(root, file), file))
  if (start && !read.some(({ types }) => types.some(({ name }) => name === start))) throw new SurfaceError(`${folder} declares no class ${start}`)
  return {
    ...assemble(read, {
      prefix,
      contract,
      start,
      field: (name) => name,
      open: OPEN,
      build: (name) => name,
      generated,
    }),
    files,
  }
}
