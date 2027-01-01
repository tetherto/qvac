import { describe, expect, it } from 'vitest'
import {
  toGithubAnnotations,
  toGithubSummary,
  toJson,
  toText,
  type Diagnostic,
} from '../scripts/contract/diagnostics'

const diagnostic = (change: Partial<Diagnostic> = {}): Diagnostic => ({
  rule: 'section-max-words',
  level: 'warning',
  collection: 'demo',
  file: 'packages/demo/docs/users/b.mdx',
  line: 10,
  section: 'b#one',
  message: 'Too long.',
  ...change,
})

const list = [
  diagnostic(),
  diagnostic({ line: 2, message: 'First.' }),
  diagnostic({ file: 'packages/demo/docs/users/a.mdx', rule: 'page-type', level: 'error', section: null }),
]

describe('the outputs of a check', () => {
  it('writes text grouped by page, in the order of the lines', () => {
    expect(toText(list)).toBe(
      [
        'packages/demo/docs/users/a.mdx',
        '  10  error  page-type  Too long.',
        '',
        'packages/demo/docs/users/b.mdx',
        '  2  warning  section-max-words  First.',
        '  10  warning  section-max-words  Too long.',
        '',
        '2  section-max-words',
        '1  page-type',
        '',
        '1 error, 2 warnings',
      ].join('\n'),
    )
  })

  it('writes the same list as JSON', () => {
    expect(JSON.parse(toJson(list))).toHaveLength(3)
    expect(JSON.parse(toJson(list))[1]).toEqual(diagnostic({ line: 2, message: 'First.' }))
  })

  it('writes annotations with the errors first, and escapes them', () => {
    const lines = toGithubAnnotations([diagnostic({ message: '100% a\nb: c' }), list[2]]).split('\n')
    expect(lines).toEqual([
      '::error file=packages/demo/docs/users/a.mdx,line=10,title=page-type::Too long.',
      '::warning file=packages/demo/docs/users/b.mdx,line=10,title=section-max-words::100%25 a%0Ab: c',
    ])
  })

  it('lists every problem in the job summary', () => {
    const many = Array.from({ length: 60 }, (_, line) => diagnostic({ line, message: 'a | <b>' }))
    const summary = toGithubSummary('Docs contract', many)
    expect(summary.match(/a \\\| &lt;b>/g)).toHaveLength(60)
    expect(summary).toContain('| `section-max-words` | 60 |')
  })

  it('says when there is nothing to report', () => {
    expect(toText([])).toBe('No problems found.')
    expect(toJson([])).toBe('[]')
    expect(toGithubAnnotations([])).toBe('')
  })
})
