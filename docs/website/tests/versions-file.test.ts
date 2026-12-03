import { readdirSync } from 'node:fs'
import * as path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseVersionsFile } from '../src/lib/versions-file'
import { declaredSoftware, toDocumentedSoftware } from '../src/lib/versions'

/** The versions files are validated before anything reads them. */

const valid = {
  package: '@qvac/sdk',
  kind: 'product',
  path: '/sdk',
  paths: ['packages/sdk/docs/users'],
  lines: [
    { version: 'v0.24', ref: 'release-sdk-0.24.1', sha: 'abc1234' },
    { version: 'v0.23', ref: 'release-x-v0.23', sha: 'abc1234' },
  ],
}

const malformed = (patch: Record<string, unknown>) => () =>
  parseVersionsFile('sdk.json', { ...valid, ...patch })

describe('a versions file', () => {
  it('accepts pinned and in-place lines, newest first', () => {
    expect(parseVersionsFile('sdk.json', valid).lines).toHaveLength(2)
  })

  it('rejects a patch-shaped line and names the file', () => {
    expect(malformed({ lines: [{ version: 'v0.24.1', ref: 'release-x-v0.24.1', sha: 'abc1234' }] })).toThrow(
      /versions\/sdk\.json is malformed[\s\S]*never a patch/,
    )
  })

  it('rejects lines out of order', () => {
    expect(
      malformed({ lines: [{ version: 'v0.23', ref: 'release-x-v0.23', sha: 'abc1234' }, { version: 'v0.24', ref: 'release-x-v0.24', sha: 'abc1234' }] }),
    ).toThrow(/newest first/)
  })

  it('rejects a duplicate line', () => {
    expect(
      malformed({ lines: [{ version: 'v0.24', ref: 'release-x-v0.24', sha: 'abc1234' }, { version: 'v0.24', ref: 'release-x-v0.24', sha: 'abc1234' }] }),
    ).toThrow(/declared twice/)
  })

  it('rejects a line that is both published and retired', () => {
    expect(malformed({ retired: ['v0.23'] })).toThrow(/both published and retired/)
  })

  it('rejects a pinned line without a commit', () => {
    expect(malformed({ lines: [{ version: 'v0.24', ref: 'release-sdk-0.24.1' }] })).toThrow(/malformed/)
  })

  it('rejects an unknown field', () => {
    expect(malformed({ owner: 'docs' })).toThrow(/malformed/)
  })

  it('accepts an object id on a pinned or an in-place line', () => {
    const file = parseVersionsFile('sdk.json', {
      ...valid,
      lines: [
        { version: 'v0.24', ref: 'release-sdk-0.24.1', sha: 'abc1234', object: '0123456789abcdef' },
        { version: 'v0.23', ref: 'release-x-v0.23', sha: 'abc1234', object: 'fedcba9876543210' },
      ],
    })
    expect(file.lines.map((line) => line.object)).toEqual(['0123456789abcdef', 'fedcba9876543210'])
  })

  it('rejects an object id that is not a lowercase hex digest', () => {
    expect(
      malformed({ lines: [{ version: 'v0.24', ref: 'release-sdk-0.24.1', sha: 'abc1234', object: 'ABC-123' }] }),
    ).toThrow(/object id/)
  })

  it('accepts a per-line documentation root on a pinned line', () => {
    const file = parseVersionsFile('sdk.json', {
      ...valid,
      lines: [{ version: 'v0.24', ref: 'docs/sdk-v0.24-abc1234abc12', sha: 'abc1234', root: 'docs/website/content/docs/sdk/v0.24' }],
    })
    expect(file.lines[0]).toMatchObject({ root: 'docs/website/content/docs/sdk/v0.24' })
  })

  it('rejects a root that is absolute or climbs out of the repository', () => {
    for (const root of ['/docs/sdk', 'docs/../../etc']) {
      expect(
        malformed({ lines: [{ version: 'v0.24', ref: 'release-sdk-0.24.1', sha: 'abc1234', root }] }),
      ).toThrow(/repository-relative/)
    }
  })

  it('rejects a root on an in-place line', () => {
    expect(malformed({ lines: [{ version: 'v0.24', inPlace: true, root: 'docs/sdk' }] })).toThrow(/malformed/)
  })
})

describe('the manifest derived from it', () => {
  it('makes the first line of a collection current', () => {
    const software = toDocumentedSoftware(parseVersionsFile('sdk.json', valid))
    expect(software.versions.map((entry) => entry.current)).toEqual([true, false])
    expect(software.versions.map((entry) => entry.folder)).toEqual(['v0.24', 'v0.23'])
  })

  it("makes a package's first line current, like a product's", () => {
    const software = toDocumentedSoftware(
      parseVersionsFile('demo.json', { ...valid, kind: 'platform', path: '/ecosystem/packages/demo' }),
    )
    expect(software.versions.map((entry) => entry.current)).toEqual([true, false])
    expect(software.versions.map((entry) => entry.folder)).toEqual(['v0.24', 'v0.23'])
  })

  it('parses every file shipped under versions/', () => {
    expect(declaredSoftware().map(({ file }) => file).sort()).toEqual(
      readdirSync(path.resolve(import.meta.dirname, '..', 'versions')).filter((name) => name.endsWith('.json')).sort(),
    )
  })
})
