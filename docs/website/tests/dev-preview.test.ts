import * as path from 'node:path'
import { describe, expect, it } from 'vitest'
import { previewSources } from '../scripts/dev'

const MONOREPO = path.resolve(import.meta.dirname, '..', '..', '..')

/** The folders `npm run dev` watches to refresh the preview lines. */
describe('the preview sources', () => {
  it('are the declared paths of each product kept in the monorepo', () => {
    const files = {
      'demo.json': {
        package: '@qvac/demo',
        kind: 'product',
        path: '/demo',
        paths: ['packages/sdk/docs/users', 'packages/sdk/examples', 'packages/sdk/does-not-exist'],
        lines: [],
      },
      'elsewhere.json': {
        package: '@qvac/elsewhere',
        kind: 'product',
        path: '/elsewhere',
        repo: 'tetherto/elsewhere',
        paths: ['packages/cli/docs/users'],
        lines: [],
      },
    }
    expect(previewSources(files, MONOREPO)).toEqual([
      path.join(MONOREPO, 'packages/sdk/docs/users'),
      path.join(MONOREPO, 'packages/sdk/examples'),
    ])
  })

  it('cover the documentation root of every product the site declares', () => {
    const sources = previewSources()
    for (const root of ['packages/sdk/docs/users', 'packages/sdk-tools/docs/users', 'packages/rag/docs/users']) {
      expect(sources).toContain(path.join(MONOREPO, root))
    }
  })
})
