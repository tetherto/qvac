/**
 * What the reference says, before it is written as a page or as a card. Both
 * are written from this, so they cannot disagree. It names no language and no
 * package: a language only says how each of these is written.
 */
import type { Deprecation, Literal } from '../surface/ir'

/** How the language names a value, where the type does not say it. */
export interface Written {
  name?: string
  cases?: string[]
}

export type Expr = (
  | { kind: 'primitive'; name: string }
  | { kind: 'literal'; value: Literal }
  /** A type declared in the same card, or in the place of `href`. */
  | { kind: 'named'; name: string; href?: string }
  /** A small object, written in its place. */
  | { kind: 'object'; fields: FieldDoc[] }
  | { kind: 'map'; key: Expr; value: Expr }
  | { kind: 'array'; items: Expr }
  | { kind: 'tuple'; items: Expr[] }
  | { kind: 'union'; of: Expr[] }
  | { kind: 'all'; of: Expr[] }
  | { kind: 'function'; signatures: SignatureDoc[] }
  | { kind: 'external'; name: string; args?: Expr[] }
  | { kind: 'opaque'; text: string }
) & { written?: Written }

export interface FieldDoc {
  name: string
  type: Expr
  optional: boolean
  default?: string
  description?: string
  deprecated?: Deprecation
  async?: boolean
  throws?: boolean
  by?: 'name' | 'position'
  /** What the description says and the type does not accept. */
  conflict?: string
}

export interface SignatureDoc {
  description?: string
  deprecated?: Deprecation
  params: FieldDoc[]
  returns: Expr
  returnsDescription?: string
  async?: boolean
  throws?: boolean
}

export interface ErrorDoc {
  type?: string
  description?: string
}

/** A function, as a reader calls it in one language. */
export interface CallableDoc {
  id: string
  /** How the reader writes it: `client.models.load`. */
  call: string
  description?: string
  deprecated?: Deprecation
  signatures: SignatureDoc[]
  /** Forms that take a type generated from the contract, when there is one written by hand. */
  generated: string[]
  /** `null`: the code declares none, and may still have some. */
  throws: ErrorDoc[] | null
}

/** A type of a card, declared once. */
export interface TypeDoc {
  name: string
  /** The name is of the reference, and not of the code. */
  invented: boolean
  description?: string
  deprecated?: Deprecation
  fields?: FieldDoc[]
  /** What the object is too: the types that it extends. */
  also?: Expr[]
  type?: Expr
  /** The type with the same fields, when the language gives two names to one shape. */
  like?: string
  /** The types inside it have the same names too, after the one of the type. */
  mirrors?: boolean
  constructors?: SignatureDoc[]
  methods?: CallableDoc[]
  links?: Link[]
}

export interface Link {
  name: string
  href: string
  description?: string
}

/** What a reader chooses, each choice in its own place. */
export interface PartsDoc {
  /** The name of the value: `modelConfig`. */
  name: string
  /** What selects it: `modelType`. Absent for the methods of an object. */
  by?: string
  links: (Link & { values: Literal[] })[]
  /** What the value is when nothing selects one of the links. */
  other?: Expr
}

/** A symbol, or a part of one, in one language. */
export interface EntryDoc {
  client: string
  /** The lines that bring it to the code of the reader. */
  imports?: string[]
  callables: CallableDoc[]
  /** The object itself, when the page is of an object. */
  object?: TypeDoc
  /** The value of a part. */
  value?: { name: string; by: string; values: Literal[]; type: Expr }
  types: TypeDoc[]
  shared: Link[]
  parts: PartsDoc[]
}

export interface PageDoc {
  /** The path inside the reference: `load-model`, `model-config/llm`. */
  slug: string
  title: string
  kind: 'function' | 'object' | 'part'
  /** By language, in the order of the collection. */
  entries: EntryDoc[]
  /** The page that a part is from. */
  from?: Link
  /** The cards that replace the one of the object, one for each method. */
  methods?: { slug: string; name: string; entry: EntryDoc }[]
}
