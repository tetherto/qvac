import { describe, expect, it } from 'vitest'
import { createResolver, inventoryUrlOf, lineTargetOf } from '../scripts/lib/url-resolver'
import { linksOf } from '../scripts/check-links'
import type { DocumentedSoftware } from '../src/lib/versions'

const sdk: DocumentedSoftware = {
  package: '@qvac/sdk',
  kind: 'product',
  path: '/sdk',
  versions: [
    { version: 'v0.25', folder: 'v0.25', current: true, object: 'aaaaaaaaaaaa' },
    { version: 'v0.24', folder: 'v0.24', current: false },
  ],
}
const software = [sdk]

describe('the line a URL points into', () => {
  it('resolves an alias to the current line', () => {
    expect(lineTargetOf('/sdk/latest/quickstart/', software)?.path).toBe('/sdk/v0.25/quickstart')
    expect(lineTargetOf('/sdk/quickstart', software)?.path).toBe('/sdk/v0.25/quickstart')
    expect(lineTargetOf('/sdk.md', software)?.path).toBe('/sdk/v0.25.md')
  })

  it('keeps a versioned path, and ignores an unversioned one', () => {
    expect(lineTargetOf('/sdk/v0.24/quickstart', software)).toMatchObject({ version: 'v0.24' })
    expect(lineTargetOf('/ecosystem/addons', software)).toBeNull()
  })

  it("reads a line's inventory from its object, when the store is known", () => {
    expect(inventoryUrlOf(sdk, 'v0.25', 'https://bucket.example')).toBe(
      'https://bucket.example/sdk/v0.25/aaaaaaaaaaaa/sdk/v0.25/urls.json',
    )
    expect(inventoryUrlOf(sdk, 'v0.24', 'https://bucket.example')).toBeNull()
    expect(inventoryUrlOf(sdk, 'v0.25', undefined)).toBeNull()
  })
})

describe('resolving in an object build of v0.24', () => {
  const resolver = () =>
    createResolver({
      served: new Set(['/sdk/v0.24', '/sdk/v0.24/index.html', '/sdk/v0.24/quickstart', '/sdk/v0.24/quickstart/index.html']),
      holdsShell: false,
      shellInventory: new Set(['/', '/ecosystem', '/og-welcome.png']),
      inventories: new Map([['/sdk@v0.25', new Set(['/sdk/v0.25', '/sdk/v0.25/quickstart'])]]),
      software,
    })

  it('resolves its own pages and names a missing one broken', () => {
    expect(resolver().resolve('/sdk/v0.24/quickstart/#install')).toBe('resolved')
    expect(resolver().resolve('/sdk/v0.24/missing/')).toBe('broken')
  })

  it("resolves another line, through an alias too, against that line's inventory", () => {
    expect(resolver().resolve('/sdk/latest/quickstart/')).toBe('resolved')
    expect(resolver().resolve('/sdk/v0.25/missing/')).toBe('broken')
  })

  it('resolves unversioned pages and public files against the source tree', () => {
    expect(resolver().resolve('/ecosystem/')).toBe('resolved')
    expect(resolver().resolve('/og-welcome.png')).toBe('resolved')
    expect(resolver().resolve('/ecosystem/nowhere/')).toBe('broken')
  })

  it('reports a line with no readable inventory as unverified', () => {
    const r = createResolver({ served: new Set(), holdsShell: false, shellInventory: new Set(), inventories: new Map(), software })
    expect(r.resolve('/sdk/v0.25/quickstart')).toBe('unverified')
    expect([...r.unverifiedLines]).toEqual(['/sdk@v0.25'])
  })
})

describe('the links of a page', () => {
  it('takes on-site links and images, resolved against the page, and skips the rest', () => {
    const html = [
      '<a href="/sdk/v0.25/quickstart/#x">a</a>',
      '<a href="../install/">b</a>',
      '<img alt="d" src="/sdk/v0.25/guide/diagram.png">',
      '<a href="https://example.com/">c</a>',
      '<a href="#top">t</a>',
      '<img src="/sdk/v0.25/_next/static/media/x.png">',
      '<link href="/ignored.css">',
    ].join('')
    expect(linksOf(html, '/sdk/v0.25/guide/')).toEqual([
      '/sdk/v0.25/quickstart/',
      '/sdk/v0.25/install/',
      '/sdk/v0.25/guide/diagram.png',
    ])
  })
})

describe("a versioned collection's own files", () => {
  it('belong to the shell, not to a line', () => {
    expect(lineTargetOf('/sdk/versions.json', software)).toBeNull()
    expect(lineTargetOf('/sdk/llms.txt', software)).toBeNull()
    const r = createResolver({
      served: new Set(['/sdk/v0.25', '/sdk/v0.25/index.html']),
      holdsShell: false,
      shellInventory: new Set(['/sdk/versions.json', '/sdk/llms.txt']),
      inventories: new Map(),
      software,
    })
    expect(r.resolve('/sdk/versions.json')).toBe('resolved')
  })
})
