import { describe, expect, it } from 'vitest'
import { resolve, parseRules } from '../scripts/check-redirects'
import { expandBuiltRules, formerRules, publishedRules } from '../src/lib/line-redirects'
import { formerAddress } from '../src/lib/moved-pages'
import type { DocumentedSoftware } from '../src/lib/versions'

/** A collection that left an address, and the one that can take it. */
const TOOLS: DocumentedSoftware = {
  package: '@qvac/tools',
  kind: 'product',
  path: '/tools',
  versions: [
    { version: 'v1.3', folder: '(v1.3)' },
    { version: 'v1.2', folder: 'v1.2' },
  ],
  retired: ['v1.1'],
  former: [{ path: '/old', versions: ['v1.2', 'v1.1'] }],
}
const TAKER: DocumentedSoftware = {
  package: '@qvac/old',
  kind: 'product',
  path: '/old',
  versions: [
    { version: 'v1.4', folder: '(v1.4)' },
    { version: 'v1.2', folder: 'v1.2' },
  ],
}

const TOOLS_FILES = ['tools/index.html', 'tools.md', 'tools/server/index.html', 'tools/server.md', 'tools/v1.2/index.html', 'tools/v1.2.md', 'tools/v1.2/server/index.html', 'tools/v1.2/server.md']
const TAKER_FILES = ['old/index.html', 'old.md', 'old/v1.2/index.html']

function site(software: DocumentedSoftware[], files: string[]) {
  const built = new Set(files)
  const text = expandBuiltRules([...publishedRules(software), ...formerRules(software)].join('\n'), (url) => built.has(`${url.slice(1)}index.html`))
  return (url: string) => {
    const { ok, chain } = resolve(url, parseRules(text), built)
    return ok ? chain.slice(1) : 'not found'
  }
}

describe('the addresses that a collection had before', () => {
  const go = site([TOOLS], TOOLS_FILES)

  it.each([
    ['its index', '/old/', ['/tools/']],
    ['its index, with no slash', '/old', ['/tools/']],
    ['its Markdown', '/old.md', ['/tools.md']],
    ['a page', '/old/server/', ['/tools/server']],
    ['the Markdown of a page', '/old/server.md', ['/tools/server.md']],
    ['a version that is published', '/old/v1.2/', ['/tools/v1.2/']],
    ['a page of a version that is published', '/old/v1.2/server/', ['/tools/v1.2/server']],
    ['a version that is not published', '/old/v1.1/', ['/tools/']],
    ['the Markdown of a version that is published', '/old/v1.2.md', ['/tools/v1.2.md']],
    ['the Markdown of a version that is not published', '/old/v1.1.md', ['/tools.md']],
    ['a page of a version that is not published', '/old/v1.1/server/', ['/tools/server']],
  ])('lead to the same page in one redirect: %s', (_, from, to) => {
    expect(go(from)).toEqual(to)
  })
})

describe('an address that another collection took', () => {
  const go = site([TOOLS, TAKER], [...TOOLS_FILES, ...TAKER_FILES])

  it('serves the pages of the new collection', () => {
    expect(go('/old/')).toEqual([])
    expect(go('/old.md')).toEqual([])
  })

  it('serves its version, when the other one had the same number', () => {
    expect(go('/old/v1.2/')).toEqual([])
  })

  it('still redirects what the new collection does not have', () => {
    expect(go('/old/server/')).toEqual(['/tools/server'])
    expect(go('/old/v1.2/server/')).toEqual(['/tools/v1.2/server'])
  })
})

describe('a link to an address that a collection had before', () => {
  const none = () => false
  const taken = (page: string) => page === '/old'
  const sdk = { collection: 'sdk', version: 'v1.0' }

  it('goes to the collection that left', () => {
    expect(formerAddress('/old/server#start', [TOOLS], none, sdk)).toBe('/tools/server#start')
    expect(formerAddress('/old/', [TOOLS], none, null)).toBe('/tools')
  })

  it('stays when the new collection has the page', () => {
    expect(formerAddress('/old#a', [TOOLS, TAKER], taken, sdk)).toBe('/old#a')
    expect(formerAddress('/old/server', [TOOLS, TAKER], taken, sdk)).toBe('/tools/server')
  })

  it('means the pages of its own collection, in a version written at the old address', () => {
    expect(formerAddress('/old#a', [TOOLS, TAKER], taken, { collection: 'tools', version: 'v1.2' })).toBe('/tools#a')
    expect(formerAddress('/old#a', [TOOLS, TAKER], taken, { collection: 'tools', version: 'v1.3' })).toBe('/old#a')
  })

  it('does not change in a page of the new collection, or for another address', () => {
    expect(formerAddress('/old/x', [TOOLS], none, { collection: 'old', version: '' })).toBe('/old/x')
    expect(formerAddress('/older', [TOOLS], none, sdk)).toBe('/older')
  })
})
