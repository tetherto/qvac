/** Writes a card: the Markdown file of one function in one language, for AI agents. */
import type { CallableDoc, EntryDoc, FieldDoc, Link, TypeDoc } from './doc'
import type { Language } from './language'

/** About four characters of code and English are one token. Exact enough for a limit. */
export const tokensOf = (text: string): number => Math.ceil(text.length / 4)

export interface Head {
  title: string
  /** `@scope/name v0.33`. */
  release: string
  imports: readonly string[]
  /** What the reader opens before this, when it is a part. */
  from?: Link
}

/** The same sentence in every place, so that a reader does not open the source code. */
export const complete = (release: string): string =>
  `Complete public API of ${release}, generated from its source code. Every parameter, default, return value and declared error is here, so you do not need to read the source code of the package.`

const words = (text: string) => text.replace(/\s+/g, ' ').trim()
const says = (text: string | undefined, part: string | undefined) => Boolean(text && part && words(text).includes(words(part)))

const INDENT = '  '
/** A longer text goes above what it describes. */
const BESIDE = 100

class Writer {
  readonly lines: string[] = []
  constructor(private readonly language: Language) {}

  get indent(): string {
    return this.language.fence === 'python' ? '    ' : INDENT
  }

  comment(text: string | undefined, indent = ''): string[] {
    return text ? text.split('\n').map((line) => `${indent}${this.language.comment}${line.trim() ? ` ${line.trimEnd()}` : ''}`) : []
  }

  note(item: { default?: string; description?: string; deprecated?: { message: string; replacement?: string }; conflict?: string }): string | undefined {
    const value = item.default !== undefined && !this.language.defaults ? `Default: ${item.default}.` : undefined
    const parts = [
      ...(item.deprecated ? [`Deprecated. ${item.deprecated.message}`.trim()] : []),
      ...(item.description && value && !item.description.includes('\n') ? [`${item.description} ${value}`] : [...(item.description ? [item.description] : []), ...(value ? [value] : [])]),
      ...(item.conflict ? [`(${item.conflict[0].toUpperCase()}${item.conflict.slice(1)}. The code is right.)`] : []),
    ]
    return parts.join('\n') || undefined
  }

  /** Lines of fields, each one with its text beside it or above it. */
  fields = (fields: readonly FieldDoc[], write: (field: FieldDoc, last: boolean) => string): string[] =>
    fields.flatMap((field, at) => {
      const text = this.note(field)
      const line = `${this.indent}${write(field, at === fields.length - 1)}`
      if (!text) return [line]
      return !text.includes('\n') && text.length <= BESIDE ? [`${line} ${this.language.comment} ${text}`] : [...this.comment(text, this.indent), line]
    })

  callable(item: CallableDoc): string[] {
    const many = item.signatures.length > 1
    return [
      ...this.comment(this.note(item)),
      ...item.signatures.flatMap((signature, at) => [
        ...(many && at > 0 ? [''] : []),
        ...this.comment(this.note(signature)),
        // Some languages describe the parameters in the text of the function: once is enough.
        ...signature.params.filter((param) => !says(item.description, param.description)).flatMap((param) => this.comment(this.note(param) ? `${param.name}: ${this.note(param)}` : undefined)),
        ...this.comment(signature.returnsDescription ? `returns: ${signature.returnsDescription}` : undefined),
        this.language.signature(item, signature),
      ]),
      ...item.generated.map((name) => `${this.language.comment} Also takes \`${name}\`, the generated type of the contract with the same options.`),
      ...(item.throws ?? []).map(({ type, description }) => `${this.language.comment} throws ${[type, description?.replace(/\s*\n\s*/g, ' ')].filter(Boolean).join(': ')}`),
    ]
  }

  type(item: TypeDoc): string[] {
    if (item.like) return [`${this.language.comment} ${item.name}: same ${item.mirrors ? `as ${item.like}, and the types inside it are named after it` : `fields as ${item.like}`}`]
    // An object that is only its methods has nothing to declare.
    const keep = item.fields?.length || item.type || item.also || (item.fields && !item.links && (this.language.nominal || !item.methods))
    return [
      ...this.comment(this.note(item)),
      ...(keep ? this.language.declaration(item, this.fields) : [`${this.language.comment} ${item.name}`]),
      ...(item.constructors ?? []).map((signature) => this.language.signature({ call: item.name }, signature)),
      ...(item.methods ?? []).flatMap((method) => ['', ...this.callable(method)]),
    ]
  }
}

const list = (links: readonly Link[]) => links.map(({ name, href }) => `[${name}](${href})`).join(', ')

export function card(entry: EntryDoc, language: Language, head: Head): string {
  const writer = new Writer(language)
  const blocks: string[][] = []
  const add = (lines: string[]) => void (lines.length > 0 && blocks.push(lines))
  add([...head.imports])
  for (const item of entry.callables) add(writer.callable(item))
  if (entry.object) add(writer.type(entry.object))
  if (entry.value) {
    const { name, by, values, type } = entry.value
    add([`${language.comment} The value of ${name} when ${by} is ${values.map((value) => JSON.stringify(value)).join(' or ')}`, `${name}: ${language.type(type)}`])
  }
  for (const item of entry.types.filter(({ like }) => !like)) add(writer.type(item))
  // Together at the end, one in each line.
  add(entry.types.filter(({ like }) => like).flatMap((item) => writer.type(item)))
  const code = blocks.map((lines) => lines.join('\n')).join('\n\n')
  const called = [...entry.callables, ...(entry.object?.methods ?? [])]
  const owners = [...(entry.object ? [entry.object] : []), ...entry.types].filter(({ links }) => links)
  const unions = language.fence === 'kotlin' || language.fence === 'swift'
  const sections = [
    `# ${head.title} (${head.release}, ${language.label})`,
    complete(head.release),
    `\`\`\`${language.fence}\n${code}\n\`\`\``,
    ...(unions && / \| /.test(code) ? ['`|` means one of: the language has no syntax for it.'] : []),
    ...(called.length > 0 && called.every(({ throws }) => throws === null) ? ['The code declares no error. It can still fail with one.'] : []),
    ...entry.parts.map((part) =>
      [part.by ? `\`${part.name}\` depends on \`${part.by}\`. Open the one that you use:` : `${part.name}:`, '', ...part.links.map((link) => `- ${part.by ? link.values.map((value) => `\`${JSON.stringify(value)}\``).join(' or ') : `\`${link.name}\``}: ${link.href}`), ...(part.other ? [`- any other value: \`${language.type(part.other)}\``] : [])].join('\n'),
    ),
    ...(owners.length > 0 ? [['Methods with a card of their own:', '', ...owners.map(({ name, links }) => `- \`${name}\`: ${list(links ?? [])}`)].join('\n')] : []),
    ...(entry.shared.length > 0 ? [`Types used by many functions: ${list(entry.shared)}`] : []),
    ...(head.from ? [`Part of: [${head.from.name}](${head.from.href})`] : []),
  ]
  return `${sections.join('\n\n')}\n`
}
