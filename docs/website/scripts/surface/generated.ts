/**
 * What a client generates from its contract, read from the files that its
 * generator writes. The contract says what each type means, and these files say
 * how a reader writes it: the two are walked together, and nothing here repeats
 * a rule of a generator.
 */
import { union, type Note, type TypeNode } from './ir'
import type { Generated as Form } from './json-schema'
import type { Callable, Declared, File } from './syntax'

const isNull = (type: TypeNode) => type.kind === 'literal' && type.value === null

export class Generated {
  readonly notes: Note[] = []
  private readonly types: Map<string, Declared>
  private readonly functions: Map<string, Callable>

  constructor(files: readonly File[]) {
    this.types = new Map(files.flatMap((file) => file.types).map((type) => [type.name, type]))
    this.functions = new Map(files.flatMap((file) => [...file.functions, ...file.extensions.flatMap(({ methods }) => methods)]).map((item) => [item.name, item]))
  }

  /** The function that is generated for a method. */
  method(name: string): Callable | undefined {
    return this.functions.get(name)
  }

  /** The form of a type, by its name. `id` is the symbol that a difference is reported on. */
  named(name: string, id: string): Form | undefined {
    if (this.types.has(name)) return this.form({ kind: 'external', name }, id)
    this.differs(id, 'is in the contract, and its client does not generate it')
    return undefined
  }

  private differs(id: string, message: string): void {
    if (!this.notes.some((note) => note.id === id && note.message === message)) this.notes.push({ kind: 'generated', id, message })
  }

  private form(type: TypeNode, id: string): Form {
    if (type.kind === 'union') {
      const own = type.of.filter((part) => !isNull(part))
      if (own.length < type.of.length) return this.form(union(own), id)
    }
    const declared = type.kind === 'external' ? this.types.get(type.name) : undefined
    const written = type.kind === 'external' ? { name: type.name } : type.written
    const fields = declared?.constructors[0]?.params ?? declared?.fields ?? []
    const child = (inner: TypeNode | undefined): Form | undefined => inner && this.form(inner, id)
    return {
      ...(written && { written }),
      differs: (message) => this.differs(id, message),
      has: (name) => (declared ? fields.some((field) => field.name === name) : undefined),
      field: (name) => child(fields.find((field) => field.name === name)?.type),
      items: () => child(type.kind === 'array' ? type.items : undefined),
      values: () => child(type.kind === 'object' ? type.index?.value : undefined),
      parts: (count) => {
        const own = declared?.type
        if (!declared || !own) return undefined
        const parts = own.kind === 'union' ? own.of : [own]
        if (parts.length !== count) {
          this.differs(id, `has ${count} parts in the contract, and \`${declared.name}\` has ${parts.length}`)
          return undefined
        }
        return parts.map((part) => this.case(declared.name, part, id))
      },
    }
  }

  /** A case of a type: a class with one value, or a case of an enum with what it carries. */
  private case(owner: string, part: TypeNode, id: string): { case: string; of?: Form } {
    if (part.kind === 'external') {
      const inside = this.types.get(part.name)
      const [value] = inside?.constructors[0]?.params ?? inside?.fields ?? []
      return { case: part.name, ...(value && { of: this.form(value.type, id) }) }
    }
    if (part.kind === 'object') return { case: `${owner}.${part.fields[0].name}`, of: this.form(part.fields[0].type, id) }
    return { case: `${owner}.${part.kind === 'literal' ? String(part.value) : ''}` }
  }
}
