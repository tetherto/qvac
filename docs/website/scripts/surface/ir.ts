/**
 * The format of the public surface of a package: every fact that a page or a
 * card of the reference shows. The adapters write it. Everything after them
 * reads only this, and knows no language and no package.
 */
import { z } from 'zod'

export type Literal = string | number | boolean | null

/** One way to call a function. */
export interface Signature {
  /** Only when a function has several ways to be called. */
  description?: string
  /** This form of call, when another one is not. */
  deprecated?: Deprecation
  params: Param[]
  returns: TypeNode
  returnsDescription?: string
  /** The reader waits for it with a word of the language: `await`, or a `suspend` function. Not for a type that says it, as `Promise`. */
  async?: boolean
  /** The reader writes that it can fail: `try`. */
  throws?: boolean
}

/**
 * The parts of a union that the reader chooses between: the field whose value
 * selects a part, and its values in each part, in the order of `of`. A part with
 * no value is for any other. The field is in the parts, or is a parameter beside
 * the one that has the union. Only in a parameter, never in a returned value.
 */
export interface Choice {
  by: string
  values: Literal[][]
}

/** How the code of a reader writes a type, where the language has a name that the type does not say. */
export interface Written {
  /** The name of the type: `Long` for an integer, or the class that the reader builds. */
  name?: string
  /** The cases that the value goes in, the outer one first: `LoadModelSrcRequest.LlamacppCompletion`. */
  cases?: string[]
}

export type TypeNode = Shape & { written?: Written }

export type Shape =
  | { kind: 'primitive'; name: string }
  | { kind: 'literal'; value: Literal }
  /** `also`: the types of a library that the object is too, as a `Promise` with a field more. */
  | { kind: 'object'; fields: Field[]; also?: TypeNode[]; index?: { key: TypeNode; value: TypeNode } }
  | { kind: 'array'; items: TypeNode }
  | { kind: 'tuple'; items: TypeNode[] }
  | { kind: 'union'; of: TypeNode[]; choice?: Choice }
  | { kind: 'function'; signatures: Signature[] }
  /** A symbol of this package, defined once. `id` is its id. */
  | { kind: 'ref'; id: string }
  /** A type of a library, or of the language. Named, never opened. */
  | { kind: 'external'; name: string; args?: TypeNode[] }
  /** What could not be resolved. Counted and reported, never guessed. */
  | { kind: 'opaque'; text: string; reason: string }

export interface Deprecation {
  message: string
  /** What the code says to use instead, when it names one. */
  replacement?: string
}

export interface Field {
  name: string
  type: TypeNode
  optional: boolean
  default?: string
  description?: string
  deprecated?: Deprecation
  /** The reader waits for its value, or it can fail, as in a signature. */
  async?: boolean
  throws?: boolean
}

export interface Param extends Field {
  /** Where the language has one way only: with its name, or without it. */
  by?: 'name' | 'position'
  /** Where the value goes, when it is not a parameter of a function. */
  in?: 'argument' | 'option' | 'path' | 'query' | 'header' | 'body'
  /** How an option is written: `-p, --port <number>`. */
  flags?: string
  /** The formats of a body: `application/json`. */
  media?: string[]
  /** The source accepts any value here: the type is the one that the contract describes. */
  from?: 'contract'
}

export interface Response {
  status: string
  description?: string
  type?: TypeNode
  /** The formats of the answer: `text/event-stream`. */
  media?: string[]
}

export const SYMBOL_KINDS = [
  'fn', 'class', 'object', 'type', 'const', 'method', 'command', 'endpoint',
] as const
export type SymbolKind = (typeof SYMBOL_KINDS)[number]

/** A place in the source. Never part of a hash. */
export interface Source {
  file: string
  line: number
}

export interface SurfaceSymbol {
  id: string
  kind: SymbolKind
  name: string
  /** Whether a reader can import it. A type that is only reached by others is not exported. */
  exported: boolean
  description?: string
  deprecated?: Deprecation
  /** How the reader writes it: `rag.search`, `client.models.load`. */
  call?: string
  signatures?: Signature[]
  /** The definition of a type, or the type of a constant. */
  type?: TypeNode
  /** The ids of the methods of an object or a class, or of the subcommands of a command. */
  members?: string[]
  /** A subcommand that runs when a person writes only its parent. */
  isDefault?: boolean
  /** The errors that the source declares. Absent: it declares none, and may still have some. */
  throws?: { type?: string; description?: string }[]
  /** The answers of an endpoint. */
  responses?: Response[]
  /** What a list groups the symbol by. */
  group?: string
  /** The methods of the contract behind it. Used to link the languages. */
  calls?: string[]
  /** The same function in the main entry of the package. */
  same?: string
  source?: Source
  hash?: Hashes
}

export interface Hashes {
  /** Of its own facts, with other symbols by id. */
  own: string
  /** Of its own facts and of every symbol that it reaches. */
  full: string
}

/** Something that a person should know, and that blocks nothing. */
export interface Note {
  kind: string
  message: string
  id?: string
  source?: Source
}

export const FORMAT = 1

export interface Surface {
  format: typeof FORMAT
  package: string
  entry: string
  adapter: string
  interface?: string
  client?: string
  symbols: SurfaceSymbol[]
  notes: Note[]
}

const literal = z.union([z.string(), z.number(), z.boolean(), z.null()])
const source = z.object({ file: z.string(), line: z.number().int() }).strict()
const deprecated = z.object({ message: z.string(), replacement: z.string().optional() }).strict()

const written = z.object({ name: z.string().optional(), cases: z.array(z.string()).optional() }).strict().optional()

const typeNode: z.ZodType<TypeNode> = z.lazy(() =>
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('primitive'), written, name: z.string() }).strict(),
    z.object({ kind: z.literal('literal'), written, value: literal }).strict(),
    z
      .object({
        kind: z.literal('object'), written,
        fields: z.array(field),
        also: z.array(typeNode).optional(),
        index: z.object({ key: typeNode, value: typeNode }).strict().optional(),
      })
      .strict(),
    z.object({ kind: z.literal('array'), written, items: typeNode }).strict(),
    z.object({ kind: z.literal('tuple'), written, items: z.array(typeNode) }).strict(),
    z
      .object({
        kind: z.literal('union'), written,
        of: z.array(typeNode).min(2),
        choice: z.object({ by: z.string(), values: z.array(z.array(literal)) }).strict().optional(),
      })
      .strict(),
    z.object({ kind: z.literal('function'), written, signatures: z.array(signature) }).strict(),
    z.object({ kind: z.literal('ref'), written, id: z.string() }).strict(),
    z.object({ kind: z.literal('external'), written, name: z.string(), args: z.array(typeNode).optional() }).strict(),
    z.object({ kind: z.literal('opaque'), written, text: z.string(), reason: z.string() }).strict(),
  ]),
)

const fieldShape = {
  name: z.string().min(1),
  type: typeNode,
  optional: z.boolean(),
  default: z.string().optional(),
  description: z.string().min(1).optional(),
  deprecated: deprecated.optional(),
  async: z.boolean().optional(),
  throws: z.boolean().optional(),
}
const field: z.ZodType<Field> = z.object(fieldShape).strict()
const param: z.ZodType<Param> = z
  .object({
    ...fieldShape,
    by: z.enum(['name', 'position']).optional(),
    in: z.enum(['argument', 'option', 'path', 'query', 'header', 'body']).optional(),
    flags: z.string().optional(),
    media: z.array(z.string()).optional(),
    from: z.literal('contract').optional(),
  })
  .strict()
const signature: z.ZodType<Signature> = z
  .object({ description: z.string().min(1).optional(), deprecated: deprecated.optional(), params: z.array(param), returns: typeNode, returnsDescription: z.string().optional(), async: z.boolean().optional(), throws: z.boolean().optional() })
  .strict()

const symbol: z.ZodType<SurfaceSymbol> = z
  .object({
    id: z.string().min(1),
    kind: z.enum(SYMBOL_KINDS),
    name: z.string().min(1),
    exported: z.boolean(),
    description: z.string().min(1).optional(),
    deprecated: deprecated.optional(),
    call: z.string().optional(),
    signatures: z.array(signature).optional(),
    type: typeNode.optional(),
    members: z.array(z.string()).optional(),
    isDefault: z.boolean().optional(),
    throws: z
      .array(z.object({ type: z.string().optional(), description: z.string().optional() }).strict())
      .optional(),
    responses: z
      .array(
        z.object({ status: z.string(), description: z.string().optional(), type: typeNode.optional(), media: z.array(z.string()).optional() }).strict(),
      )
      .optional(),
    group: z.string().optional(),
    calls: z.array(z.string()).optional(),
    same: z.string().optional(),
    source: source.optional(),
    hash: z.object({ own: z.string(), full: z.string() }).strict().optional(),
  })
  .strict()

export const surfaceSchema: z.ZodType<Surface> = z
  .object({
    format: z.literal(FORMAT),
    package: z.string(),
    entry: z.string(),
    adapter: z.string(),
    interface: z.string().optional(),
    client: z.string().optional(),
    symbols: z.array(symbol),
    notes: z.array(
      z
        .object({ kind: z.string(), message: z.string(), id: z.string().optional(), source: source.optional() })
        .strict(),
    ),
  })
  .strict()
  .superRefine((surface, ctx) => {
    const ids = new Set<string>()
    surface.symbols.forEach(({ id }, index) => {
      if (ids.has(id)) ctx.addIssue({ code: 'custom', path: ['symbols', index], message: `"${id}" is defined twice` })
      ids.add(id)
    })
  })

export const primitive = (name: string): TypeNode => ({ kind: 'primitive', name })
export const opaque = (text: string, reason: string): TypeNode => ({ kind: 'opaque', text, reason })

/** A type inside some cases, which go around the ones that it has. */
export const within = (type: TypeNode, cases: readonly string[] | undefined): TypeNode =>
  cases?.length ? { ...type, written: { ...type.written, cases: [...cases, ...(type.written?.cases ?? [])] } } : type

/** A union without repeated parts. One part is that part. */
export function union(of: readonly TypeNode[]): TypeNode {
  const seen = new Set<string>()
  const parts = of
    .flatMap((part) => (part.kind === 'union' && !part.choice ? part.of.map((own) => within(own, part.written?.cases)) : [part]))
    .filter((part) => {
      const key = JSON.stringify(part)
      return !seen.has(key) && seen.add(key)
    })
  return parts.length === 1 ? parts[0] : { kind: 'union', of: parts }
}

/** The direct children of a type. */
export function childrenOf(type: TypeNode): TypeNode[] {
  switch (type.kind) {
    case 'object':
      return [...type.fields.map((item) => item.type), ...(type.also ?? []), ...(type.index ? [type.index.key, type.index.value] : [])]
    case 'array':
      return [type.items]
    case 'tuple':
      return type.items
    case 'union':
      return type.of
    case 'function':
      return type.signatures.flatMap(({ params, returns }) => [...params.map((item) => item.type), returns])
    case 'external':
      return type.args ?? []
    default:
      return []
  }
}

/** The types written directly in a symbol. */
export function typesOf(item: SurfaceSymbol): TypeNode[] {
  return [
    ...(item.signatures ?? []).flatMap(({ params, returns }) => [...params.map((param) => param.type), returns]),
    ...(item.type ? [item.type] : []),
    ...(item.responses ?? []).flatMap(({ type }) => (type ? [type] : [])),
  ]
}

/** Visits a type and everything inside it. Stops at references. */
export function walk(type: TypeNode, visit: (type: TypeNode) => void): void {
  visit(type)
  for (const child of childrenOf(type)) walk(child, visit)
}

/** The ids of the symbols that a symbol names, members included. */
export function refsOf(item: SurfaceSymbol): Set<string> {
  const ids = new Set(item.members ?? [])
  for (const type of typesOf(item)) walk(type, (node) => void (node.kind === 'ref' && ids.add(node.id)))
  return ids
}
