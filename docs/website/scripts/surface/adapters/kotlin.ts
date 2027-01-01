/**
 * Reads a library of Kotlin from its syntax: the modules that it publishes. The
 * entry is the folder of the project, and `#<name>` is the class that a reader
 * starts from.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import * as path from 'node:path'
import { primitive, union, type Field, type Param, type Source, type TypeNode } from '../ir'
import { all, assemble, builtBy, commentOf, defaultOf, filesOf, first, generatedBy, named, nullable, textOf, treeOf, unreadIn, type Callable, type Declared, type File, type Node, type Property } from '../syntax'
import { deprecation, SurfaceError, target, type Input, type Output } from './adapter'

const PRIMITIVES: Readonly<Record<string, string>> = {
  String: 'string', CharSequence: 'string', Int: 'integer', Long: 'integer', Short: 'integer', Byte: 'integer', UInt: 'integer', ULong: 'integer',
  Float: 'number', Double: 'number', Boolean: 'boolean', Unit: 'void', Nothing: 'never',
}
/** The names that the reader has to know, because the kind of the type does not say them. */
const numbers = /^(U?(Int|Long)|Short|Byte|Float|Double)$/
/** What a file and the body of a type declare, and what is not public there. */
const KNOWN = new Set([
  'package_header', 'import_list', 'file_annotation', 'line_comment', 'multiline_comment', 'class_declaration', 'object_declaration', 'function_declaration', 'property_declaration', 'type_alias',
  'companion_object', 'secondary_constructor', 'anonymous_initializer', 'enum_entry', 'getter', 'setter',
])
const LISTS = new Set(['List', 'MutableList', 'Collection', 'Set', 'Iterable', 'Array'])
const OPEN = new Set(['Any', 'JsonElement', 'JsonObject'])
const TYPES = ['user_type', 'nullable_type', 'function_type', 'parenthesized_type', 'not_nullable_type']

const any: TypeNode = { kind: 'external', name: 'Any' }
const plain = (name: string) => name.replace(/`/g, '')

/** A function type after `suspend`. */
function waiting(type: TypeNode, holder: Node): TypeNode {
  const waits = /\bsuspend\b/.test(first(holder, 'type_modifiers')?.text() ?? '')
  return waits && type.kind === 'function' ? { ...type, signatures: type.signatures.map((signature) => ({ ...signature, async: true })) } : type
}

function typeOf(node: Node | undefined): TypeNode {
  switch (String(node?.kind())) {
    case 'nullable_type':
    case 'parenthesized_type': {
      const inner = waiting(typeOf(first(node!, ...TYPES)), node!)
      return String(node!.kind()) === 'nullable_type' ? nullable(inner) : inner
    }
    case 'user_type': {
      // A name can have the package before it: `io.demo.Name`.
      const names = all(node!, 'type_identifier').map((item) => plain(item.text())).filter((name, at, list) => at === list.length - 1 || /^[A-Z]/.test(name))
      const args = (first(node!, 'type_arguments') ? named(first(node!, 'type_arguments')!) : []).map((item) => (String(item.kind()) === 'type_projection' ? typeOf(first(item, ...TYPES)) : any))
      const name = names.join('.')
      if (PRIMITIVES[name]) return { ...primitive(PRIMITIVES[name]), ...(numbers.test(name) && { written: { name } }) }
      if (LISTS.has(name)) return { kind: 'array', items: args[0] ?? any, ...(name !== 'List' && { written: { name } }) }
      if (name === 'Map' || name === 'MutableMap') return { kind: 'object', fields: [], index: { key: args[0] ?? any, value: args[1] ?? any } }
      return { kind: 'external', name, ...(args.length > 0 && { args }) }
    }
    case 'function_type': {
      const params = first(node!, 'function_type_parameters')
      const types = params ? named(params).map((item) => first(item, ...TYPES) ?? item) : []
      return {
        kind: 'function',
        signatures: [{ params: types.map((item, at) => ({ name: at === 0 ? 'value' : `value${at + 1}`, type: typeOf(item), optional: false })), returns: typeOf(all(node!, ...TYPES).pop()) }],
      }
    }
  }
  return any
}

const modifiers = (node: Node) => first(node, 'modifiers')?.text() ?? ''
const isOpen = (node: Node) => !/\b(private|internal|protected)\b/.test(modifiers(node).replace(/"[^"]*"/g, ''))

function facts(node: Node, file: string): { comment: ReturnType<typeof commentOf>; source: Source; deprecated?: ReturnType<typeof deprecation> } {
  const before = node.prev()
  const text = before && String(before.kind()) === 'multiline_comment' && before.text().startsWith('/**') ? before.text() : ''
  const lines = text.replace(/^\/\*\*|\*\/$/g, '').split('\n').map((line) => line.replace(/^\s*\* ?/, '').trimEnd()).join('\n').replace(/\[([\w.]+)\]/g, '`$1`')
  const comment = commentOf(lines, (line) => {
    const tag = /^\s*@(param|return|throws|exception|\w+)\s*(.*)$/.exec(line)
    if (!tag) return undefined
    const [, name, value] = tag
    if (name === 'return') return { kind: 'returns', text: value }
    const [, own, rest] = /^(\S+)\s*(.*)$/.exec(value) ?? []
    return { kind: name === 'param' ? 'param' : name === 'throws' || name === 'exception' ? 'throws' : 'other', name: own, text: rest ?? '' }
  })
  const old = /@Deprecated\(\s*(?:message\s*=\s*)?"([^"]*)"/.exec(modifiers(node))
  return { comment, source: { file, line: node.range().start.line + 1 }, ...(old && { deprecated: deprecation(old[1]) }) }
}

/** The names in a body, by what they are. */
function bodyOf(node: Node | undefined): Callable['body'] {
  const body: Callable['body'] = { types: [], client: [], own: [] }
  const visit = (item: Node): void => {
    const kind = String(item.kind())
    if (kind === 'call_expression') {
      const [called] = named(item)
      if (String(called?.kind()) === 'simple_identifier') body.own.push(plain(called.text()))
      if (String(called?.kind()) === 'navigation_expression') {
        const [object, suffix] = named(called)
        const name = plain(suffix?.text().replace(/^\??\./, '') ?? '')
        if (/(^|\.)(client|caller)$/.test(object.text())) body.client.push(name)
        if (/^(client|caller|this)$/.test(object.text())) body.own.push(name)
      }
    }
    if ((kind === 'type_identifier' || kind === 'simple_identifier') && /^[A-Z]/.test(item.text())) body.types.push(item.text())
    named(item).forEach(visit)
  }
  if (node) visit(node)
  return body
}

/** The value after a parameter is its default. */
function paramsOf(node: Node | undefined, kind: string): { param: Param; node: Node }[] {
  const items = node ? node.children() : []
  return items.flatMap((item, at) => {
    if (String(item.kind()) !== kind) return []
    const name = first(item, 'simple_identifier')
    const inside = item.children()
    const value = kind === 'class_parameter' ? defaultOf(inside, inside.findIndex((child) => child.text() === '=') - 1) : defaultOf(items, at)
    const many = at > 0 && /vararg/.test(items[at - 1].text()) && String(items[at - 1].kind()) === 'parameter_modifiers'
    const type = waiting(typeOf(first(item, ...TYPES)), item)
    return [
      {
        node: item,
        param: {
          name: plain(name?.text() ?? '_'),
          type: many ? { kind: 'array' as const, items: type } : type,
          optional: value !== undefined || many,
          ...(value !== undefined && value !== 'null' && { default: value }),
        },
      },
    ]
  })
}

function functionOf(node: Node, file: string): Callable {
  const body = first(node, 'function_body')
  const after = named(node).findIndex((child) => String(child.kind()) === 'function_value_parameters')
  const returns = named(node).slice(after + 1).find((child) => TYPES.includes(String(child.kind())))
  // `fun start() = open(1)`: what it returns is what the expression gives.
  const expression = !returns && body && /^\s*=/.test(body.text()) ? named(body)[0] : undefined
  const given = expression && (String(expression.kind()) === 'call_expression' ? named(expression)[0] : expression).text()
  const built = expression && builtBy(body)
  return {
    name: plain(first(node, 'simple_identifier')?.text() ?? ''),
    open: isOpen(node),
    ...facts(node, file),
    params: paramsOf(first(node, 'function_value_parameters'), 'parameter').map(({ param }) => param),
    returns: returns ? typeOf(returns) : built ?? (given ? { kind: 'opaque', text: node.text().split('\n')[0], reason: 'the source does not say what it returns' } : primitive('void')),
    ...(given && !built && /^[a-z]\w*$/.test(given) && { gives: given }),
    ...(/\bsuspend\b/.test(modifiers(node).replace(/"[^"]*"/g, '')) && { async: true }),
    body: bodyOf(body),
  }
}

function propertyOf(node: Node, file: string): Property | undefined {
  const variable = first(node, 'variable_declaration')
  const name = variable && first(variable, 'simple_identifier')
  if (!variable || !name) return undefined
  const type = first(variable, ...TYPES)
  const constant = first(node, 'string_literal', 'integer_literal', 'long_literal', 'boolean_literal', 'real_literal')
  const { description } = facts(node, file).comment
  return {
    name: plain(name.text()),
    open: isOpen(node),
    type: type ? typeOf(type) : constant ? { kind: 'literal', value: constant.text().replace(/^"|"$/g, '') } : builtBy(node) ?? { kind: 'opaque', text: name.text(), reason: 'the source does not say its type' },
    optional: false,
    ...(description && { description }),
  }
}

/** The type before the name of a function or of a property: what it is added to. */
const receiverOf = (node: Node, until: string): string | undefined => {
  const items = named(node)
  const before = items.slice(0, items.findIndex((child) => String(child.kind()) === until)).find((child) => TYPES.includes(String(child.kind())))
  return before && first(before, 'type_identifier') ? all(before, 'type_identifier').map((item) => item.text()).join('.') : undefined
}

function classOf(node: Node, file: string, outer: string | undefined, out: File): Declared {
  const own = first(node, 'type_identifier')?.text() ?? 'Companion'
  const name = outer ? `${outer}.${own}` : own
  const isObject = String(node.kind()) === 'object_declaration'
  const isInterface = node.children().some((child) => child.text() === 'interface')
  const words = modifiers(node).replace(/"[^"]*"/g, '')
  const built = first(node, 'primary_constructor')
  const parameters = paramsOf(built, 'class_parameter')
  const supers = all(node, 'delegation_specifier').flatMap((item) => {
    const type = first(item, 'user_type') ?? (first(item, 'constructor_invocation') && first(first(item, 'constructor_invocation')!, 'user_type'))
    return type ? [all(type, 'type_identifier').map((part) => part.text()).join('.')] : []
  })
  const common = facts(node, file)
  const declared: Declared = {
    name,
    kind: 'class',
    open: isOpen(node),
    ...common,
    supers,
    fields: parameters.filter(({ node: item }) => first(item, 'binding_pattern_kind')).map(({ param, node: item }): Property => {
      const { default: _, ...field } = param
      const text = common.comment.params.get(param.name)
      return { ...field, optional: false, open: isOpen(item), ...(text && { description: text }) }
    }),
    methods: [],
    constructors: [],
    source: common.source,
  }
  const abstract = isInterface || isObject || /\b(abstract|sealed)\b/.test(words)
  const construct = (item: Node | undefined, params: Param[]): Callable => ({
    name: 'constructor', open: item ? isOpen(item) : true, comment: common.comment, params, returns: any, body: bodyOf(undefined), source: common.source,
  })
  if (!abstract) declared.constructors.push(construct(built, parameters.map(({ param }) => param)))

  const cases: TypeNode[] = []
  const body = first(node, 'class_body', 'enum_class_body')
  for (const item of body ? named(body) : []) {
    const kind = String(item.kind())
    if (kind === 'enum_entry') cases.push({ kind: 'literal', value: plain(first(item, 'simple_identifier')?.text() ?? '') })
    else if (kind === 'class_declaration' || kind === 'object_declaration') {
      const inner = classOf(item, file, name, out)
      if (/\bsealed\b/.test(words) && inner.supers.includes(own) && inner.open) cases.push({ kind: 'external', name: inner.name })
    } else if (kind === 'secondary_constructor' && !abstract) declared.constructors.push(construct(item, paramsOf(first(item, 'function_value_parameters'), 'parameter').map(({ param }) => param)))
    else if (kind === 'companion_object') {
      const inside = first(item, 'class_body')
      for (const child of isOpen(item) && inside ? named(inside) : []) {
        if (String(child.kind()) === 'function_declaration') declared.methods.push(functionOf(child, file))
        const field = String(child.kind()) === 'property_declaration' && propertyOf(child, file)
        if (field) declared.fields.push(field)
      }
    } else if (/\boverride\b/.test(modifiers(item)) && supers.length > 0) continue
    else if (kind === 'function_declaration') declared.methods.push(functionOf(item, file))
    else if (kind === 'property_declaration') {
      const field = propertyOf(item, file)
      if (field) declared.fields.push(field)
    }
  }
  const isEnum = body !== undefined && String(body.kind()) === 'enum_class_body'
  if (cases.length > 0 && !isObject) declared.type = union(cases)
  if (isEnum || (declared.methods.every((method) => !method.open) && declared.constructors.every((item) => !item.open) && !isObject)) {
    declared.kind = 'type'
    declared.constructors = []
  }
  out.types.push(declared)
  return declared
}

export function readKotlin(text: string, file: string): File {
  // A parameter with the name of a modifier, in a call: `override?.close()`.
  const tree = treeOf('kotlin', text, [[/\boverride(?=\?\.)/g, 'overridd']])
  const out: File = { types: [], functions: [], extensions: [], unread: unreadIn(tree, file, KNOWN) }
  for (const node of named(tree)) {
    const kind = String(node.kind())
    if (kind === 'class_declaration' || kind === 'object_declaration') classOf(node, file, undefined, out)
    else if (kind === 'function_declaration') {
      const of = receiverOf(node, 'simple_identifier')
      const item = functionOf(node, file)
      if (of) out.extensions.push({ of, fields: [], methods: [item] })
      else out.functions.push(item)
    } else if (kind === 'property_declaration') {
      const of = receiverOf(node, 'variable_declaration')
      const field = of && propertyOf(node, file)
      if (of && field) out.extensions.push({ of, fields: [field], methods: [] })
    } else if (kind === 'type_alias') {
      const name = first(node, 'type_identifier')?.text()
      if (name) out.types.push({ name, kind: 'type', open: isOpen(node), ...facts(node, file), supers: [], fields: [], methods: [], constructors: [], type: typeOf(first(node, ...TYPES)) })
    }
  }
  return out
}

/** The folders of code of the modules that the project publishes. */
function foldersOf(root: string, project: string): string[] {
  const modules = ['', ...readdirSync(path.join(root, project), { withFileTypes: true }).filter((item) => item.isDirectory()).map(({ name }) => name).sort()]
  const published = modules.filter((name) => {
    const build = path.join(root, project, name, 'build.gradle.kts')
    return existsSync(build) && /maven-publish|mavenPublishing/.test(readFileSync(build, 'utf-8'))
  })
  return (published.length > 0 ? published : ['']).flatMap((name) => ['commonMain', 'main'].map((set) => path.posix.join(project, name, 'src', set, 'kotlin')).filter((folder) => existsSync(path.join(root, folder))))
}

export function kotlin({ root, entry, prefix, contract }: Input): Output {
  const generated = contract && generatedBy(root, entry, '.kt').map((file) => readKotlin(textOf(root, file), file))
  const { file: project, name: start } = target(entry.entry)
  const files = foldersOf(root, project).flatMap((folder) => filesOf(root, folder, '.kt'))
  if (files.length === 0) throw new SurfaceError(`${project} has no sources of Kotlin`)
  const read = files.map((file) => readKotlin(textOf(root, file), file))
  if (start && !read.some(({ types }) => types.some(({ name }) => name === start))) throw new SurfaceError(`${project} declares no class ${start}`)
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
