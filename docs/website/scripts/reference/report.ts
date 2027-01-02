/** What a person corrects in the code, or decides about, after a build. */
import type { Reference } from './build'

/** More than this is a number, and the whole list is in the file. */
const LINES = 10

const SECTIONS = [
  ['alone', 'with a page of their own, because nothing says what they are equal to'],
  ['clashes', 'with another address, because theirs was taken'],
  ['large', 'cards over the limit, which have no part to split'],
  ['conflicts', 'texts that the code does not agree with'],
  ['undescribed', 'with no description'],
] as const

const linesOf = (reference: Reference, key: (typeof SECTIONS)[number][0]): string[] =>
  key === 'large' ? reference.report.large.map(({ card, tokens }) => `${card}: ${tokens} tokens`) : reference.report[key]

/** `limit` cuts the long lists. The file has them whole. */
export function reportText(reference: Reference, limit = LINES): string {
  const lines = [`${reference.release}: ${reference.index.length} functions and objects, ${reference.cards.size} cards`]
  for (const [key, title] of SECTIONS) {
    const items = linesOf(reference, key)
    if (items.length === 0) continue
    lines.push(`  ${items.length} ${title}`, ...items.slice(0, limit).map((item) => `    ${item}`))
    if (items.length > limit) lines.push(`    and ${items.length - limit} more`)
  }
  return lines.join('\n')
}
