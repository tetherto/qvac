import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { describe, expect, it } from 'vitest'
import { lineOfFile, resolveLink, resolveUnbuilt, UNBUILT } from '../src/lib/remark-line-links'

describe('links inside a documentation line', () => {
  it('resolves the unreleased preview line within itself', () => {
    const line = lineOfFile('/repo/docs/website/content/docs/sdk/preview/ai-capabilities/translation.mdx')
    expect(line).toEqual({ collection: 'sdk', segment: 'preview' })
    expect(resolveLink('/sdk/reference/api/translate/', line!)).toBe('/sdk/preview/reference/api/translate/')
  })

  it('leaves the current line alone, since it answers the version-less paths', () => {
    const current = '/repo/docs/website/content/docs/sdk/(v0.23)/index.mdx'
    expect(lineOfFile(current)).toBeNull()
  })

  it('leaves a link outside the collection alone', () => {
    expect(resolveLink('/cli/http-server', { collection: 'sdk', segment: 'preview' })).toBe('/cli/http-server')
  })

  it('leads to the page that says how to build a reference, in a preview that does not have it', () => {
    const content = mkdtempSync(path.join(tmpdir(), 'links-'))
    const line = { collection: 'kit', segment: 'preview' }
    mkdirSync(path.join(content, 'kit/preview/api'), { recursive: true })
    expect(resolveUnbuilt('/kit/preview/api/open#errors', line, content)).toBe('/kit/preview/api/open#errors')
    writeFileSync(path.join(content, 'kit/preview/api', UNBUILT), '')
    expect(resolveUnbuilt('/kit/preview/api/open#errors', line, content)).toBe('/kit/preview/api/')
    expect(resolveUnbuilt('/kit/preview/guide', line, content)).toBe('/kit/preview/guide')
    expect(resolveUnbuilt('/other/api/open', line, content)).toBe('/other/api/open')
  })
})
