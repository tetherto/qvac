import { describe, expect, it } from 'vitest'
import { displacedLine, lineOf, packageDirOf, pinTag, planPin, releasesVersion, withObjectIds, type PinRequest } from '../scripts/update-pins'
import { parseVersionsFile, type VersionsFile } from '../src/lib/versions-file'

const declaration = (lines: unknown[]): VersionsFile =>
  parseVersionsFile('sdk.json', {
    package: '@qvac/sdk',
    kind: 'product',
    path: '/sdk',
    paths: ['packages/sdk/docs/users', 'packages/sdk/examples'],
    lines,
  })

const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)

const request = (overrides: Partial<PinRequest> = {}): PinRequest => ({
  ref: 'release-sdk-0.24.0',
  sha: SHA_B,
  packageVersion: '0.24.0',
  releasesVersion: true,
  changedSince: () => true,
  ...overrides,
})

describe('pinning a release', () => {
  it('reads the line and the package directory', () => {
    expect(lineOf('0.24.1')).toBe('v0.24')
    expect(packageDirOf(declaration([{ version: 'v0.23', ref: 'release-x-v0.23', sha: 'abc1234' }]))).toBe('packages/sdk')
  })

  it('declares a new minor first, pinned to the release branch', () => {
    const { move, next } = planPin(declaration([{ version: 'v0.23', ref: 'release-sdk-0.23.2', sha: SHA_A }]), request())
    expect(move).toEqual({ kind: 'declare', version: 'v0.24' })
    expect(next.lines[0]).toEqual({ version: 'v0.24', ref: 'release-sdk-0.24.0', sha: SHA_B })
    expect(next.lines).toHaveLength(2)
  })

  it('leaves a retired minor retired', () => {
    const retired = parseVersionsFile('sdk.json', {
      package: '@qvac/sdk',
      kind: 'product',
      path: '/sdk',
      paths: ['packages/sdk/docs/users'],
      retired: ['v0.22'],
      lines: [{ version: 'v0.23', ref: 'release-sdk-0.23.2', sha: SHA_A }],
    })
    const { move, next } = planPin(retired, request({ ref: 'release-sdk-0.22.3', packageVersion: '0.22.3' }))
    expect(move).toEqual({ kind: 'unchanged', version: 'v0.22', reason: 'retired' })
    expect(next).toBe(retired)
  })

  it('moves the pin of a patch release to the later branch, even with no documentation change', () => {
    const { move, next } = planPin(
      declaration([{ version: 'v0.24', ref: 'release-sdk-0.24.0', sha: SHA_A }]),
      request({ ref: 'release-sdk-0.24.1', packageVersion: '0.24.1', changedSince: () => false }),
    )
    expect(move).toMatchObject({ kind: 'move', from: { ref: 'release-sdk-0.24.0', sha: SHA_A } })
    expect(next.lines[0]).toEqual({ version: 'v0.24', ref: 'release-sdk-0.24.1', sha: SHA_B })
  })

  it('moves the pin to a documentation fix merged into the same branch', () => {
    const { move } = planPin(declaration([{ version: 'v0.24', ref: 'release-sdk-0.24.0', sha: SHA_A }]), request())
    expect(move.kind).toBe('move')
  })

  it('leaves the pin when nothing documented changed on the same branch', () => {
    const { move, next } = planPin(
      declaration([{ version: 'v0.24', ref: 'release-sdk-0.24.0', sha: SHA_A }]),
      request({ changedSince: () => false }),
    )
    expect(move).toMatchObject({ kind: 'unchanged', reason: 'no documented path changed' })
    expect(next.lines[0]).toMatchObject({ sha: SHA_A })
  })

  it('never moves a pin back to an earlier patch branch', () => {
    const { move } = planPin(
      declaration([{ version: 'v0.24', ref: 'release-sdk-0.24.2', sha: SHA_A }]),
      request({ ref: 'release-sdk-0.24.1', packageVersion: '0.24.1' }),
    )
    expect(move).toMatchObject({ kind: 'unchanged', reason: 'release-sdk-0.24.2 releases a later patch' })
  })

  it('moves a pin from a train branch to a later patch of the package, whatever the train is named', () => {
    // CLI 0.22.0 shipped on the SDK train, whose branch names the engine's 0.26.0.
    const { move } = planPin(
      declaration([{ version: 'v0.22', ref: 'release-train-sdk-0.26.0', sha: SHA_A }]),
      request({ ref: 'release-cli-0.22.1', packageVersion: '0.22.1', versionAt: () => '0.22.0' }),
    )
    expect(move).toMatchObject({ kind: 'move', version: 'v0.22' })
  })

  it('reads the pinned commit before the branch names to refuse an older release', () => {
    const { move } = planPin(
      declaration([{ version: 'v0.22', ref: 'release-cli-0.22.1', sha: SHA_A }]),
      request({ ref: 'release-train-sdk-0.27.0', packageVersion: '0.22.0', versionAt: () => '0.22.1' }),
    )
    expect(move).toMatchObject({ kind: 'unchanged', reason: 'release-cli-0.22.1 releases a later patch' })
  })

  it('keeps a later patch pinned before its bump when a docs fix lands on the earlier patch', () => {
    // release-train-sdk-0.26.1 was pinned by a docs push before its bump merged,
    // so its commit still reads 0.26.0, the same as the earlier patch's.
    const { move, next } = planPin(
      declaration([{ version: 'v0.26', ref: 'release-train-sdk-0.26.1', sha: SHA_A }]),
      request({ ref: 'release-train-sdk-0.26.0', packageVersion: '0.26.0', versionAt: () => '0.26.0' }),
    )
    expect(move).toEqual({ kind: 'unchanged', version: 'v0.26', reason: 'release-train-sdk-0.26.1 releases a later patch' })
    expect(next.lines).toEqual([{ version: 'v0.26', ref: 'release-train-sdk-0.26.1', sha: SHA_A }])
  })

  it('never moves the previous line onto a new branch cut before its bump', () => {
    // release-sdk-0.25.0 cut from a main still at 0.24.x: its version reads as v0.24.
    const { move, next } = planPin(
      declaration([{ version: 'v0.24', ref: 'release-sdk-0.24.0', sha: SHA_A }]),
      request({ ref: 'release-sdk-0.25.0', packageVersion: '0.24.0', releasesVersion: false }),
    )
    expect(move).toEqual({ kind: 'unchanged', version: 'v0.24', reason: 'not the version this branch releases yet' })
    expect(next.lines).toEqual([{ version: 'v0.24', ref: 'release-sdk-0.24.0', sha: SHA_A }])
  })

  it('declares the line of a main bumped before the cut', () => {
    // release-sdk-0.25.0 names 0.25.0, so a main that already held it counts.
    const { move } = planPin(
      declaration([{ version: 'v0.24', ref: 'release-sdk-0.24.0', sha: SHA_A }]),
      request({ ref: 'release-sdk-0.25.0', packageVersion: '0.25.0', releasesVersion: true }),
    )
    expect(move).toEqual({ kind: 'declare', version: 'v0.25' })
  })

  it('declares no line from a branch whose bump has not merged yet', () => {
    // release-sdk-0.26.0 cut from a main at 0.25.x, with v0.25 never declared.
    const { move, next } = planPin(
      declaration([{ version: 'v0.24', ref: 'release-sdk-0.24.0', sha: SHA_A }]),
      request({ ref: 'release-sdk-0.26.0', packageVersion: '0.25.0', releasesVersion: false }),
    )
    expect(move).toEqual({ kind: 'unchanged', version: 'v0.25', reason: 'not the version this branch releases yet' })
    expect(next.lines).toEqual([{ version: 'v0.24', ref: 'release-sdk-0.24.0', sha: SHA_A }])
  })

  it('still moves the pin to a documentation fix on a branch whose version was never bumped from main', () => {
    const { move } = planPin(
      declaration([{ version: 'v0.25', ref: 'release-sdk-0.25.0', sha: SHA_A }]),
      request({ ref: 'release-sdk-0.25.0', packageVersion: '0.25.0', releasesVersion: false }),
    )
    expect(move.kind).toBe('move')
  })

  it('moves the pin to a patch branch cut from a main that already holds its version', () => {
    const { move } = planPin(
      declaration([{ version: 'v0.25', ref: 'release-sdk-0.25.0', sha: SHA_A }]),
      request({ ref: 'release-sdk-0.25.1', packageVersion: '0.25.1', releasesVersion: true }),
    )
    expect(move).toMatchObject({ kind: 'move', version: 'v0.25' })
  })

  it('declares an older minor in version order', () => {
    const { next } = planPin(
      declaration([
        { version: 'v0.25', ref: 'release-sdk-0.25.0', sha: SHA_A },
        { version: 'v0.23', ref: 'release-sdk-0.23.0', sha: SHA_A },
      ]),
      request(),
    )
    expect(next.lines.map((line) => line.version)).toEqual(['v0.25', 'v0.24', 'v0.23'])
  })
})

describe('previewing a release pull request', () => {
  it('overrides the pinned line of the released package with the checkout, and reports what it cannot preview', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const path = await import('node:path')
    const { previewFlags } = await import('../scripts/release-preview-flags')
    const root = mkdtempSync(path.join(tmpdir(), 'preview-'))
    const write = (file: string, value: unknown) => {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
      writeFileSync(path.join(root, file), JSON.stringify(value))
    }
    const base = { kind: 'product', retired: [] }
    write('docs/website/versions/sdk.json', { ...base, package: '@qvac/sdk', path: '/sdk', paths: ['packages/sdk/docs/users'], lines: [{ version: 'v0.24', ref: 'release-sdk-0.24.0', sha: SHA_A }] })
    write('docs/website/versions/cli.json', { ...base, package: '@qvac/cli', path: '/cli', paths: ['packages/cli/docs/users'], lines: [{ version: 'v0.18', ref: 'release-x-v0.18', sha: 'abc1234' }] })
    write('pr/packages/sdk/package.json', { version: '0.24.1' })
    write('pr/packages/cli/package.json', { version: '0.19.0' })

    expect(previewFlags('pr', ['sdk'], root)).toEqual({ flags: ['--override sdk@v0.24=pr'], notes: [] })
    expect(previewFlags('pr', ['cli'], root)).toEqual({ flags: [], notes: ['@qvac/cli v0.19: not pinned on main yet, so it cannot be previewed'] })
  })
})

describe('the version a release branch releases', () => {
  it('is the one a package branch names, even when main held it before the cut', () => {
    expect(releasesVersion('release-sdk-0.25.1', 'packages/sdk', '0.25.1', '0.25.1')).toBe(true)
    expect(releasesVersion('release-sdk-0.26.0', 'packages/sdk', '0.25.0', '0.25.0')).toBe(false)
    expect(releasesVersion('release-sdk-0.26.0', 'packages/sdk', '0.26.0', '0.25.0')).toBe(true)
  })

  it('on a train branch, any version other than the one it was cut with', () => {
    expect(releasesVersion('release-train-sdk-0.26.0', 'packages/cli', '0.20.0', '0.19.2')).toBe(true)
    expect(releasesVersion('release-train-sdk-0.26.0', 'packages/cli', '0.19.2', '0.19.2')).toBe(false)
  })
})

describe('the tag that keeps a pinned commit reachable', () => {
  it('names the package, the line and the commit, and never reads as a release tag', () => {
    const tag = pinTag('packages/sdk', 'v0.26', SHA_B)
    expect(tag).toBe(`docs/sdk-v0.26-${'b'.repeat(12)}`)
    expect(tag).not.toMatch(/^[a-z0-9-]+-v\d+\.\d+\.\d+$/)
  })
})

describe('the line a new pin pushes down', () => {
  it('is the previous current line, held in place or pinned, when a newer line is declared first', () => {
    const before = declaration([{ version: 'v0.25', ref: 'release-x-v0.25', sha: 'abc1234' }, { version: 'v0.24', ref: 'release-x-v0.24', sha: 'abc1234' }])
    const { next } = planPin(before, request({ ref: 'release-sdk-0.26.0', packageVersion: '0.26.0' }))
    expect(displacedLine(before, next)).toEqual({ version: 'v0.25', ref: 'release-x-v0.25', sha: 'abc1234' })

    const pinned = declaration([{ version: 'v0.26', ref: 'release-sdk-0.26.0', sha: SHA_A }])
    const newer = planPin(pinned, request({ ref: 'release-sdk-0.27.0', packageVersion: '0.27.0' }))
    expect(displacedLine(pinned, newer.next)).toMatchObject({ version: 'v0.26' })
  })

  it('is none when the new line is not the newest', () => {
    const inPlace = declaration([{ version: 'v0.25', ref: 'release-x-v0.25', sha: 'abc1234' }])
    const older = planPin(inPlace, request({ ref: 'release-sdk-0.24.3', packageVersion: '0.24.3' }))
    expect(displacedLine(inPlace, older.next)).toBeNull()
  })
})

describe('recording object ids', () => {
  it('sets the id of each named line and keeps its pin', () => {
    const before = declaration([
      { version: 'v0.26', ref: 'release-sdk-0.26.0', sha: SHA_A },
      { version: 'v0.25', ref: 'release-x-v0.25', sha: 'abc1234' },
    ])
    const next = withObjectIds(before, { 'v0.26': '0123456789abcdef', 'v0.25': 'fedcba9876543210' })
    expect(next.lines).toEqual([
      { version: 'v0.26', ref: 'release-sdk-0.26.0', sha: SHA_A, object: '0123456789abcdef' },
      { version: 'v0.25', ref: 'release-x-v0.25', sha: 'abc1234', object: 'fedcba9876543210' },
    ])
  })

  it('refuses a line the file does not declare', () => {
    expect(() => withObjectIds(declaration([{ version: 'v0.25', ref: 'release-x-v0.25', sha: 'abc1234' }]), { 'v0.30': '0123456789abcdef' })).toThrow(
      /declares no line v0\.30/,
    )
  })

  it('drops a moved line\'s old id with its old pin', () => {
    const before = declaration([{ version: 'v0.26', ref: 'release-sdk-0.26.0', sha: SHA_A, object: '0123456789abcdef' }])
    const { next } = planPin(before, request({ ref: 'release-sdk-0.26.1', sha: SHA_B, packageVersion: '0.26.1' }))
    expect(next.lines[0]).not.toHaveProperty('object')
  })
})
