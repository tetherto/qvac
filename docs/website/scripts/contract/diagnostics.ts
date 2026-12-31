/**
 * The format in which a check of the documentation reports a problem, and its
 * three outputs. Knows nothing about the contract, so other checks can use it.
 */

export type Level = 'warning' | 'error'

export interface Diagnostic {
  /** The entity and the name of the rule: `section-max-words`. */
  rule: string
  level: Level
  collection: string
  /** From the root of the repository. */
  file: string
  line: number
  /** `<page>#<anchor>`, or `null` when the problem is not in a section. */
  section: string | null
  /** The problem and the rule behind it, enough to correct it. */
  message: string
}

/** By file, then by line. */
export function sortDiagnostics(diagnostics: readonly Diagnostic[]): Diagnostic[] {
  const key = (text: string, other: string) => (text < other ? -1 : text > other ? 1 : 0)
  return [...diagnostics].sort(
    (a, b) => key(a.file, b.file) || a.line - b.line || key(a.rule, b.rule) || key(a.message, b.message),
  )
}

function countByRule(diagnostics: readonly Diagnostic[]): [string, number][] {
  const counts = new Map<string, number>()
  for (const { rule } of diagnostics) counts.set(rule, (counts.get(rule) ?? 0) + 1)
  return [...counts].sort(([a, m], [b, n]) => n - m || (a < b ? -1 : 1))
}

function summary(diagnostics: readonly Diagnostic[]): string {
  const errors = diagnostics.filter(({ level }) => level === 'error').length
  const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
  return `${count(errors, 'error')}, ${count(diagnostics.length - errors, 'warning')}`
}

/** Grouped by page, for a person. */
export function toText(diagnostics: readonly Diagnostic[]): string {
  if (diagnostics.length === 0) return 'No problems found.'
  const lines: string[] = []
  let file = ''
  for (const diagnostic of sortDiagnostics(diagnostics)) {
    if (diagnostic.file !== file) {
      file = diagnostic.file
      lines.push(...(lines.length > 0 ? [''] : []), file)
    }
    lines.push(`  ${diagnostic.line}  ${diagnostic.level}  ${diagnostic.rule}  ${diagnostic.message}`)
  }
  lines.push('', ...countByRule(diagnostics).map(([rule, count]) => `${count}  ${rule}`), '', summary(diagnostics))
  return lines.join('\n')
}

export function toJson(diagnostics: readonly Diagnostic[]): string {
  return JSON.stringify(sortDiagnostics(diagnostics), null, 2)
}

const escapeData = (text: string) => text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')
const escapeProperty = (text: string) => escapeData(text).replace(/:/g, '%3A').replace(/,/g, '%2C')

/**
 * Annotations, errors first. GitHub shows only a few for each step, so
 * `toGithubSummary` has the complete list.
 */
export function toGithubAnnotations(diagnostics: readonly Diagnostic[]): string {
  const sorted = sortDiagnostics(diagnostics)
  return [...sorted.filter(({ level }) => level === 'error'), ...sorted.filter(({ level }) => level !== 'error')]
    .map(
      ({ level, file, line, rule, message }) =>
        `::${level} file=${escapeProperty(file)},line=${line},title=${escapeProperty(rule)}::${escapeData(message)}`,
    )
    .join('\n')
}

/** The job summary, in Markdown: the count of each rule, and every problem. */
export function toGithubSummary(title: string, diagnostics: readonly Diagnostic[]): string {
  if (diagnostics.length === 0) return `## ${title}\n\nNo problems found.\n`
  const cell = (text: string) =>
    text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
  return [
    `## ${title}`,
    '',
    `${summary(diagnostics)}.`,
    '',
    '| Rule | Problems |',
    '| --- | --- |',
    ...countByRule(diagnostics).map(([rule, count]) => `| \`${rule}\` | ${count} |`),
    '',
    '| Page | Line | Level | Rule | Problem |',
    '| --- | --- | --- | --- | --- |',
    ...sortDiagnostics(diagnostics).map(
      ({ file, line, level, rule, message }) => `| ${cell(file)} | ${line} | ${level} | \`${rule}\` | ${cell(message)} |`,
    ),
    '',
  ].join('\n')
}
