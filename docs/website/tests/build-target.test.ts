import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import {
  contentPatterns,
  objectAssetPrefix,
  readBuildTarget,
  rendersLine,
} from '../src/lib/build-target'
import { toDocumentedSoftware } from '../src/lib/versions'
import { parseVersionsFile } from '../src/lib/versions-file'
import { planBuild } from '../scripts/build'
import { serveArgs } from '../scripts/serve'

const sdk = toDocumentedSoftware(
  parseVersionsFile('sdk.json', {
    package: '@qvac/sdk',
    kind: 'product',
    path: '/sdk',
    paths: ['packages/sdk/docs/users'],
    lines: [
      { version: 'v0.25', ref: 'release-x-v0.25', sha: 'abc1234' },
      { version: 'v0.24', ref: 'release-x-v0.24', sha: 'abc1234' },
    ],
  }),
)
const software = [sdk]

// The matcher Fumadocs applies to a collection's `files` (no types published).
const picomatch = createRequire(import.meta.url)('picomatch') as (
  patterns: string | string[],
) => (file: string) => boolean

const matches = (patterns: string[] | undefined, file: string) =>
  patterns === undefined || picomatch(patterns.filter((p) => !p.startsWith('!')))(file) &&
    !patterns.filter((p) => p.startsWith('!')).some((p) => picomatch(p.slice(1))(file))

describe('the build target', () => {
  it('renders every line when unset', () => {
    expect(readBuildTarget({}, software)).toEqual({ kind: 'all' })
  })

  it('reads a shell, with or without preview lines', () => {
    expect(readBuildTarget({ DOCS_BUILD_TARGET: 'shell' }, software)).toEqual({ kind: 'shell', includePreview: false })
    expect(readBuildTarget({ DOCS_BUILD_TARGET: 'shell', DOCS_INCLUDE_PREVIEW: 'true' }, software)).toEqual({
      kind: 'shell',
      includePreview: true,
    })
  })

  it('reads an object and resolves its line', () => {
    const target = readBuildTarget({ DOCS_BUILD_TARGET: 'object', DOCS_OBJECT: 'sdk@v0.24' }, software)
    expect(target).toMatchObject({ kind: 'object', line: { version: 'v0.24' } })
  })

  it('rejects an unknown target, a malformed object, and an undeclared line', () => {
    expect(() => readBuildTarget({ DOCS_BUILD_TARGET: 'full' }, software)).toThrow(/shell or object/)
    expect(() => readBuildTarget({ DOCS_BUILD_TARGET: 'object', DOCS_OBJECT: 'sdk' }, software)).toThrow(/<software>@<version>/)
    expect(() => readBuildTarget({ DOCS_BUILD_TARGET: 'object', DOCS_OBJECT: 'sdk@v9.9' }, software)).toThrow(/no versions file/)
  })
})

describe('the content a target renders', () => {
  const shell = contentPatterns({ kind: 'shell', includePreview: false }, 'doc', software)
  const shellPreview = contentPatterns({ kind: 'shell', includePreview: true }, 'doc', software)
  const object = contentPatterns(readBuildTarget({ DOCS_BUILD_TARGET: 'object', DOCS_OBJECT: 'sdk@v0.25' }, software), 'doc', software)

  it('keeps every file when every line is built', () => {
    expect(contentPatterns({ kind: 'all' }, 'doc', software)).toBeUndefined()
  })

  it('leaves every published line out of a shell', () => {
    expect(matches(shell, 'ecosystem/index.mdx')).toBe(true)
    expect(matches(shell, 'sdk/v0.25/index.mdx')).toBe(false)
    expect(matches(shell, 'sdk/v0.24/guide/index.mdx')).toBe(false)
    expect(matches(shell, 'sdk/preview/index.mdx')).toBe(false)
    expect(matches(shellPreview, 'sdk/preview/index.mdx')).toBe(true)
  })

  it('keeps only its own line in an object', () => {
    expect(matches(object, 'sdk/v0.25/guide/index.mdx')).toBe(true)
    expect(matches(object, 'sdk/v0.24/index.mdx')).toBe(false)
    expect(matches(object, 'ecosystem/index.mdx')).toBe(false)
  })

  it('names the extensions of each collection kind', () => {
    expect(matches(shell, 'ecosystem/diagram.png')).toBe(false)
    const meta = contentPatterns({ kind: 'shell', includePreview: false }, 'meta', software)
    expect(matches(meta, 'ecosystem/meta.json')).toBe(true)
    expect(matches(meta, 'ecosystem/index.mdx')).toBe(false)
  })
})

describe('what each target renders', () => {
  const object = readBuildTarget({ DOCS_BUILD_TARGET: 'object', DOCS_OBJECT: 'sdk@v0.24' }, software)

  it('serves an object under its line', () => {
    expect(objectAssetPrefix(object)).toBe('/sdk/v0.24')
    expect(objectAssetPrefix({ kind: 'shell', includePreview: false })).toBeUndefined()
  })

  it('gives line routes to their object, and to a shell only for preview', () => {
    expect(rendersLine('/sdk', 'v0.24', object)).toBe(true)
    expect(rendersLine('/sdk', 'v0.25', object)).toBe(false)
    expect(rendersLine('/sdk', 'v0.24', { kind: 'shell', includePreview: true })).toBe(false)
    expect(rendersLine('/sdk', 'preview', { kind: 'shell', includePreview: true })).toBe(true)
  })
})

describe('the build and serve commands', () => {
  it('plans a shell without published lines', () => {
    const plan = planBuild(['shell', '--preview'])
    expect(plan.env).toEqual({ DOCS_BUILD_TARGET: 'shell', DOCS_INCLUDE_PREVIEW: 'true' })
    expect(plan.steps[0]).toEqual(['bun', 'run', 'scripts/materialize-lines.ts', '--preview-only', '--include-dev'])
  })

  it('plans an object for one line', () => {
    const plan = planBuild(['object', 'sdk@v0.24'])
    expect(plan.env).toEqual({ DOCS_BUILD_TARGET: 'object', DOCS_OBJECT: 'sdk@v0.24' })
    expect(plan.steps[0]).toEqual(['bun', 'run', 'scripts/materialize-lines.ts', '--only', 'sdk@v0.24'])
  })

  it('rejects an unknown target', () => {
    expect(() => planBuild(['full'])).toThrow(/usage/)
  })

  it('proxies missing paths to the origin, when one is set', () => {
    expect(serveArgs(undefined)).not.toContain('--proxy')
    expect(serveArgs('https://staging.example/some/path')).toEqual(
      expect.arrayContaining(['--proxy', 'https://staging.example']),
    )
    expect(() => serveArgs('ftp://x')).toThrow(/http/)
  })
})
