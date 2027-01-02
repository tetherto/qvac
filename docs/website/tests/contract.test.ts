import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readCollections, valueProblems } from '../scripts/contract/collections'
import { loadContract, loadEntities } from '../scripts/contract/load'
import { holds } from '../scripts/contract/schema'
import { versionsFileSchema } from '../src/lib/versions-file'

const CONTRACT = path.resolve(import.meta.dirname, '..', 'contract')

let tmp: string
beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), 'contract-'))
})
afterEach(() => rmSync(tmp, { recursive: true, force: true }))

/** Writes a file under the temporary folder, creating its folders. */
function write(name: string, content: string): void {
  const file = path.join(tmp, name)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, content)
}

/** A copy of the real entity files, to break one thing at a time. */
function copyEntities(): void {
  for (const name of ['collection', 'page', 'section']) {
    cpSync(path.join(CONTRACT, `${name}.yaml`), path.join(tmp, `${name}.yaml`))
  }
}

function edit(name: string, from: string, to: string): void {
  const content = readFileSync(path.join(tmp, name), 'utf-8')
  expect(content).toContain(from)
  writeFileSync(path.join(tmp, name), content.replace(from, to))
}

describe('conditions', () => {
  const values = { package: '@qvac/x', interfaces: ['cli', 'http-api'], inference: true, clients: ['js-ts'] }

  it.each([
    [{ inference: true }, true],
    [{ inference: false }, false],
    [{ interfaces: 'cli' }, true],
    [{ interfaces: 'api' }, false],
    [{ package: 'present' }, true],
    [{ repo: 'present' }, false],
    [{ interfaces: 'several' }, true],
    [{ clients: 'several' }, false],
    [{ repo: 'several' }, false],
  ])('%j is %s', (condition, expected) => {
    expect(holds(condition as Record<string, string | boolean>, values)).toBe(expected)
  })
})

describe('the entities of the contract', () => {
  it('loads the real files', () => {
    const { page, section } = loadEntities()
    expect(Object.keys(page.rules)).toEqual(['type', 'required', 'allowed', 'fields', 'folder-name', 'folder-entry'])
    expect(Object.keys(section.rules)).toEqual(['required', 'allowed', 'order', 'max-words'])
  })

  it('defines the same fields that the website accepts', () => {
    const { collection } = loadEntities()
    expect(Object.keys(collection.fields).sort()).toEqual(Object.keys(versionsFileSchema.shape).sort())
  })

  it.each([
    ['an unknown key', 'section.yaml', '    value: 250', '    vaule: 250', /contract\/section\.yaml[\s\S]*rules\.max-words.*vaule/],
    ['an unknown level', 'section.yaml', 'level: warning', 'level: loud', /contract\/section\.yaml[\s\S]*rules\.required\.level/],
    ['a condition on no field', 'collection.yaml', 'when: { interfaces: api }', 'when: { interface: api }', /contract\/collection\.yaml[\s\S]*fields\.clients\.when.*"interface"/],
    ['a condition on no field, inside an object', 'collection.yaml', 'when: { interface: api }', 'when: { interfaces: api }', /fields\.surface\.fields\.client\.when.*"interfaces"/],
    ['a condition on no value', 'collection.yaml', 'when: { interfaces: api }', 'when: { interfaces: apis }', /fields\.clients\.when.*"apis"/],
    ['a key written twice', 'page.yaml', '  title:\n', '  title: {}\n  title:\n', /contract\/page\.yaml[\s\S]*unique/],
  ])('rejects %s, naming the file and the key', (_, file, from, to, message) => {
    copyEntities()
    edit(file, from, to)
    expect(() => loadEntities(tmp)).toThrow(message)
  })
})

describe('the page types of the contract', () => {
  it('loads the real ones, with a condition only on fields of a collection', () => {
    const { pageTypes } = loadContract()
    expect(pageTypes.size).toBe(10)
  })

  it('has one required reference for each interface, with the same name, unless it is a part of a page', () => {
    const { collection, pageTypes } = loadContract()
    const parts = collection.rules['from-source'].value as string[]
    const interfaces = Object.keys(collection.fields.interfaces.values ?? {}).filter((name) => !parts.includes(name))
    expect(interfaces.length).toBeGreaterThan(0)
    for (const name of interfaces) {
      expect(pageTypes.get(`${name}-reference`)).toMatchObject({ required: true, when: { interfaces: name } })
    }
  })

  const load = (content: string) => {
    copyEntities()
    write('page-types/demo.yaml', content)
    return loadContract(tmp).pageTypes.get('demo')
  }

  it('reads a page type by the name of its file', () => {
    const demo = load(`
description: A demo.
required: true
when: { clients: several }
one-per: clients
sections:
  - heading: Installation
    accepts: [Install]
    required: true
    unless: { inference: true }
`)
    expect(demo?.sections[0].heading).toBe('Installation')
    expect(demo?.['other-sections']).toBe(true)
  })

  it.each([
    ['a section listed twice', 'sections: [{ heading: Setup, required: true }, { heading: Install, accepts: [setup], required: true }]', /"setup" is listed twice/],
    ['a condition on no field', 'sections: [{ heading: Models, required: true, when: { models: true } }]', /page-types\/demo\.yaml[\s\S]*Models\.when.*"models"/],
    ['limits without `generated`', 'limits: { card: { description: D, value: 1 } }', /page-types\/demo\.yaml[\s\S]*limits/],
    ['a generated page with sections', 'generated: true\nsections: [{ heading: A, required: true }]', /page-types\/demo\.yaml[\s\S]*generated/],
    ['an unknown key', 'section: []', /page-types\/demo\.yaml[\s\S]*section/],
    ['one page per something that is not a list', 'one-per: path', /one-per: "path"/],
  ])('rejects %s', (_, line, message) => {
    expect(() => load(`description: A demo.\nrequired: false\n${line}\n`)).toThrow(message)
  })
})

describe('what a collection declares', () => {
  const { collection } = loadEntities()
  const valid = {
    package: '@qvac/demo',
    kind: 'product',
    interfaces: ['api'],
    clients: ['js-ts'],
    path: '/demo',
    paths: ['packages/demo/docs/users'],
    lines: [],
  }
  const entry = { id: 'a', adapter: 'typescript', entry: 'packages/demo/src/index.ts' }

  it('accepts valid values, with one interface or with several', () => {
    expect(valueProblems(collection, valid)).toEqual([])
    const { clients: _, ...rest } = valid
    expect(valueProblems(collection, { ...rest, interfaces: ['cli', 'http-api'] })).toEqual([])
  })

  it('accepts a collection that documents no package', () => {
    expect(valueProblems(collection, { path: '/resources' })).toEqual([])
  })

  it.each([
    ['an unknown field', { type: 'library' }, 'type: is not a field of the contract'],
    ['an unknown value', { interfaces: ['api', 'gui'] }, 'interfaces: "gui" is not one of: api, cli, http-api, configuration'],
    ['a value declared twice', { interfaces: ['api', 'api'] }, 'interfaces: "api" is declared twice'],
    ['an empty list', { interfaces: ['api'], clients: [] }, 'clients: needs at least one of: js-ts, python, kotlin, swift'],
    ['a missing field', { interfaces: undefined, clients: undefined }, 'interfaces: is required'],
    ['no clients with the interface api', { clients: undefined }, 'clients: is required'],
    ['clients without the interface api', { interfaces: ['cli'] }, 'clients: does not apply, only when {"interfaces":"api"}'],
    ['the wrong type of value', { inference: 'yes' }, 'inference: must be true or false'],
    ['an entry without its adapter', { surface: [{ id: 'a', entry: 'a.ts' }] }, 'surface.0.adapter: is required'],
    ['an unknown adapter', { surface: [{ ...entry, adapter: 'cobol' }] }, expect.stringContaining('surface.0.adapter: "cobol" is not one of: typescript')],
    ['an unknown field of an entry', { surface: [entry, { ...entry, language: 'x' }] }, 'surface.1.language: is not a field of the contract'],
    ['an entry for an interface that the collection does not have', { surface: [{ ...entry, interface: 'cli' }] }, 'surface.0.interface: "cli" is not one of: api'],
    ['an entry of an API without its language', { surface: [{ ...entry, interface: 'api' }] }, 'surface.0.client: is required'],
    ['a link without an id', { surface: [{ ...entry, links: { a: 1 } }] }, 'surface.0.links: must be names, each one with a text'],
    ['a package that forwards with no words', { interfaces: ['cli'], clients: undefined, forwards: [{ package: '@qvac/other' }] }, 'forwards.0.command: is required'],
    ['commands that are forwarded, in a package with none', { forwards: [{ package: '@qvac/other', command: 'x' }] }, 'forwards: does not apply, only when {"interfaces":"cli"}'],
    ['an old address without its versions', { former: [{ path: '/old' }] }, 'former.0.versions: is required'],
    ['a surface that is not a list of objects', { surface: ['js'] }, 'surface: must be a list of objects'],
  ])('reports %s', (_, change, problem) => {
    expect(valueProblems(collection, { ...valid, ...change })).toEqual([problem])
  })
})

describe('the collections of the packages', () => {
  const contract = loadEntities()
  const demo = contract.collection['values-in'].replace('<name>', 'demo')

  it('reads the real ones, with their pages', () => {
    const collections = readCollections(contract)
    expect(collections.length).toBeGreaterThan(0)
    for (const { root, pages } of collections) {
      expect(pages).toContain(`${root}/index.mdx`)
    }
  })

  const declare = (change: Record<string, unknown> = {}) =>
    write(
      demo,
      JSON.stringify({
        package: '@qvac/demo',
        kind: 'platform',
        interfaces: ['cli'],
        path: '/ecosystem/packages/demo',
        paths: ['packages/demo/docs/users'],
        lines: [],
        ...change,
      }),
    )

  it('lists the pages of the documentation root, in order, and nothing else', () => {
    declare()
    write('packages/demo/docs/users/index.mdx', '')
    write('packages/demo/docs/users/guide/b.mdx', '')
    write('packages/demo/docs/users/meta.json', '{}')
    expect(readCollections(contract, tmp)).toMatchObject([
      {
        name: 'demo',
        root: 'packages/demo/docs/users',
        pages: ['packages/demo/docs/users/guide/b.mdx', 'packages/demo/docs/users/index.mdx'],
      },
    ])
  })

  it('names the file and the field of a wrong value', () => {
    declare({ interfaces: ['gui'] })
    expect(() => readCollections(contract, tmp)).toThrow(`${demo} is not valid:\n  - interfaces: "gui"`)
  })

  it('reads the values from the folder that the contract names', () => {
    const moved = { collection: { ...contract.collection, 'values-in': 'elsewhere/<name>.json' } }
    declare()
    expect(() => readCollections(moved, tmp)).toThrow(/collection\.yaml[\s\S]*values-in: the folder elsewhere does not exist/)
    write('elsewhere/other.json', JSON.stringify({ path: '/demo', package: '@qvac/other', kind: 'gui' }))
    expect(() => readCollections(moved, tmp)).toThrow(/elsewhere\/other\.json[\s\S]*kind: "gui"/)
  })

  it('names the folder that does not exist', () => {
    declare()
    expect(() => readCollections(contract, tmp)).toThrow(/packages\/demo\/docs\/users does not exist/)
  })

  it('needs a collection with commands for the package that another one forwards to', () => {
    const forwards = [{ package: '@qvac/other', command: 'demo other' }]
    declare({ forwards })
    write('packages/demo/docs/users/index.mdx', '')
    expect(() => readCollections(contract, tmp)).toThrow(`${demo} is not valid:\n  - forwards.0.package: no collection documents "@qvac/other"`)
    const other = { package: '@qvac/other', kind: 'product', path: '/other', paths: ['packages/demo/docs/users'], lines: [] }
    write(demo.replace('demo', 'other'), JSON.stringify({ ...other, interfaces: ['http-api'] }))
    expect(() => readCollections(contract, tmp)).toThrow(/forwards\.0\.package: the collection of "@qvac\/other" does not have/)
    write(demo.replace('demo', 'other'), JSON.stringify({ ...other, interfaces: ['cli'] }))
    expect(readCollections(contract, tmp).map(({ name }) => name)).toEqual(['demo', 'other'])
  })

  it('leaves out a package of another repository', () => {
    declare({ repo: 'tetherto/demo' })
    expect(readCollections(contract, tmp)).toEqual([])
  })
})
