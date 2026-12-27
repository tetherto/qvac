import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { describe, expect, it } from 'vitest'
import { dropCurrencyMarkers, retargetReleaseNotes, withoutCurrencyMarker } from '../scripts/lib/line-titles'

describe('the currency marker of a page title', () => {
  it('leaves the series and drops only the marker', () => {
    expect(withoutCurrencyMarker('---\ntitle: API Summary — v0.25.x (latest)\n---\nBody (latest)\n')).toBe(
      '---\ntitle: API Summary — v0.25.x\n---\nBody (latest)\n',
    )
  })

  it('is absent from most titles, which are left alone', () => {
    expect(withoutCurrencyMarker('---\ntitle: Translation\n---\n')).toBeNull()
  })

  it('is dropped from every page of a line that is no longer current', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'line-titles-'))
    try {
      mkdirSync(path.join(dir, 'reference'))
      writeFileSync(path.join(dir, 'reference', 'api.mdx'), '---\ntitle: API Summary — v0.25.x (latest)\n---\n')
      writeFileSync(path.join(dir, 'index.mdx'), '---\ntitle: Overview\n---\n')
      expect(await dropCurrencyMarkers(dir)).toEqual([path.join(dir, 'reference', 'api.mdx')])
      expect(readFileSync(path.join(dir, 'reference', 'api.mdx'), 'utf-8')).toContain('title: API Summary — v0.25.x\n')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('the release notes link of a line', () => {
  const meta = '{ "pages": ["api", "external:[Release Notes](https://github.com/tetherto/qvac/releases/tag/sdk-v0.25.0)"] }'

  it('points at the first release of the line', () => {
    expect(retargetReleaseNotes(meta, 'sdk', 'v0.26')).toContain('/releases/tag/sdk-v0.26.0)')
  })

  it('is absent from software whose reference names no release', () => {
    expect(retargetReleaseNotes('{ "pages": ["api"] }', 'sdk', 'v0.26')).toBeNull()
  })
})
