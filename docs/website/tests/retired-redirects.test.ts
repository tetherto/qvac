import { readFileSync } from 'node:fs'
import * as path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ALIAS_MARKER,
  PUBLISHED_MARKER,
  RETIRED_MARKER,
  aliasRules,
  expandLineRedirects,
  publishedRules,
  retiredRules,
} from '../src/lib/line-redirects'
import { invalidRules } from '../scripts/check-redirects'
import { DOCUMENTED_SOFTWARE, type DocumentedSoftware } from '../src/lib/versions'

/**
 * The redirect rules of every documentation line are generated from the
 * versions files and expanded into the exported `_redirects` at build, so
 * publishing or retiring a line is one edit to its versions file.
 */

const source = readFileSync(path.join(import.meta.dirname, '..', 'public', '_redirects'), 'utf-8')
const fields = (text: string) =>
  text.split('\n').map((line) => line.trim().split(/\s+/)).filter((f) => f.length >= 3 && f[0].startsWith('/'))

const demo: DocumentedSoftware = {
  package: '@qvac/demo',
  kind: 'product',
  path: '/demo',
  versions: [
    { version: 'v1.2', folder: 'v1.2', current: true },
    { version: 'v1.1', folder: 'v1.1', current: false },
  ],
  retired: ['v1.0'],
}

describe('the source redirects', () => {
  it('carries each marker once, and no hand-written line rule', () => {
    expect(source.split('\n').filter((line) => line.trim() === PUBLISHED_MARKER)).toHaveLength(1)
    expect(source.split('\n').filter((line) => line.trim() === RETIRED_MARKER)).toHaveLength(1)
    expect(source.split('\n').filter((line) => line.trim() === ALIAS_MARKER)).toHaveLength(1)
    for (const software of DOCUMENTED_SOFTWARE) {
      expect(fields(source).filter(([from]) => from.startsWith(`${software.path}/v`))).toEqual([])
    }
  })
})

describe('the generated rules', () => {
  it('serve every published line, the current one included', () => {
    const rules = fields(publishedRules([demo]).join('\n'))
    expect(rules.map(([from, to, status]) => [from, to, status])).toEqual([
      ['/demo/v1.2/', '/demo/v1.2/index.html', '200'],
      ['/demo/v1.2', '/demo/v1.2/', '301'],
      ['/demo/v1.2/*', '/demo/v1.2/:splat/index.html', '200'],
      ['/demo/v1.1/', '/demo/v1.1/index.html', '200'],
      ['/demo/v1.1', '/demo/v1.1/', '301'],
      ['/demo/v1.1/*', '/demo/v1.1/:splat/index.html', '200'],
    ])
  })

  it("send every address of a retired line to the collection's latest alias", () => {
    const rules = fields(retiredRules([demo]).join('\n'))
    expect(rules.map(([from, to, status]) => [from, to, status])).toEqual([
      ['/demo/v1.0/', '/demo/latest/', '301'],
      ['/demo/v1.0', '/demo/latest/', '301'],
      ['/demo/v1.0/*', '/demo/latest/:splat', '301'],
    ])
  })

  it('proxy a line with an object: slash forms to bare keys, then the bare root, the splat and the root twin', () => {
    const withObjects: DocumentedSoftware = {
      ...demo,
      versions: [{ version: 'v1.2', folder: 'v1.2', current: true, object: 'abc123abc123' }, demo.versions[1]],
    }
    const rules = fields(publishedRules([withObjects], 'https://bucket.example/').join('\n'))
    const target = 'https://bucket.example/demo/v1.2/abc123abc123/demo/v1.2'
    expect(rules.map(([from, to, status]) => [from, to, status])).toEqual([
      ['/demo/v1.2/', target, '200'],
      ['/demo/v1.2/:a/', `${target}/:a`, '200'],
      ['/demo/v1.2/:a/:b/', `${target}/:a/:b`, '200'],
      ['/demo/v1.2/:a/:b/:c/', `${target}/:a/:b/:c`, '200'],
      ['/demo/v1.2/:a/:b/:c/:d/', `${target}/:a/:b/:c/:d`, '200'],
      ['/demo/v1.2/:a/:b/:c/:d/:e/', `${target}/:a/:b/:c/:d/:e`, '200'],
      ['/demo/v1.2', '/demo/v1.2/', '301'],
      ['/demo/v1.2/*', `${target}/:splat`, '200'],
      ['/demo/v1.2.md', `${target}.md`, '200'],
      // A line without an object is served from files in this build.
      ['/demo/v1.1/', '/demo/v1.1/index.html', '200'],
      ['/demo/v1.1', '/demo/v1.1/', '301'],
      ['/demo/v1.1/*', '/demo/v1.1/:splat/index.html', '200'],
    ])
  })

  it('serve lines from files when no origin is given, objects or not', () => {
    const withObjects: DocumentedSoftware = {
      ...demo,
      versions: [{ version: 'v1.2', folder: 'v1.2', current: true, object: 'abc123abc123' }],
    }
    expect(publishedRules([withObjects]).join('\n')).not.toContain('abc123abc123')
  })

  it("alias a collection's version-less and latest paths to its current line, temporarily", () => {
    const rules = fields(aliasRules([demo]).join('\n'))
    expect(rules.map(([from, to, status]) => [from, to, status])).toEqual([
      ['/demo/latest/*', '/demo/v1.2/:splat', '302'],
      ['/demo/latest.md', '/demo/v1.2.md', '302'],
      ['/demo.md', '/demo/v1.2.md', '302'],
      ['/demo/*', '/demo/v1.2/:splat', '302'],
      ['/demo', '/demo/v1.2/', '302'],
    ])
  })

  it('alias no platform package, whose version-less path is its index', () => {
    expect(aliasRules([{ ...demo, kind: 'platform', path: '/ecosystem/packages/demo' }])).toEqual([])
  })

  it('serve every version of an platform package, whose bare path is its index', () => {
    const pkg: DocumentedSoftware = { ...demo, kind: 'platform', path: '/ecosystem/packages/demo',
      versions: [{ version: 'v1.2', folder: 'v1.2', current: false }], retired: [] }
    expect(fields(publishedRules([pkg]).join('\n'))[0][0]).toBe('/ecosystem/packages/demo/v1.2/')
  })

  it('expand in place of the markers, the aliases after every line and every other rule', () => {
    const expanded = expandLineRedirects(
      `/a /b 301\n${PUBLISHED_MARKER}\n/c /d 301\n${RETIRED_MARKER}\n/e /f 301\n${ALIAS_MARKER}\n/* /404.html 404`,
      [demo],
    )
    const sources = fields(expanded).map(([from]) => from)
    expect(sources[0]).toBe('/a')
    expect(sources.indexOf('/c')).toBe(7)
    const firstAlias = sources.indexOf('/demo/latest/*')
    expect(firstAlias).toBeGreaterThan(sources.indexOf('/e'))
    expect(firstAlias).toBeGreaterThan(sources.lastIndexOf('/demo/v1.0/*'))
    expect(sources.at(-1)).toBe('/*')
  })

  it('generate only rules the provider accepts', () => {
    const expanded = expandLineRedirects(
      `${PUBLISHED_MARKER}\n${RETIRED_MARKER}\n${ALIAS_MARKER}`,
      [{ ...demo, versions: [{ version: 'v1.2', folder: 'v1.2', current: true, object: 'abc123abc123' }] }],
      'https://bucket.example',
    )
    expect(invalidRules(expanded)).toEqual([])
    expect(invalidRules(source)).toEqual([])
  })

  it('name a rule the provider would reject', () => {
    expect(invalidRules('/a/*/b /c 301')).toEqual([expect.stringMatching(/splat may only end/)])
    expect(invalidRules('/a /b 299')).toEqual([expect.stringMatching(/unsupported status/)])
    expect(invalidRules('/a/ /a.md 301 Header:Accept=text/markdown')).toEqual([expect.stringMatching(/header condition/)])
  })

  it('refuse a file that lost a marker', () => {
    expect(() => expandLineRedirects('/a /b 301', [demo])).toThrow(/must carry the marker/)
  })

  it('never serve a retired line as published', () => {
    for (const software of DOCUMENTED_SOFTWARE) {
      for (const version of software.retired ?? []) {
        expect(publishedRules([software]).some((rule) => rule.includes(`${software.path}/${version}/index.html`))).toBe(false)
      }
    }
  })
})
