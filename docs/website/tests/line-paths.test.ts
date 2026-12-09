import { readdirSync, readFileSync, statSync } from 'node:fs'
import * as path from 'node:path'
import { describe, expect, it } from 'vitest'
import { declaredSoftware } from '../src/lib/versions'

/**
 * A pinned line is extracted from its commit path by path, so every source a
 * page imports with `file=<rootDir>/…` has to sit under a path its versions
 * file declares. A line held in place reads the working tree and would never
 * show the gap; the first pinned release would fail to build.
 */

const MONOREPO = path.resolve(import.meta.dirname, '..', '..', '..')

function pages(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) return pages(full)
    return /\.mdx?$/.test(entry) ? [full] : []
  })
}

describe('the paths a versions file declares', () => {
  for (const { file, declaration } of declaredSoftware()) {
    it(`cover every source the pages of ${file} import`, () => {
      const root = path.join(MONOREPO, declaration.paths[0])
      const imported = new Set<string>()
      for (const page of pages(root)) {
        for (const [, target] of readFileSync(page, 'utf-8').matchAll(/file=<rootDir>\/([^\s#]+)/g)) {
          // Transpiled examples are produced from the declared sources in the snapshot.
          if (target.includes('/dist/examples/')) continue
          imported.add(target)
        }
      }
      const uncovered = [...imported].filter(
        (target) => !declaration.paths.some((declared) => target.startsWith(`${declared.replace(/\/$/, '')}/`)),
      )
      expect(uncovered).toEqual([])
    })
  }
})
