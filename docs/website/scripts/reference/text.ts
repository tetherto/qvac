/** The texts of the code, cleaned of the marks of their tools. No word is removed. */
import type { Deprecation, Field } from '../surface/ir'

export function textOf(text: string | undefined): string | undefined {
  const own = text
    // `{@link name}`, `{@link name | text}`.
    ?.replace(/\{@(?:link|linkcode|linkplain)\s+([^}|\s]+)(?:\s*\|\s*|\s+)?([^}]*)\}/g, (_, name: string, label: string) => label.trim() || `\`${name}\``)
    // The dash between the name of a parameter and its text.
    .replace(/^\s*-\s+/, '')
    .trim()
  return own || undefined
}

export const deprecationOf = (item: Deprecation): Deprecation => ({ ...item, message: textOf(item.message) ?? '' })

/** The first sentence, in one line. */
export function firstSentence(text: string | undefined): string | undefined {
  const line = text?.split(/\n\s*\n/)[0].replace(/\s+/g, ' ').trim()
  if (!line) return undefined
  const end = /^.*?[.!?](?=\s+[A-Z`]|$)/.exec(line.replace(/\b(e\.g|i\.e|etc|vs)\./g, (found) => found.replace(/\./g, '\u0001')))
  return (end ? end[0] : line).replace(/\u0001/g, '.')
}

const plain = (value: string) => value.replace(/^[`"']+|[`"'.,;:)]+$/g, '').toLowerCase()

/** The default that a text says, when it says one in a form that is not ambiguous. */
function saidDefault(text: string): string | undefined {
  const match = /\bdefaults? (?:to|is|=)?\s*(`[^`]+`|"[^"]+"|true\b|false\b|-?\d+(?:\.\d+)?\b)/i.exec(text) ?? /(`[^`]+`|"[^"]+"|\btrue|\bfalse) (?:\(default\)|by default)/i.exec(text)
  return match ? plain(match[1]) : undefined
}

/** A text that the type does not agree with. The type is right, and a person corrects the text. */
export function conflictOf({ optional, default: value, description, type }: Field): string | undefined {
  const said = description && saidDefault(description)
  if (!said) return undefined
  if (!optional && value === undefined) return `the text says that the default is ${said}, and the type requires a value`
  const simple = (text: string) => /^(true|false|-?\d+(\.\d+)?|[a-z0-9_-]+)$/.test(text)
  if (value !== undefined && simple(said) && simple(plain(value)) && plain(value) !== said && Number(plain(value)) !== Number(said)) return `the text says that the default is ${said}, and the code has ${value}`
  if (type.kind === 'union' && type.of.every((part) => part.kind === 'literal') && simple(said) && !type.of.some((part) => part.kind === 'literal' && plain(String(part.value)) === said)) {
    return `the text says that the default is ${said}, which the type does not accept`
  }
  return undefined
}
