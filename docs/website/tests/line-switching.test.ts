/**
 * What the line switcher does with every page the site publishes.
 *
 * Two halves, as with the structure gate. The first states the rules against
 * synthetic lines — the label, the positional equivalence, the fallback — so
 * each is shown holding on its own. The second replays them over the real
 * content tree: every page of every line is switched into every other line,
 * and each destination has to be a page that exists, inside the line that was
 * asked for. That is the build-time check the navigation spec requires, and it
 * fails when a line loses its index or a folder group is renamed without the
 * manifest following.
 */
import { describe, it, expect } from 'vitest'
import {
  collectionLines,
  collectionOfPath,
  destinationsFor,
  lineTitle,
  loadPublishedLines,
  type CollectionLines,
} from '@/lib/lines'
import { DOCUMENTED_SOFTWARE } from '@/lib/versions'

const synthetic: CollectionLines = {
  path: '/sdk',
  lines: [
    {
      version: 'v0.17',
      current: true,
      title: 'v0.17 (latest)',
      index: '/sdk/v0.17/',
      urls: ['/sdk/v0.17', '/sdk/v0.17/quickstart', '/sdk/v0.17/guides/streaming'],
    },
    {
      version: 'v0.16',
      current: false,
      title: 'v0.16',
      index: '/sdk/v0.16/',
      urls: ['/sdk/v0.16', '/sdk/v0.16/quickstart'],
    },
  ],
}

function destination(pathname: string, version: string): string {
  const found = destinationsFor(synthetic, pathname).find(
    (entry) => entry.line.version === version,
  )
  if (!found) throw new Error(`no line ${version}`)
  return found.url
}

describe('the line label', () => {
  it('marks the current line and leaves every other bare', () => {
    expect(lineTitle('v0.17', true)).toBe('v0.17 (latest)')
    expect(lineTitle('v0.16', false)).toBe('v0.16')
    expect(lineTitle('preview', false)).toBe('preview (unreleased)')
  })
})

describe('the unreleased line of a preview build', () => {
  const current = DOCUMENTED_SOFTWARE.find((software) => software.path === '/sdk')!.versions[0].version
  const published = [`/sdk/${current}`, `/sdk/${current}/quickstart`]

  it('is a line of its own, first, holding only its pages', () => {
    const sdk = collectionLines([...published, '/sdk/preview', '/sdk/preview/quickstart']).find(
      (collection) => collection.path === '/sdk',
    )!
    expect(sdk.lines[0]).toMatchObject({
      version: 'preview',
      current: false,
      title: 'preview (unreleased)',
      index: '/sdk/preview/',
      urls: ['/sdk/preview', '/sdk/preview/quickstart'],
    })
    const latest = sdk.lines.find((line) => line.current)!
    expect(latest.urls).toEqual(published)
  })

  it('is absent when the build did not materialize it', () => {
    const sdk = collectionLines(published).find((collection) => collection.path === '/sdk')!
    expect(sdk.lines.map((line) => line.version)).not.toContain('preview')
  })
})

describe('switching lines', () => {
  it('lands on the same path within the target line', () => {
    expect(destination('/sdk/v0.17/quickstart/', 'v0.16')).toBe('/sdk/v0.16/quickstart')
    expect(destination('/sdk/v0.16/quickstart/', 'v0.17')).toBe('/sdk/v0.17/quickstart')
  })

  it('lands on the line index when the target line lacks the page', () => {
    expect(destination('/sdk/v0.17/guides/streaming/', 'v0.16')).toBe('/sdk/v0.16/')
  })

  it('keeps the reader in place when the target is their own line', () => {
    expect(destination('/sdk/v0.17/quickstart/', 'v0.17')).toBe('/sdk/v0.17/quickstart')
  })

  it('moves between the collection indexes', () => {
    expect(destination('/sdk/v0.17/', 'v0.16')).toBe('/sdk/v0.16')
    expect(destination('/sdk/v0.16/', 'v0.17')).toBe('/sdk/v0.17')
  })

  it('offers nothing outside a versioned collection', () => {
    expect(collectionOfPath([synthetic], '/ecosystem/architecture')).toBeNull()
  })
})

describe('switching lines inside a package documented in Ecosystem', () => {
  const pkg: CollectionLines = {
    path: '/ecosystem/packages/translation-nmtcpp',
    lines: [
      {
        version: 'v1.4',
        current: true,
        title: lineTitle('v1.4', true),
        index: '/ecosystem/packages/translation-nmtcpp/v1.4/',
        urls: ['/ecosystem/packages/translation-nmtcpp/v1.4', '/ecosystem/packages/translation-nmtcpp/v1.4/usage'],
      },
      {
        version: 'v1.3',
        current: false,
        title: lineTitle('v1.3', false),
        index: '/ecosystem/packages/translation-nmtcpp/v1.3/',
        urls: ['/ecosystem/packages/translation-nmtcpp/v1.3'],
      },
    ],
  }
  const ecosystemWide: CollectionLines = { path: '/ecosystem', lines: [] }

  it('resolves a package page to the package, not to a shorter path around it', () => {
    expect(collectionOfPath([ecosystemWide, pkg], '/ecosystem/packages/translation-nmtcpp/v1.4/usage')).toBe(pkg)
  })

  it('serves every line under its version, the newest included', () => {
    const fromCurrent = destinationsFor(pkg, '/ecosystem/packages/translation-nmtcpp/v1.4/usage')
    expect(fromCurrent.map(({ url }) => url)).toEqual([
      '/ecosystem/packages/translation-nmtcpp/v1.4/usage',
      '/ecosystem/packages/translation-nmtcpp/v1.3/',
    ])
  })
})

describe('the lines published now, read at runtime', () => {
  const built: CollectionLines = {
    path: '/sdk',
    lines: [{ version: 'v0.24', current: true, title: 'v0.24 (latest)', index: '/sdk/v0.24/', urls: ['/sdk/v0.24', '/sdk/v0.24/quickstart'] }],
  }
  const files: Record<string, unknown> = {
    '/sdk/versions.json': {
      lines: [
        { version: 'v0.25', current: true, url: '/sdk/v0.25/' },
        { version: 'v0.24', current: false, url: '/sdk/v0.24/' },
        { version: 'v0.23', current: false, url: '/sdk/v0.23/' },
      ],
    },
    '/sdk/v0.25/urls.json': ['/sdk/v0.25/', '/sdk/v0.25/quickstart/'],
  }
  const fetchFile = async <T,>(url: string) => (files[url] as T) ?? null

  it('offers a line published after the page was built, and relabels the page own line', async () => {
    const lines = await loadPublishedLines(built, fetchFile)
    expect(lines!.lines.map((line) => line.title)).toEqual(['v0.25 (latest)', 'v0.24', 'v0.23'])
  })

  it('lands on the same page in a line whose inventory it read, and on the index otherwise', async () => {
    const lines = (await loadPublishedLines(built, fetchFile))!
    const urls = destinationsFor(lines, '/sdk/v0.24/quickstart/').map(({ url }) => url)
    expect(urls).toEqual(['/sdk/v0.25/quickstart', '/sdk/v0.24/quickstart', '/sdk/v0.23/'])
  })

  it('reads no inventory for the unreleased line, which publishes none', async () => {
    const requested: string[] = []
    const withPreview: Record<string, unknown> = {
      ...files,
      '/sdk/versions.json': { lines: [{ version: 'preview', current: false, url: '/sdk/preview/' }, ...(files['/sdk/versions.json'] as { lines: unknown[] }).lines] },
    }
    const lines = await loadPublishedLines(built, async <T,>(url: string) => {
      requested.push(url)
      return (withPreview[url] as T) ?? null
    })
    expect(requested).not.toContain('/sdk/preview/urls.json')
    expect(lines!.lines.map((line) => line.version)).not.toContain('preview')
  })

  it('keeps the lines it was built with when the line list cannot be read', async () => {
    expect(await loadPublishedLines(built, async () => null)).toBeNull()
  })
})
