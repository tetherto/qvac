import { readFileSync } from 'node:fs'
import * as path from 'node:path'
import { describe, expect, it } from 'vitest'
import { expandBuiltRules } from '../src/lib/line-redirects'

const SOURCE = ['/older/   /old/   301', '# @if-built /new/', '/old/   /new/   301', '# @else', '/new/   /old/   301', '# @end', '/*   /404   404'].join('\n')
const FILE = readFileSync(path.join(import.meta.dirname, '../public/_redirects'), 'utf-8')

describe('a rule that depends on a page', () => {
  it('moves the old address when the new page is built', () => {
    expect(expandBuiltRules(SOURCE, () => true).split('\n')).toEqual(['/older/   /new/   301', '/old/   /new/   301', '/*   /404   404'])
  })

  it('leaves the old page where it is before that', () => {
    expect(expandBuiltRules(SOURCE, () => false).split('\n')).toEqual(['/older/   /old/   301', '/new/   /old/   301', '/*   /404   404'])
  })

  it('fails on a block that is not closed', () => {
    expect(() => expandBuiltRules('# @if-built /new/', () => true)).toThrow('never closes')
  })
})

describe('the addresses of the API pages that the reference replaces', () => {
  const rule = (text: string, from: string) => text.split('\n').find((line) => line.startsWith(`${from} `))?.split(/\s+/).slice(1)

  it('redirect to the index of the reference when it is built', () => {
    const text = expandBuiltRules(FILE, () => true)
    expect(rule(text, '/sdk/reference/api/')).toEqual(['/sdk/api/', '301'])
    expect(rule(text, '/sdk/reference/api.md')).toEqual(['/sdk/api.md', '301'])
    expect(rule(text, '/rag/api-reference/')).toEqual(['/rag/api/', '301'])
    expect(rule(text, '/reference/api/')).toEqual(['/sdk/api/', '301'])
    expect(rule(text, '/sdk/api/')).toBeUndefined()
  })

  it('stay as they are while the published line has the old page', () => {
    const text = expandBuiltRules(FILE, () => false)
    expect(rule(text, '/sdk/reference/api/')).toBeUndefined()
    expect(rule(text, '/sdk/api/')).toEqual(['/sdk/reference/api/', '301'])
  })
})
