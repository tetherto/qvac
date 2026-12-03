import { describe, expect, it } from 'vitest'
import {
  dependencySegment,
  lineOfFile,
  packageManifestPath,
  resolveLink,
  type Line,
} from '../src/lib/remark-line-links'
import type { DocumentedSoftware } from '../src/lib/versions'

const sdk: DocumentedSoftware = {
  package: '@qvac/sdk',
  kind: 'product',
  path: '/sdk',
  versions: [
    { version: 'v0.25', folder: 'v0.25', current: true },
    { version: 'v0.24', folder: 'v0.24', current: false },
  ],
}
const cli: DocumentedSoftware = {
  package: '@qvac/cli',
  kind: 'product',
  path: '/cli',
  versions: [{ version: 'v0.21', folder: 'v0.21', current: true }],
}
const software = [sdk, cli]

const cliLine = (dependencies: Record<string, string>): Line => ({ collection: 'cli', segment: 'v0.21', dependencies })

describe('links inside a documentation line', () => {
  it('resolves the unreleased preview line within itself', () => {
    const line = lineOfFile('/repo/docs/website/content/docs/sdk/preview/ai-capabilities/translation.mdx')
    expect(line).toMatchObject({ collection: 'sdk', segment: 'preview' })
    expect(resolveLink('/sdk/reference/api/translate/', line!)).toBe('/sdk/preview/reference/api/translate/')
  })

  it('resolves the current line within itself too, since no page answers the version-less paths', () => {
    const line: Line = { collection: 'sdk', segment: 'v0.25' }
    expect(resolveLink('/sdk/quickstart/', line, software)).toBe('/sdk/v0.25/quickstart/')
    expect(resolveLink('/sdk', line, software)).toBe('/sdk/v0.25/')
    expect(resolveLink('/sdk/quickstart/#install', line, software)).toBe('/sdk/v0.25/quickstart/#install')
  })

  it('leaves a link that already names a line or an alias alone', () => {
    const line: Line = { collection: 'sdk', segment: 'v0.25' }
    for (const url of ['/sdk/v0.24/quickstart/', '/sdk/latest/quickstart/', '/sdk/preview/']) {
      expect(resolveLink(url, line, software)).toBe(url)
    }
  })

  it('leaves a link to an unversioned page alone', () => {
    expect(resolveLink('/ecosystem/addons/', { collection: 'sdk', segment: 'v0.25' }, software)).toBe('/ecosystem/addons/')
  })
})

describe('links into another versioned collection', () => {
  it('land on the line the page package depends on', () => {
    expect(resolveLink('/sdk/quickstart/', cliLine({ '@qvac/sdk': '^0.24.0' }), software)).toBe('/sdk/v0.24/quickstart/')
  })

  it('take the highest published line a range with alternatives accepts', () => {
    expect(dependencySegment(sdk, { '@qvac/sdk': '^0.24.0 || ^0.25.0' })).toBe('v0.25')
  })

  it('use the latest alias when the package does not depend on the target', () => {
    expect(resolveLink('/cli/serve/', { collection: 'sdk', segment: 'v0.25', dependencies: {} }, software)).toBe(
      '/cli/latest/serve/',
    )
  })

  it('use the latest alias when no published line satisfies the range', () => {
    expect(resolveLink('/sdk/quickstart/', cliLine({ '@qvac/sdk': '^0.26.0' }), software)).toBe('/sdk/latest/quickstart/')
  })

  it('use the latest alias from a page outside every versioned collection', () => {
    expect(resolveLink('/sdk/quickstart/', { collection: '', segment: 'latest', dependencies: {} }, software)).toBe(
      '/sdk/latest/quickstart/',
    )
  })
})

describe("a package's manifest", () => {
  it('sits beside the documentation kept in the package', () => {
    expect(packageManifestPath('packages/sdk/docs/users')).toBe('packages/sdk/package.json')
  })

  it('is unknown for documentation laid out otherwise', () => {
    expect(packageManifestPath('docs/website/content/docs/sdk/v0.24')).toBeNull()
  })
})
