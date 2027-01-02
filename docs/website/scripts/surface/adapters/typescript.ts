/**
 * Reads a module of TypeScript, or its declarations, with the type checker: the
 * types are the ones that an editor shows, and not the syntax of the source.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import * as path from 'node:path'
import ts from 'typescript'
import { ask } from '../child'
import { symbolId } from '../ids'
import { opaque, primitive, union, walk, type Choice, type Field, type Literal, type Note, type Param, type Signature, type Source, type SurfaceSymbol, type SymbolKind, type TypeNode } from '../ir'
import { packageOf } from '../entries'
import { checkDependencies } from '../workspace'
import { deprecation, SurfaceError, target, type Input, type Output } from './adapter'

const F = ts.TypeFlags
type UnionNode = Extract<TypeNode, { kind: 'union' }>

const unalias = (checker: ts.TypeChecker, symbol: ts.Symbol) =>
  symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol

/** From how many items a list of fixed length is described by its items. */
const LONG_LIST = 32

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
const lower = (name: string) => name.replace(/^[A-Z]+(?![a-z])|^[A-Z]/, (head) => head.toLowerCase())

function options(root: string, folder: string): ts.CompilerOptions {
  const file = path.join(root, folder, 'tsconfig.json')
  const base: ts.CompilerOptions = {
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ESNext,
    strict: true,
  }
  const parsed = existsSync(file)
    ? ts.parseJsonConfigFileContent(ts.readConfigFile(file, ts.sys.readFile).config, { ...ts.sys, readDirectory: () => [] }, path.dirname(file)).options
    : {}
  // The globals of a runtime, as AbortSignal, when the package does not name them.
  const lib = parsed.lib && [...new Set([...parsed.lib, 'lib.dom.d.ts'])]
  // The adapter needs every type, whatever the package checks.
  return { ...base, ...parsed, ...(lib && { lib }), noEmit: true, composite: false, incremental: false, skipLibCheck: true, strictNullChecks: true }
}

interface Question {
  field: Field
  asks: { module: string; variable: string; steps: (string | number)[] }[]
}

class Reader {
  readonly symbols = new Map<string, SurfaceSymbol>()
  readonly notes: Note[] = []
  private readonly names = new Map<ts.Symbol, { id: string; name: string }>()
  /** Combined and inferred types have no name of their own: the name is the one of their alias. */
  private readonly aliases = new Map<string, ts.Symbol>()
  private readonly pending: (() => void)[] = []
  private readonly questions: Question[] = []
  private readonly returned = new Set<string>()
  private readonly functions = new Map<string, { id: string; text: string }>()

  constructor(
    private readonly input: Input,
    private readonly program: ts.Program,
    private readonly checker: ts.TypeChecker,
  ) {}

  // Where things are

  private readonly places = new Map<string, string>()
  /** The path of a file from the root of the repository, without links. */
  private real(file: string): string {
    const known = this.places.get(file)
    if (known !== undefined) return known
    const found = path.relative(realpathSync(this.input.root), realpathSync(file)).split(path.sep).join('/')
    this.places.set(file, found)
    return found
  }

  /** A file of a library, or of the language. */
  private library(file: ts.SourceFile): boolean {
    if (this.program.isSourceFileDefaultLibrary(file)) return true
    const real = this.real(file.fileName)
    return real.startsWith('../') || real.includes('node_modules/')
  }

  private readonly lines = new Map<string, string[]>()
  /** The place in the source, also when the checker reads the declarations of a build. */
  place(declaration: ts.Declaration | undefined, name?: string): Source | undefined {
    if (!declaration) return undefined
    const file = declaration.getSourceFile()
    const real = this.real(file.fileName)
    const line = file.getLineAndCharacterOfPosition(declaration.getStart()).line + 1
    for (const source of sourcesOf(real)) {
      const full = path.join(this.input.root, source)
      if (!existsSync(full)) continue
      const lines = this.lines.get(source) ?? readFileSync(full, 'utf-8').split('\n')
      this.lines.set(source, lines)
      const pattern = name && new RegExp(`\\b(function|class|interface|type|const|let|enum|async)\\b.*\\b${name.replace(/\W/g, '\\$&')}\\b|^\\s*(readonly |static |async )*${name.replace(/\W/g, '\\$&')}\\??\\s*[:(<]`)
      const at = pattern ? lines.findIndex((text) => pattern.test(text)) : -1
      return { file: source, line: at + 1 || 1 }
    }
    return { file: real, line }
  }

  private note(kind: string, message: string, id?: string, declaration?: ts.Declaration): void {
    this.notes.push({ kind, message, ...(id && { id }), ...(declaration && { source: this.place(declaration) }) })
  }

  // Texts

  private tags(symbol: ts.Symbol, name: string): string[] {
    return symbol.getJsDocTags(this.checker).filter((tag) => tag.name === name).map((tag) => ts.displayPartsToString(tag.text).trim())
  }

  private internal(symbol: ts.Symbol): boolean {
    return symbol.getJsDocTags(this.checker).some((tag) => tag.name === 'internal')
  }

  private texts(symbol: ts.Symbol): Pick<Field, 'description' | 'deprecated'> {
    const description = ts.displayPartsToString(symbol.getDocumentationComment(this.checker)).trim()
    const deprecated = this.tags(symbol, 'deprecated')
    return {
      ...(description && { description }),
      ...(deprecated.length > 0 && { deprecated: deprecation(deprecated[0]) }),
    }
  }

  // Names

  /** The members of a union decide it, in any order: the checker builds it again in each place. */
  private key(type: ts.Type): string {
    const id = (item: ts.Type) => (item as ts.Type & { id: number }).id
    return type.isUnion() ? type.types.map(id).sort((a, b) => a - b).join('|') : String(id(type))
  }

  private registerAlias(symbol: ts.Symbol): void {
    if (!(symbol.flags & ts.SymbolFlags.TypeAlias)) return
    const declaration = symbol.declarations?.find(ts.isTypeAliasDeclaration)
    if (!declaration || declaration.typeParameters?.length) return
    const type = this.checker.getDeclaredTypeOfSymbol(symbol)
    if (!(type.flags & (F.Object | F.Union | F.Intersection)) || type.flags & F.Boolean) return
    // Another declaration names it: `type Alias = Interface`, or a type of a library.
    const named = type.symbol?.declarations?.some((item) => ts.isInterfaceDeclaration(item) || ts.isClassLike(item))
    if (named && !type.isUnion()) return
    const key = this.key(type)
    if (!this.aliases.has(key)) this.aliases.set(key, symbol)
  }

  /** The symbol that names a type of this repository, or nothing. */
  private nameOf(type: ts.Type): ts.Symbol | undefined {
    const known = this.aliases.get(this.key(type))
    if (known) return known
    const ours = (symbol: ts.Symbol | undefined) => {
      const declaration = symbol?.declarations?.[0]
      return declaration && !this.library(declaration.getSourceFile()) ? symbol : undefined
    }
    if (type.aliasSymbol) return type.aliasTypeArguments?.length ? undefined : ours(type.aliasSymbol)
    if (type.flags & F.Object && type.symbol) {
      const named = type.symbol.declarations?.some((item) => ts.isInterfaceDeclaration(item) || ts.isClassLike(item))
      const args = (type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference ? this.checker.getTypeArguments(type as ts.TypeReference) : []
      const own = args.filter((arg) => !(arg.flags & F.TypeParameter && (arg as ts.Type & { isThisType?: boolean }).isThisType))
      if (named && own.length === 0 && !(type as ts.ObjectType & { target?: ts.InterfaceType }).target?.typeParameters?.length) return ours(type.symbol)
    }
    return undefined
  }

  private reference(symbol: ts.Symbol, type: ts.Type): TypeNode {
    const known = this.names.get(symbol)
    if (known) return { kind: 'ref', id: known.id }
    const { id } = this.register(symbol, symbol.name, 'type', false)
    this.pending.push(() => this.define(symbol, type, id))
    return { kind: 'ref', id }
  }

  /** Gives an id to a name. Two hidden types with one name take the name of their file too. */
  private register(symbol: ts.Symbol, name: string, kind: SymbolKind, exported: boolean): SurfaceSymbol {
    const taken = [...this.names.values()].some((other) => other.name === name)
    const file = symbol.declarations?.[0]?.getSourceFile().fileName ?? ''
    const unique = taken && !exported ? `${name}@${path.basename(file).replace(/(\.d)?\.[cm]?ts$/, '')}` : name
    const id = symbolId(this.input.prefix, kind, unique)
    const item: SurfaceSymbol = { id, kind, name, exported, ...this.texts(symbol) }
    const source = this.place(symbol.declarations?.[0], symbol.name)
    if (source) item.source = source
    this.names.set(symbol, { id, name })
    if (this.symbols.has(id)) throw new SurfaceError(`"${id}" names two things in ${this.input.entry.entry}`)
    this.symbols.set(id, item)
    return item
  }

  /** Fills the definition of a type that has a name. */
  private define(symbol: ts.Symbol, type: ts.Type, id: string): void {
    const item = this.symbols.get(id) as SurfaceSymbol
    const isClass = symbol.declarations?.some(ts.isClassLike)
    if (isClass) return this.fillClass(item, symbol)
    const members = this.returned.has(id) ? this.methods(item, type, lower(item.name)) : undefined
    item.type = this.expand(type, [], members)
    if (members) item.members = members.ids
  }

  // Types

  type(type: ts.Type, stack: readonly ts.Type[] = []): TypeNode {
    const named = this.nameOf(type)
    return named ? this.reference(named, type) : this.expand(type, stack)
  }

  private expand(type: ts.Type, stack: readonly ts.Type[], skip?: { names: ReadonlySet<string> }): TypeNode {
    const { checker } = this
    const text = () => checker.typeToString(type, undefined, ts.TypeFormatFlags.NoTruncation)
    if (type.flags & F.Any) {
      const missing = (type as ts.Type & { intrinsicName?: string }).intrinsicName === 'error'
      return opaque('any', missing ? 'the module or the type is missing' : 'the source says any')
    }
    if (type.flags & F.EnumLike && type.symbol && !type.isUnion() && !(type.flags & F.Literal)) return primitive('number')
    if (type.isStringLiteral() || type.isNumberLiteral()) return { kind: 'literal', value: type.value }
    if (type.flags & F.BooleanLiteral) return { kind: 'literal', value: text() === 'true' }
    if (type.flags & F.Null) return { kind: 'literal', value: null }
    if (type.flags & F.Boolean) return primitive('boolean')
    if (type.flags & (F.String | F.Number | F.BigInt | F.ESSymbol | F.UniqueESSymbol | F.Undefined | F.Void | F.Never | F.Unknown | F.NonPrimitive)) {
      return primitive(type.flags & F.UniqueESSymbol ? 'symbol' : text())
    }
    if (type.flags & (F.TemplateLiteral | F.StringMapping | F.BigIntLiteral)) return { kind: 'external', name: text() }
    if (type.flags & (F.TypeParameter | F.IndexedAccess | F.Conditional | F.Index | F.Substitution)) {
      const constraint = checker.getBaseConstraintOfType(type)
      if (constraint && constraint !== type && !(constraint.flags & F.Unknown)) return this.type(constraint, stack)
      return type.flags & F.TypeParameter ? { kind: 'external', name: type.symbol.name } : opaque(text(), 'the type depends on another one')
    }
    if (stack.length > 24) return opaque(text(), 'the type is too deep')
    if (stack.includes(type)) return opaque(text(), 'the type contains itself and has no name')
    const inner = [...stack, type]
    if (type.isUnion()) return this.union(type, inner)
    if (checker.isTupleType(type) && checker.getTypeArguments(type as ts.TypeReference).length > LONG_LIST) return this.longList(type, inner)
    if (checker.isTupleType(type)) return { kind: 'tuple', items: checker.getTypeArguments(type as ts.TypeReference).map((item) => this.type(item, inner)) }
    if (checker.isArrayType(type)) return { kind: 'array', items: this.type(checker.getTypeArguments(type as ts.TypeReference)[0], inner) }

    if (type.isIntersection() && type.types.some((part) => part.flags & (F.StringLike | F.NumberLike | F.BooleanLike))) {
      // A branded value is its primitive.
      return this.type(type.types.find((part) => !(part.flags & F.Object)) as ts.Type, inner)
    }
    const declared = type.symbol?.declarations?.find((item) => ts.isInterfaceDeclaration(item) || ts.isClassLike(item))
    if (declared && !type.isIntersection() && this.library(declared.getSourceFile())) {
      const args = this.writtenArguments(type).map((item) => this.type(item, inner))
      return { kind: 'external', name: type.symbol.name, ...(args.length > 0 && { args }) }
    }
    // Of `Promise<T> & { id: string }`, the promise is named and the field is read.
    const parts = type.isIntersection() ? type.types : []
    const also = parts.filter((part) => part.symbol?.declarations?.some((item) => (ts.isInterfaceDeclaration(item) || ts.isClassLike(item)) && this.library(item.getSourceFile())))
    const properties = checker.getPropertiesOfType(type).filter((property) => !also.some((part) => checker.getPropertyOfType(part, property.name)))
    const signatures = type.getCallSignatures()
    if (signatures.length > 0) return { kind: 'function', signatures: this.signatures(signatures, inner) }
    if (type.getConstructSignatures().length > 0) return { kind: 'external', name: text() }
    const index = checker.getIndexInfosOfType(type)[0]
    return {
      kind: 'object',
      fields: this.fields(properties.filter(({ name }) => !skip?.names.has(name)), inner),
      ...(also.length > 0 && { also: also.map((part) => this.type(part, inner)) }),
      ...(index && { index: { key: this.type(index.keyType, inner), value: this.type(index.type, inner) } }),
    }
  }

  /** A constant with a long list, as a catalog: the type of its items, and not every item. */
  private longList(type: ts.Type, stack: readonly ts.Type[]): TypeNode {
    const items = this.checker.getTypeArguments(type as ts.TypeReference)
    if (!items.every((item) => item.flags & F.Object)) return { kind: 'array', items: union(items.map((item) => this.type(this.checker.getBaseTypeOfLiteralType(item), stack))) }
    const properties = new Map<string, { nodes: Map<ts.Type, TypeNode>; count: number }>()
    for (const item of items) {
      for (const property of this.checker.getPropertiesOfType(item)) {
        const known = properties.get(property.name) ?? { nodes: new Map<ts.Type, TypeNode>(), count: 0 }
        const base = this.checker.getBaseTypeOfLiteralType(this.checker.getTypeOfSymbol(property))
        if (!known.nodes.has(base)) known.nodes.set(base, this.type(base, stack))
        properties.set(property.name, { ...known, count: known.count + 1 })
      }
    }
    const fields = [...properties].map(([name, { nodes, count }]) => ({ name, type: union([...nodes.values()]), optional: count < items.length }))
    return { kind: 'array', items: { kind: 'object', fields } }
  }

  /** The type arguments, without the last ones that are only the default of the library. */
  private writtenArguments(type: ts.Type): ts.Type[] {
    if (!((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference)) return []
    const reference = type as ts.TypeReference
    const params = reference.target.typeParameters ?? []
    const args = this.checker.getTypeArguments(reference).slice(0, params.length)
    while (args.length > 0) {
      const fallback = this.checker.getDefaultFromTypeParameter(params[args.length - 1])
      const last = args[args.length - 1]
      if (!fallback || (last !== fallback && !(last.flags & (F.Any | F.Unknown | F.Undefined | F.Void)))) break
      args.pop()
    }
    return [...args]
  }

  private union(type: ts.UnionType, stack: readonly ts.Type[]): TypeNode {
    let parts = type.types
    const booleans = parts.filter((part) => part.flags & F.BooleanLiteral)
    if (booleans.length === 2) parts = parts.filter((part) => !(part.flags & F.BooleanLiteral))
    const nodes = parts.map((part) => this.type(part, stack))
    if (booleans.length === 2) nodes.push(primitive('boolean'))
    const node = union(nodes)
    if (node.kind !== 'union') return node
    const choice = node.of.length === parts.length ? this.choice(parts) : undefined
    return choice ? { ...node, choice } : node
  }

  /** The field whose literal value tells the parts of a union apart. */
  private choice(parts: readonly ts.Type[]): Choice | undefined {
    if (parts.length < 2 || !parts.every((part) => part.flags & (F.Object | F.Intersection))) return undefined
    for (const property of this.checker.getPropertiesOfType(parts[0])) {
      const values = parts.map((part) => {
        const own = this.checker.getPropertyOfType(part, property.name)
        return own ? this.literals(this.checker.getTypeOfSymbol(own)) : []
      })
      const all = values.flat()
      if (values.every((list) => list.length > 0) && new Set(all).size === all.length) return { by: property.name, values }
    }
    return undefined
  }

  private literals(type: ts.Type): Literal[] {
    const parts = type.isUnion() ? type.types : [type]
    const values = parts.flatMap((part): Literal[] =>
      part.isStringLiteral() || part.isNumberLiteral() ? [part.value] : part.flags & F.BooleanLiteral ? [this.checker.typeToString(part) === 'true'] : [],
    )
    return values.length === parts.length ? values : []
  }

  private present(type: ts.Type): { type: ts.Type; undefinable: boolean } {
    if (!type.isUnion() || !type.types.some((part) => part.flags & F.Undefined)) return { type, undefinable: false }
    return { type: this.checker.getNonNullableType(type), undefinable: true }
  }

  /** The type of a value that can be absent, without `undefined`. `null` stays. */
  private value(type: ts.Type, stack: readonly ts.Type[], optional: boolean): { node: TypeNode; optional: boolean } {
    const { type: rest, undefinable } = this.present(type)
    if (!undefinable) return { node: this.type(type, stack), optional }
    const nullable = (type as ts.UnionType).types.some((part) => part.flags & F.Null)
    const node = this.type(rest, stack)
    return { node: nullable ? union([node, { kind: 'literal', value: null }]) : node, optional: true }
  }

  private fields(properties: readonly ts.Symbol[], stack: readonly ts.Type[]): Field[] {
    return properties.flatMap((property) => {
      const declaration = property.valueDeclaration ?? property.declarations?.[0]
      if (property.name.startsWith('__@') || property.name.startsWith('#') || this.internal(property)) return []
      if (declaration && ts.getCombinedModifierFlags(declaration) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) return []
      const { node, optional } = this.value(this.checker.getTypeOfSymbol(property), stack, Boolean(property.flags & ts.SymbolFlags.Optional))
      const fallback = [...this.tags(property, 'default'), ...this.tags(property, 'defaultValue')][0]
      const field: Field = { name: property.name, type: node, optional, ...(fallback && { default: fallback.replace(/^`(.*)`$/s, '$1') }), ...this.texts(property) }
      const asks = (property.declarations ?? []).flatMap((item) => this.question(item) ?? [])
      if (asks.length > 0 && !(field.description && field.default)) this.questions.push({ field, asks })
      return field
    })
  }

  // Functions

  private signatures(signatures: readonly ts.Signature[], stack: readonly ts.Type[] = []): Signature[] {
    return signatures.map((signature) => {
      const params = signature.getParameters().map((param): Param => {
        const declaration = param.valueDeclaration
        const own = declaration && ts.isParameter(declaration) ? declaration : undefined
        const { node, optional } = this.value(this.checker.getTypeOfSymbol(param), stack, Boolean(own && this.checker.isOptionalParameter(own)))
        const initial = own?.initializer && !ts.isObjectLiteralExpression(own.initializer) ? own.initializer.getText() : undefined
        return {
          name: own && !ts.isIdentifier(own.name) ? 'options' : `${own?.dotDotDotToken ? '...' : ''}${param.name}`,
          type: node,
          optional,
          ...(initial && { default: initial }),
          ...this.texts(param),
        }
      })
      // `@param options.name` describes a field of an object that has no name of its own.
      for (const tag of signature.getJsDocTags().filter(({ name }) => name === 'param')) {
        const [, owner, name, description] = /^(\w+)\.([\w.]+)\s+-?\s*([\s\S]+)$/.exec(ts.displayPartsToString(tag.text)) ?? []
        const param = params.find((item) => item.name === owner) ?? (params.length === 1 && owner ? params[0] : undefined)
        if (!param || !name) continue
        let type: TypeNode | undefined = param.type
        let field: Field | undefined
        for (const step of name.split('.')) {
          field = type?.kind === 'object' ? type.fields.find((item) => item.name === step) : undefined
          type = field?.type
        }
        if (field) field.description ??= description.trim()
      }
      const returnsDescription = signature.getJsDocTags().filter(({ name }) => name === 'returns' || name === 'return').map((tag) => ts.displayPartsToString(tag.text).trim())[0]
      const own = signatures.length > 1 ? ts.displayPartsToString(signature.getDocumentationComment(this.checker)).trim() : ''
      const deprecated = signatures.length > 1 ? signature.getJsDocTags().filter(({ name }) => name === 'deprecated').map((tag) => deprecation(ts.displayPartsToString(tag.text).trim()))[0] : undefined
      return { ...(own && { description: own }), ...(deprecated && { deprecated }), params, returns: this.type(signature.getReturnType(), stack), ...(returnsDescription && { returnsDescription }) }
    })
  }

  private callable(item: SurfaceSymbol, symbol: ts.Symbol, signatures: readonly ts.Signature[]): void {
    item.signatures = this.signatures(signatures)
    // The checker joins the texts of every form of call. Each form has its own.
    if (signatures.length > 1) {
      const first = item.signatures.find(({ description }) => description)?.description
      if (first) item.description = first
      // A function is deprecated when no form of call is left.
      if (!item.signatures.every(({ deprecated }) => deprecated)) delete item.deprecated
    }
    const throws = [...this.tags(symbol, 'throws'), ...this.tags(symbol, 'exception')].map((text) => {
      const [, type, description] = /^(?:\{([^}]+)\}\s*)?([\s\S]*)$/.exec(text) ?? []
      return { ...(type && { type }), ...(description && { description }) }
    })
    if (throws.length > 0) item.throws = throws.filter((error, at) => throws.findIndex((other) => other.type === error.type && other.description === error.description) === at)
    const calls = this.calls(symbol)
    if (calls.length > 0) item.calls = calls
  }

  /** The methods of the contract that a function sends: the nearest ones in the functions that it calls. */
  private calls(symbol: ts.Symbol): string[] {
    const methods = new Set(this.input.contract?.methods.map(({ name }) => name))
    if (methods.size === 0) return []
    const seen = new Set<ts.Symbol>()
    let level = [symbol]
    while (level.length > 0) {
      const found = new Set<string>()
      const next: ts.Symbol[] = []
      const visit = (node: ts.Node): void => {
        if (ts.isPropertyAssignment(node) && node.name.getText() === 'type') {
          const value = ts.isAsExpression(node.initializer) ? node.initializer.expression : node.initializer
          if (ts.isStringLiteral(value) && methods.has(value.text)) found.add(value.text)
        } else if (ts.isCallExpression(node)) {
          const called = this.checker.getSymbolAtLocation(ts.isPropertyAccessExpression(node.expression) ? node.expression.name : node.expression)
          if (called) next.push(unalias(this.checker, called))
        }
        ts.forEachChild(node, visit)
      }
      for (const item of level) {
        if (seen.has(item)) continue
        seen.add(item)
        for (const declaration of item.declarations ?? []) {
          if (!declaration.getSourceFile().isDeclarationFile && !this.library(declaration.getSourceFile())) visit(declaration)
        }
      }
      if (found.size > 0) return [...found].sort(compare)
      level = next
    }
    return []
  }

  /** The methods of an object, each one as a symbol. One that is a public function is a reference to it. */
  private methods(owner: SurfaceSymbol, type: ts.Type, call: string): { ids: string[]; names: Set<string> } {
    const ids: string[] = []
    const names = new Set<string>()
    for (const property of this.checker.getPropertiesOfType(type)) {
      const declaration = property.valueDeclaration ?? property.declarations?.[0]
      if (!declaration || property.name.startsWith('__@') || property.name.startsWith('#')) continue
      if (ts.getCombinedModifierFlags(declaration) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) continue
      const own = this.present(this.checker.getTypeOfSymbol(property)).type
      const signatures = own.getCallSignatures()
      if (signatures.length === 0 || this.library(declaration.getSourceFile())) continue
      names.add(property.name)
      if (this.internal(property)) continue
      const equal = this.functions.get(property.name)
      if (equal && equal.text === this.checker.typeToString(own, undefined, ts.TypeFormatFlags.NoTruncation)) {
        ids.push(equal.id)
        continue
      }
      const id = `${owner.id}.${property.name}`
      const item: SurfaceSymbol = { id, kind: 'method', name: property.name, exported: owner.exported, call: `${call}.${property.name}`, ...this.texts(property) }
      const source = this.place(declaration, property.name)
      if (source) item.source = source
      this.symbols.set(id, item)
      this.callable(item, property, signatures)
      ids.push(id)
    }
    return { ids, names }
  }

  private fillClass(item: SurfaceSymbol, symbol: ts.Symbol): void {
    const statics = this.checker.getTypeOfSymbol(symbol)
    const instance = statics.getConstructSignatures()[0]?.getReturnType() ?? this.checker.getDeclaredTypeOfSymbol(symbol)
    const construct = statics.getConstructSignatures()
    item.call = `new ${item.name}`
    if (construct.length > 0) this.callable(item, symbol, construct)
    // What a class takes from a library, as the fields of Error, is not its own.
    const own = (property: ts.Symbol) => !property.declarations?.every((declaration) => this.library(declaration.getSourceFile()))
    const members = this.methods(item, instance, lower(item.name))
    const shared = this.methods(item, statics, item.name)
    item.members = [...members.ids, ...shared.ids]
    item.type = { kind: 'object', fields: this.fields(this.checker.getPropertiesOfType(instance).filter((property) => own(property) && !members.names.has(property.name)), [instance]) }
  }

  // Schemas of Zod

  /** Where a field is in a schema, when a schema declares it. */
  private question(declaration: ts.Declaration): Question['asks'][number] | undefined {
    const steps: (string | number)[] = []
    let node: ts.Node = declaration
    const value = ts.isPropertyAssignment(declaration) ? declaration.initializer : ts.isPropertySignature(declaration) ? declaration.type : undefined
    let schema = value !== undefined && !ts.isLiteralExpression(value) && !ts.isLiteralTypeNode(value)
    while (node && !ts.isVariableDeclaration(node)) {
      if (ts.isSourceFile(node) || ts.isFunctionLike(node)) return undefined
      if (ts.isPropertySignature(node) || ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) {
        if (!ts.isIdentifier(node.name) && !ts.isStringLiteral(node.name)) return undefined
        steps.unshift(node.name.text)
      } else if (ts.isTupleTypeNode(node.parent) || ts.isArrayLiteralExpression(node.parent)) {
        steps.unshift((node.parent.elements as readonly ts.Node[]).indexOf(node))
      } else if (ts.isTypeReferenceNode(node) || ts.isCallExpression(node)) schema = true
      node = node.parent
    }
    if (!schema || !node || !ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name)) return undefined
    if (!ts.isSourceFile(node.parent.parent.parent)) return undefined
    const file = node.getSourceFile()
    if (this.library(file) || !/from ['"]zod(\/[\w/]+)?['"]/.test(file.text)) return undefined
    const module = realpathSync(file.fileName).replace(/\.d\.([cm]?)ts$/, '.$1js')
    return existsSync(module) ? { module, variable: node.name.text, steps } : undefined
  }

  /** Asks every schema once, in another process. */
  answer(): void {
    if (this.questions.length === 0) return
    const entry = target(this.input.entry.entry).file
    const { answers, failed } = ask<{ answers: ({ description?: string; default?: string } | null | false)[]; failed: { module: string; message: string }[] }>({
      script: 'zod-read.mjs',
      cwd: path.join(this.input.root, packageOf(this.input.root, entry)),
      input: this.questions.flatMap(({ asks }) => asks),
      what: `the schemas of ${entry}`,
    })
    for (const { module, message } of failed) this.note('schema', `the schemas of ${this.real(module)} cannot be loaded: ${message}`)
    let at = 0
    const hidden = new Set<string>()
    for (const { field, asks } of this.questions) {
      for (const question of asks) {
        const facts = answers[at++]
        if (facts === null) hidden.add(`${this.real(question.module)}: ${question.variable}.${question.steps.filter((step) => typeof step === 'string').join('.')}`)
        if (facts && facts.description) field.description ??= facts.description
        if (facts && facts.default !== undefined) field.default ??= facts.default
      }
    }
    for (const name of [...hidden].sort(compare)) this.note('schema', `${name} was not found in the schema, so its description is not read`)
  }

  // The module

  read(module: ts.Symbol, only?: string): void {
    const { checker } = this
    const whole = module.exports?.get(ts.InternalSymbolName.ExportEquals)
    const exported = checker.getExportsOfModule(module).map((symbol) => ({ name: symbol.name, symbol: unalias(checker, symbol) }))
    if (whole) {
      const symbol = unalias(checker, whole)
      exported.unshift({ name: symbol.name, symbol })
    }
    const seen = new Set<ts.Symbol>()
    const items = exported
      .map((item) => (item.name === 'default' ? { ...item, name: item.symbol.name === 'default' ? 'default' : item.symbol.name } : item))
      .filter(({ name, symbol }) => (only === undefined || name === only) && name !== 'prototype' && !this.internal(symbol))
      .sort((a, b) => compare(a.name, b.name))
      .filter(({ symbol }) => !seen.has(symbol) && seen.add(symbol))
    if (only !== undefined && items.length === 0) throw new SurfaceError(`${this.input.entry.entry}: there is no export "${only}"`)

    for (const { symbol } of items) this.registerAlias(symbol)
    // A hidden alias names what the module uses too, so that a shared type is written once.
    const ours = this.program.getSourceFiles().filter((file) => !this.library(file))
    for (const file of ours.sort((a, b) => compare(this.real(a.fileName), this.real(b.fileName)))) {
      for (const statement of file.statements) {
        if (!ts.isTypeAliasDeclaration(statement) || !statement.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword)) continue
        const symbol = checker.getSymbolAtLocation(statement.name)
        if (symbol) this.registerAlias(symbol)
      }
    }
    const types: { item: SurfaceSymbol; symbol: ts.Symbol }[] = []
    const values: { item: SurfaceSymbol; symbol: ts.Symbol; type: ts.Type }[] = []
    for (const { name, symbol } of items) {
      const type = symbol.flags & ts.SymbolFlags.Value ? checker.getTypeOfSymbol(symbol) : undefined
      if (type && type.getConstructSignatures().length > 0) types.push({ item: this.register(symbol, name, 'class', true), symbol })
      else if (type?.getCallSignatures().length) {
        const item = this.register(symbol, name, 'fn', true)
        item.call = name
        this.functions.set(name, { id: item.id, text: checker.typeToString(type, undefined, ts.TypeFormatFlags.NoTruncation) })
        values.push({ item, symbol, type })
      } else if (type) values.push({ item: this.register(symbol, name, this.hasMethods(type) ? 'object' : 'const', true), symbol, type })
      if (type && !(symbol.flags & ts.SymbolFlags.Type)) continue
      if (!type) types.push({ item: this.register(symbol, name, 'type', true), symbol })
      else if (!type.getConstructSignatures().length && symbol.flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.TypeAlias)) {
        // One name for a value and for a type: the type has an id of its own.
        const id = symbolId(this.input.prefix, 'type', name)
        const item: SurfaceSymbol = { id, kind: 'type', name, exported: true, ...this.texts(symbol), source: this.place(symbol.declarations?.[0], name) }
        this.symbols.set(id, item)
        this.names.set(symbol, { id, name })
        types.push({ item, symbol })
      }
    }

    // An object with methods that a function returns is a symbol that a reader calls.
    for (const { type } of values) for (const signature of type.getCallSignatures()) this.markReturned(signature.getReturnType())

    for (const { item, symbol, type } of values) {
      const signatures = type.getCallSignatures()
      if (signatures.length > 0) this.callable(item, symbol, signatures)
      else if (item.kind === 'object') {
        const members = this.methods(item, type, item.name)
        item.members = members.ids
        item.type = this.expand(type, [], members)
      } else {
        // The type of a constant shows its value, so its own name says nothing.
        const library = type.symbol?.declarations?.[0]
        item.type = library && !ts.isTypeLiteralNode(library) && !ts.isMappedTypeNode(library) && this.library(library.getSourceFile()) ? { kind: 'external', name: type.symbol.name } : this.nameOf(type) ? this.type(type) : this.expand(type, [])
        const file = symbol.declarations?.[0]?.getSourceFile().fileName ?? ''
        item.group = path.basename(file).replace(/(\.d)?\.[cm]?tsx?$/, '')
      }
    }
    for (const { item, symbol } of types) {
      const type = checker.getDeclaredTypeOfSymbol(symbol)
      if (item.kind === 'class') this.fillClass(item, symbol)
      else {
        const named = this.nameOf(type)
        if (named && named !== symbol && item.kind === 'type') item.type = this.type(type)
        else this.define(symbol, type, item.id)
      }
    }
    while (this.pending.length > 0) (this.pending.pop() as () => void)()
    this.answer()
    this.keepInputChoices()
    this.groupConstants()
  }

  /** What a reader can import from the package, and this entry does not cover. */
  otherDoors(folder: string, entry: string): void {
    const { exports } = JSON.parse(readFileSync(path.join(this.input.root, folder, 'package.json'), 'utf-8')) as { exports?: Record<string, unknown> | string }
    if (!exports || typeof exports === 'string') return
    const stem = (file: string) => file.replace(/^\.\//, '').replace(/^dist\/(?:src\/)?|^src\//, '').replace(/(\.d)?\.[cm]?[jt]s$/, '')
    const own = stem(path.posix.relative(folder, entry))
    const others = Object.entries(exports).filter(([name, value]) => {
      const types = value && typeof value === 'object' ? (value as { types?: unknown }).types : undefined
      return name.startsWith('.') && typeof types === 'string' && stem(types) !== own
    })
    if (others.length > 0) this.note('subpath', `the package exports ${others.length} more paths with types, which this entry does not cover: ${others.map(([name]) => name).join(', ')}`)
  }

  private hasMethods(type: ts.Type): boolean {
    if (!(type.flags & (F.Object | F.Intersection)) || this.checker.isArrayType(type) || this.checker.isTupleType(type)) return false
    return this.checker.getPropertiesOfType(type).some((property) => {
      const declaration = property.valueDeclaration ?? property.declarations?.[0]
      return declaration && !this.library(declaration.getSourceFile()) && this.checker.getTypeOfSymbol(property).getCallSignatures().length > 0
    })
  }

  private markReturned(type: ts.Type): void {
    const value = this.present(this.checker.getAwaitedType(type) ?? type).type
    const named = this.nameOf(value)
    if (!named || named.declarations?.some(ts.isClassLike) || !this.hasMethods(value)) return
    const known = this.names.get(named)
    const item = known ? (this.symbols.get(known.id) as SurfaceSymbol) : this.register(named, named.name, 'type', false)
    if (item.kind === 'object') return
    this.symbols.delete(item.id)
    item.id = symbolId(this.input.prefix, 'object', item.id.slice(item.id.indexOf(':') + 1))
    item.kind = 'object'
    this.symbols.set(item.id, item)
    this.names.set(named, { id: item.id, name: item.name })
    this.returned.add(item.id)
    if (!known) this.pending.push(() => this.define(named, value, item.id))
    // What its methods return is called in the same way: `rag.scoped(…).search(…)`.
    for (const property of this.checker.getPropertiesOfType(value)) {
      for (const signature of this.present(this.checker.getTypeOfSymbol(property)).type.getCallSignatures()) this.markReturned(signature.getReturnType())
    }
  }

  /** A reader chooses only in what they give, so a union in a returned value has no choice. */
  private keepInputChoices(): void {
    const given = new Set<UnionNode>()
    const seen = new Set<string>()
    const visit = (type: TypeNode): void => {
      if (type.kind === 'function') return // Its parameters come from the package.
      if (type.kind === 'union') given.add(type)
      if (type.kind === 'ref' && !seen.has(type.id)) {
        seen.add(type.id)
        const own = this.symbols.get(type.id)?.type
        if (own) visit(own)
      }
      if (type.kind === 'object') type.fields.forEach((field) => visit(field.type))
      else if (type.kind === 'array') visit(type.items)
      else if (type.kind === 'union' || type.kind === 'tuple') (type.kind === 'union' ? type.of : type.items).forEach(visit)
      else if (type.kind === 'external') type.args?.forEach(visit)
    }
    for (const { signatures = [] } of this.symbols.values()) for (const { params } of signatures) params.forEach((param) => visit(param.type))
    const clean = (root: TypeNode) => walk(root, (type) => void (type.kind === 'union' && !given.has(type) && delete type.choice))
    for (const item of this.symbols.values()) {
      if (item.type) clean(item.type)
      for (const { params, returns } of item.signatures ?? []) {
        params.forEach((param) => clean(param.type))
        clean(returns)
      }
    }
  }

  /** A constant with a value that a choice accepts belongs to that part. */
  private groupConstants(): void {
    const values = new Set<Literal>()
    const collect = (type: TypeNode) => walk(type, (node) => void (node.kind === 'union' && node.choice?.values.flat().forEach((value) => values.add(value))))
    for (const item of this.symbols.values()) {
      if (item.type) collect(item.type)
      for (const { params } of item.signatures ?? []) params.forEach((param) => collect(param.type))
    }
    for (const item of this.symbols.values()) {
      if (item.kind !== 'const' || item.type?.kind !== 'object') continue
      const literals = item.type.fields.flatMap(({ type }) => (type.kind === 'literal' && typeof type.value === 'string' ? [type.value] : []))
      const group = literals.find((value) => values.has(value))
      if (group) item.group = group
    }
  }
}

/** Where the source of a built declaration can be. */
function sourcesOf(file: string): string[] {
  const built = /^(.*)\/dist\/(?:src\/)?(.*)\.d\.([cm]?ts)$/.exec(file)
  return built ? [`${built[1]}/src/${built[2]}.${built[3]}`] : []
}

export function typescript(input: Input): Output {
  const { root, entry } = input
  const { file, name } = target(entry.entry)
  const full = path.join(root, file)
  if (!existsSync(full)) throw new SurfaceError(`${file} does not exist`)
  const folder = packageOf(root, file)
  checkDependencies(root, folder)
  const program = ts.createProgram([full], options(root, folder))
  const checker = program.getTypeChecker()
  const source = program.getSourceFile(full)
  const module = source && checker.getSymbolAtLocation(source)
  if (!module) throw new SurfaceError(`${file} exports nothing`)
  const reader = new Reader(input, program, checker)
  reader.read(module, name)
  if (name === undefined) reader.otherDoors(folder, file)
  const base = realpathSync(root)
  const files = program
    .getSourceFiles()
    .map((item) => path.relative(base, realpathSync(item.fileName)).split(path.sep).join('/'))
    .filter((item) => !item.startsWith('../') && !item.includes('node_modules/'))
    .map((item) => sourcesOf(item).find((candidate) => existsSync(path.join(root, candidate))) ?? item)
  return { symbols: [...reader.symbols.values()], notes: reader.notes, files }
}
