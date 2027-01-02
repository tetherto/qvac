import { mkdirSync, writeFileSync } from 'node:fs'
import * as path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { plan } from '../scripts/surface/plan'
import { temporary } from './surface-helpers'

let root: string
beforeAll(() => {
  root = temporary()
  const put = (file: string, value: unknown) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), JSON.stringify(value))
  }
  put('packages/one/package.json', { name: '@demo/one' })
  put('packages/two/package.json', { name: '@demo/two' })
  put('docs/website/versions/one.json', {
    package: '@demo/one',
    surface: [
      { id: 'js', adapter: 'typescript', entry: 'packages/one/src/index.ts', client: 'js-ts' },
      { id: 'python', adapter: 'python', entry: 'packages/one-python/src/__init__.py', client: 'python', sources: ['packages/one-python/src'] },
    ],
  })
  put('docs/website/versions/two.json', { package: '@demo/two', surface: [{ id: 'js', adapter: 'typescript', entry: 'packages/two/src/index.ts' }] })
  put('docs/website/versions/three.json', { package: '@demo/three' })
})

const rows = (...changed: string[]) => plan(root, changed).rows.map((row) => `${row.package}/${row.entry}`)

describe('the plan of CI', () => {
  it('builds every entry of a package that reads a changed file, for its reference', () => {
    expect(rows('packages/two/src/a.ts')).toEqual(['two/js'])
    expect(rows('packages/one-python/src/a.py')).toEqual(['one/js', 'one/python'])
    expect(rows('packages/one/src/a.ts')).toEqual(['one/js', 'one/python'])
  })

  it('builds every package when the generator of the reference changes', () => {
    expect(rows('docs/website/scripts/reference/card.ts')).toEqual(['one/js', 'one/python', 'two/js'])
    expect(plan(root, ['docs/website/scripts/reference/card.ts']).reader).toBe(false)
  })

  it('builds nothing for other files', () => {
    expect(rows('packages/one-python/test/a.py', 'packages/two/docs/users/index.mdx', 'packages/twos/a.ts', 'docs/website/app/page.tsx')).toEqual([])
    expect(rows()).toEqual([])
  })

  it('builds a package when its values change, and everything when the reader does', () => {
    expect(rows('docs/website/versions/two.json')).toEqual(['two/js'])
    expect(plan(root, ['docs/website/scripts/surface/ids.ts'])).toMatchObject({ reader: true, rows: [{ package: 'one', entry: 'js', npm: '@demo/one' }, { entry: 'python' }, { package: 'two' }] })
    expect(plan(root, 'all').rows).toHaveLength(3)
    expect(plan(root, ['packages/two/src/a.ts']).reader).toBe(false)
  })
})
