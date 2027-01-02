/** Texts of the code as MDX: what a person wrote as Markdown stays, and nothing in it is a tag or an expression. */
import type { Literal, TypeNode } from '../surface/ir'

/** Blocks and spans of code, which MDX does not read. */
const CODE = /(^```[\s\S]*?^```[^\S\n]*$|(`+)(?!`)[\s\S]*?(?<!`)\2(?!`))/m

/** Applies a change to the text outside code. */
function outsideCode(text: string, change: (part: string) => string): string {
  const match = CODE.exec(text)
  if (!match) return change(text)
  return change(text.slice(0, match.index)) + match[0] + outsideCode(text.slice(match.index + match[0].length), change)
}

/** One `~` is a folder, and two are a strikethrough. */
export const escaped = (text: string): string => outsideCode(text, (part) => part.replace(/[{}<]/g, '\\$&').replace(/~(?=[\s\S]*~)|(?<=~[\s\S]*)~/g, '\\~'))

/** A sentence right below a list is not part of its last item. */
export const separated = (text: string): string => text.replace(/^(\s*(?:[-*]|\d+\.)\s[^\n]*(?:\n[^\S\n]+[^\n]+)*[.:!?)])\n(?=[A-Z`])/gm, '$1\n\n')

/** A span of code. The text can have the mark of a span. */
export function code(text: string): string {
  const marks = '`'.repeat(Math.max(0, ...[...text.matchAll(/`+/g)].map(([found]) => found.length)) + 1)
  return marks.length > 1 ? `${marks} ${text} ${marks}` : `\`${text}\``
}

/** A text in one cell of a table. Its paragraphs and its lists stay, one in each line. */
export const cell = (text: string): string =>
  text
    .trim()
    .replace(/\n\s*\n/g, '<br />')
    .replace(/\n\s*(?=([-*]|\d+\.)\s)/g, '<br />')
    .replace(/\s*\n\s*/g, ' ')
    .replace(/\|/g, '\\|')

export const table = (head: readonly string[], rows: readonly (readonly string[])[]): string =>
  [head, head.map(() => '---'), ...rows].map((row) => `| ${row.join(' | ')} |`).join('\n')

/** A value of the package, as a reader writes it. A text is the text, with no quotes. */
export function valueOf(type: TypeNode): string {
  const written = (value: Literal) => code(String(value))
  if (type.kind === 'literal') return written(type.value)
  if (type.kind === 'tuple') return type.items.map(valueOf).join(', ') || '—'
  if (type.kind !== 'object') throw new Error(`a list has a value of kind "${type.kind}", and it needs a fixed one`)
  // The first field names it: `completion` (version 1).
  const [first, ...others] = type.fields
  if (!first) return '—'
  const more = others.map(({ name, type: own }) => `${name} ${own.kind === 'literal' && typeof own.value !== 'string' ? own.value : valueOf(own)}`)
  return `${valueOf(first.type)}${more.length > 0 ? ` (${more.join(', ')})` : ''}`
}
