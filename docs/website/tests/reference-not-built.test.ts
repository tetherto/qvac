import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { NOT_BUILT, notBuiltReferences } from '../scripts/reference/not-built'

let out: string
beforeEach(() => {
  out = mkdtempSync(path.join(tmpdir(), 'not-built-'))
})
afterEach(() => rmSync(out, { recursive: true, force: true }))

function page(url: string, body: string): void {
  mkdirSync(path.join(out, path.dirname(url)), { recursive: true })
  writeFileSync(path.join(out, `${url}.md`), `---\ntitle: "API reference"\n---\n\n${body}`)
}

it('finds only the previews that were built without their reference', () => {
  page('kit/preview/api', NOT_BUILT)
  page('tool/preview/api', 'Every function.')
  page('kit/v1/guide', NOT_BUILT)
  expect(notBuiltReferences(out)).toEqual(['/kit/preview/api'])
})
