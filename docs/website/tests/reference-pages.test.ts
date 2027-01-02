import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import * as path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { writeCards } from '../scripts/generate-llm-md-files'
import { referenceFor } from '../scripts/reference/line'
import type { ReferenceView } from '../src/lib/reference-view'
import type { VersionsFile } from '../src/lib/versions-file'
import { checkout, command, temporary } from './surface-helpers'

let root: string
let surfaces: string
beforeAll(async () => {
  root = checkout()
  surfaces = temporary()
  expect((await command(root, surfaces)).code).toBe(0)
}, 60_000)

/** A line with one page, as the materializer leaves it. */
function line(name: string, options: { page?: string; folder?: string; kind?: 'commit' | 'tree' } = {}) {
  const websiteRoot = temporary()
  const folder = options.folder ?? '(v1.0)'
  const pages = path.join(websiteRoot, 'content/docs/ecosystem/packages', name, folder)
  const snapshot = path.join(websiteRoot, '.lines', name, 'v1.0')
  mkdirSync(pages, { recursive: true })
  writeFileSync(path.join(pages, 'index.mdx'), options.page ?? '---\ntitle: A\npageType: index\n---\n')
  const software = JSON.parse(readFileSync(path.join(root, 'versions', `${name}.json`), 'utf-8')) as VersionsFile
  const version = folder.replace(/[()]/g, '')
  const run = (from = surfaces) => referenceFor({ software, slug: `ecosystem/packages/${name}`, version, folder, source: { kind: options.kind ?? 'tree' } }, { websiteRoot, snapshot, pages }, { surfaces: from })
  const read = (file: string) => readFileSync(path.join(websiteRoot, file), 'utf-8')
  const view = (slug: string) => JSON.parse(read(`.lines/${name}/v1.0/.reference/api/pages/${slug}.json`)) as ReferenceView
  return { websiteRoot, pages, snapshot, run, read, view }
}

describe('the reference of a line', () => {
  it('has a page for each function, whose data is beside the snapshot', () => {
    const made = line('rpc')
    expect(made.run()).toContain('API reference with')
    const page = readFileSync(path.join(made.pages, 'api/open.mdx'), 'utf-8')
    expect(page).toContain('title: "open"')
    expect(page).toContain('pageType: "api-reference"')
    expect(page).toContain('names: ["client.engines.open"]')
    expect(page).toContain('<Reference data=".lines/rpc/v1.0/.reference/api/pages/open.json" />')
    expect(existsSync(path.join(made.snapshot, '.reference/api/cards/open/python.md'))).toBe(true)
  })

  it('shows only the languages that have the function, and says which ones do not', () => {
    const made = line('rpc')
    made.run()
    const view = made.view('missing')
    expect(view.kind === 'symbol' && view.entries.map(({ slug }) => slug)).toEqual(['kotlin', 'swift'])
    expect(view.kind === 'symbol' && view.missing).toEqual(['TypeScript', 'Python'])
  })

  it('lists every function with its languages, under the name that old links use', () => {
    const made = line('rpc')
    made.run()
    const view = made.view('index')
    expect(view.kind === 'index' && view.groups[0].rows.find(({ name }) => name === 'missing')).toMatchObject({ id: 'missing', languages: ['Kotlin', 'Swift'] })
  })

  it('leads to pages from a page, and to files from a card', () => {
    const made = line('kit')
    made.run()
    const view = made.view('session')
    expect(view.kind === 'symbol' && view.entries[0].object?.links).toEqual([{ name: 'close', href: '/ecosystem/packages/kit/api/close' }])
    expect(made.read('.lines/kit/v1.0/.reference/api/cards/session.md')).toContain('[close](/ecosystem/packages/kit/api/close.md)')
  })

  it('leads to its own version, when it is not the current one', () => {
    const made = line('kit', { folder: 'v1.0' })
    made.run()
    expect(made.read('.lines/kit/v1.0/.reference/api/cards/index.md')).toContain('(/ecosystem/packages/kit/v1.0/api/close.md)')
  })

  it('leads only to what exists', () => {
    for (const name of ['kit', 'rpc']) {
      const made = line(name)
      made.run()
      const base = `/ecosystem/packages/${name}/api`
      const files = readdirSync(path.join(made.snapshot, '.reference/api/cards'), { recursive: true, encoding: 'utf-8' }).filter((file) => file.endsWith('.md'))
      const served = new Set(files.map((file) => (file === 'index.md' ? `${base}.md` : `${base}/${file}`)))
      const pages = new Set(readdirSync(made.pages, { recursive: true, encoding: 'utf-8' }).filter((file) => file.startsWith('api/')).map((file) => `/ecosystem/packages/${name}/${file.replace(/\.mdx$/, '')}`))
      for (const file of files) for (const [, href] of made.read(`.lines/${name}/v1.0/.reference/api/cards/${file}`).matchAll(/(\/ecosystem[\w/.-]+\.md)/g)) expect(served, `${file} → ${href}`).toContain(href)
      for (const page of [...pages].filter((item) => !item.endsWith('meta.json'))) {
        const text = made.read(`.lines/${name}/v1.0/.reference/api/pages/${page.slice(base.length + 1)}.json`)
        for (const [, href] of text.matchAll(/"(\/ecosystem[\w/-]+)[#"]/g)) expect([...pages, base], `${page} → ${href}`).toContain(href)
      }
    }
  })

  it('has one closed entry in the sidebar, whose name leads to the index', () => {
    const made = line('kit')
    made.run()
    expect(JSON.parse(readFileSync(path.join(made.pages, 'api/meta.json'), 'utf-8'))).toMatchObject({ title: 'API', defaultOpen: false, pages: expect.arrayContaining(['models', 'constants', 'errors', 'session']) })
  })
})

describe('a line without a generated reference', () => {
  it('keeps the page that it has, when it is from before the contract', () => {
    const made = line('kit', { page: '---\ntitle: A\n---\n' })
    expect(made.run()).toBeUndefined()
    expect(existsSync(path.join(made.pages, 'api'))).toBe(false)
  })

  it('keeps a page of this type that a person wrote', () => {
    expect(line('kit', { page: '---\ntitle: API\npageType: api-reference\n---\n' }).run()).toBeUndefined()
  })

  it('is not published when its surface was not built, and says the cause', () => {
    expect(() => line('kit', { kind: 'commit' }).run(temporary())).toThrow(/kit v1.0: the API reference cannot be built.*npm run docs:surface -- --package kit/)
  })

  it('says in a preview how to build it', () => {
    const made = line('kit', { folder: 'preview' })
    expect(made.run(temporary())).toContain('no API reference')
    expect(readFileSync(path.join(made.pages, 'api/index.mdx'), 'utf-8')).toContain('npm run docs:surface -- --package kit')
  })
})

it('the cards are published beside the Markdown of the pages', async () => {
  const made = line('rpc')
  made.run()
  const out = temporary()
  const base = '/ecosystem/packages/rpc/api'
  const lines = path.join(made.websiteRoot, '.lines')
  expect(await writeCards(new Set(['/other']), lines, out)).toBe(0)
  expect(await writeCards(new Set([base, `${base}/open`]), lines, out)).toBeGreaterThan(10)
  expect(readFileSync(path.join(out, base, 'open/python.md'), 'utf-8')).toContain('from rpc import open')
  expect(existsSync(path.join(out, base, 'python.md'))).toBe(true)
  // The page has its own Markdown, with the facts of the page on top.
  expect(existsSync(path.join(out, base, 'open.md'))).toBe(false)
})
