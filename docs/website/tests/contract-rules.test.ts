import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { frontmatterSchema } from 'fumadocs-mdx/config'
import { run } from '../scripts/check-contract'
import type { Diagnostic } from '../scripts/contract/diagnostics'
import { loadContract } from '../scripts/contract/load'
import { docs } from '../source.config'

const WEBSITE = path.resolve(import.meta.dirname, '..')
const ROOT = 'packages/demo/docs/users'

let tmp: string
let contractDir: string
beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), 'contract-rules-'))
  contractDir = path.join(tmp, 'contract')
  cpSync(path.join(WEBSITE, 'contract'), contractDir, { recursive: true })
})
afterEach(() => rmSync(tmp, { recursive: true, force: true }))

function write(name: string, content: string): void {
  const file = path.join(tmp, name)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, content)
}

const valuesFile = () => loadContract(contractDir).collection['values-in'].replace('<name>', 'demo')

/** The values of a collection. Without others, every interface and every language has its code. */
function collection(change: { interfaces?: string[]; clients?: string[] } & Record<string, unknown> = {}, name = 'demo'): void {
  const { interfaces = ['cli'], clients } = change
  const entry = { adapter: 'typescript', entry: 'packages/demo/src/index.ts' }
  const surface = [
    ...interfaces.filter((name) => name !== 'api').map((name) => ({ id: name, interface: name, ...entry })),
    ...(clients ?? []).map((client) => ({ id: client, interface: 'api', client, ...entry })),
  ]
  write(
    valuesFile().replace('demo', name),
    JSON.stringify({ package: '@qvac/demo', kind: 'product', interfaces, path: '/demo', paths: [ROOT], lines: [], surface, ...change }),
  )
}

/** A page with valid frontmatter, and a body of headings. */
function page(name: string, pageType: string | null, body = '## Overview\n\nText.\n', extra = ''): void {
  write(`${ROOT}/${name}.mdx`, `---\ntitle: T\ndescription: D\n${pageType ? `pageType: ${pageType}\n` : ''}${extra}---\n\n${body}`)
}

const headings = (...names: string[]) => names.map((name) => `## ${name}\n\nText.\n`).join('\n')

function check(...argv: string[]): Diagnostic[] {
  const output = run(['--json', ...argv], contractDir, tmp)
  expect(output.stderr).toBe('')
  return JSON.parse(output.stdout) as Diagnostic[]
}

/** A CLI with an entry page and its reference: it meets every rule. */
function validCli(): void {
  collection()
  page('index', 'index', headings('Overview', 'Requirements', 'Installation', 'Quickstart', 'Limitations'))
  page('commands', 'cli-reference', headings('run'))
}

/** An API with two clients and models: it meets every rule. */
function validSdk(): void {
  collection({ interfaces: ['api'], inference: true, clients: ['js-ts', 'python'] })
  page('index', 'index', headings('Overview', 'Clients', 'Models', 'Benchmarks'))
  page('api', 'api-reference', headings('run()'))
  for (const client of ['js-ts', 'python']) {
    page(client, 'client', headings('Overview', 'Requirements', 'Install', 'Quickstart'), `client: ${client}\n`)
  }
}

describe('a collection that meets the rules', () => {
  it.each([
    ['a CLI', validCli],
    ['an API with several clients', validSdk],
  ])('reports nothing about %s', (_, prepare) => {
    prepare()
    expect(check()).toEqual([])
  })
})

describe('the rules of a collection', () => {
  it('reports each interface and each language without code', () => {
    validSdk()
    const entry = { id: 'js', adapter: 'typescript', entry: 'packages/demo/src/index.ts' }
    const values = { interfaces: ['api'], inference: true, clients: ['js-ts', 'python'] }
    collection({ ...values, surface: [{ ...entry, interface: 'api', client: 'js-ts' }] })
    expect(check()).toMatchObject([{ rule: 'collection-surface', file: valuesFile(), message: expect.stringContaining('client: python') }])
    collection({ ...values, surface: [entry] })
    expect(check().map(({ message }) => message.match(/has (\S+ \S+),/)?.[1])).toEqual(['client: js-ts', 'client: python', 'interface: api'])
  })
})

describe('the parts of a page that come from the code', () => {
  const options = { id: 'config', adapter: 'typescript', interface: 'configuration', entry: 'packages/demo/src/config.ts#Config' }
  const list = { id: 'items', adapter: 'records', entry: 'packages/demo/src/items.ts#items' }
  const withTags = (surface: unknown[], body: string) => {
    validCli()
    collection({ interfaces: ['cli', 'configuration'], surface: [{ id: 'cli', adapter: 'commander', interface: 'cli', entry: 'packages/demo/src/index.ts' }, ...surface] })
    page('settings', 'reference', body)
  }

  it('a configuration needs its code, and no other page', () => {
    withTags([options, list], '## Overview\n\n<FromSource entry="config" />\n\n<FromSource entry="items" />\n')
    expect(check()).toEqual([])
    withTags([], '## Overview\n\nText.\n')
    expect(check()).toMatchObject([{ rule: 'collection-surface', message: expect.stringContaining('interface: configuration') }])
  })

  it('reports a tag with a wrong name, with no name, and inside a sentence', () => {
    withTags([options], '## Overview\n\n<FromSource entry="config" />\n\n<FromSource entry="other" />\n\n<FromSource />\n\nText <FromSource entry="config" />.\n')
    const file = `${ROOT}/settings.mdx`
    expect(check()).toMatchObject([
      { rule: 'collection-from-source', level: 'warning', file, line: 11, message: expect.stringContaining('"other"') },
      { rule: 'collection-from-source', file, line: 13, message: expect.stringContaining('has no entry') },
      { rule: 'collection-from-source', file, line: 15, message: expect.stringContaining('inside a sentence') },
    ])
  })

  it('reports an entry that no page shows, and not a tag in an example', () => {
    withTags([options, list], '## Overview\n\n```mdx\n<FromSource entry="config" />\n```\n')
    expect(check()).toMatchObject([
      { rule: 'collection-from-source', file: valuesFile(), message: expect.stringContaining('"config"') },
      { rule: 'collection-from-source', file: valuesFile(), message: expect.stringContaining('"items"') },
    ])
  })
})

describe('the rules of a page', () => {
  beforeEach(validCli)

  it('page-type: a page without a type, and one with an unknown type', () => {
    page('a', null)
    page('b', 'guide')
    expect(check()).toMatchObject([
      { rule: 'page-type', file: `${ROOT}/a.mdx`, line: 1, section: null },
      { rule: 'page-type', file: `${ROOT}/b.mdx`, line: 4, message: expect.stringContaining('"guide" is not one of') },
    ])
  })

  it('page-required: the entry page and the reference of each interface', () => {
    collection({ interfaces: ['cli', 'http-api'], surface: [] })
    rmSync(path.join(tmp, ROOT, 'index.mdx'))
    rmSync(path.join(tmp, ROOT, 'commands.mdx'))
    page('other', 'use-case')
    const found = check().filter(({ rule }) => rule !== 'collection-surface')
    expect(found.map(({ rule }) => rule)).toEqual(['page-required', 'page-required', 'page-required'])
    expect(found[0].file).toBe(valuesFile())
    expect(found.map(({ message }) => /pageType: ([\w-]+)/.exec(message)?.[1])).toEqual([
      'cli-reference',
      'http-api-reference',
      'index',
    ])
  })

  it('page-required: the page of each client, when there are several', () => {
    validSdk()
    rmSync(path.join(tmp, ROOT, 'commands.mdx'))
    rmSync(path.join(tmp, ROOT, 'python.mdx'))
    expect(check()).toMatchObject([{ rule: 'page-required', message: expect.stringContaining('client: python') }])
  })

  it('page-required: a generated reference needs its code, and not a file', () => {
    rmSync(path.join(tmp, ROOT, 'commands.mdx'))
    collection({ interfaces: ['api'], clients: ['python'] })
    expect(check()).toEqual([])
    collection({ interfaces: ['api'], clients: ['python'], surface: [] })
    const missing = check().filter(({ rule }) => rule === 'page-required')
    expect(missing).toMatchObject([{ file: valuesFile(), message: expect.stringContaining('pageType: api-reference') }])
  })

  it('page-required: a package that forwards its commands has no reference of them', () => {
    rmSync(path.join(tmp, ROOT, 'commands.mdx'))
    collection({ package: '@qvac/tools' }, 'tools')
    const forwards = [{ package: '@qvac/tools', command: 'demo tools' }]
    collection({ surface: undefined, forwards })
    expect(check('--collection', 'demo')).toEqual([])
    page('commands', 'cli-reference', headings('run'))
    expect(check('--collection', 'demo')).toMatchObject([{ rule: 'page-allowed', message: expect.stringContaining('not for a collection with forwards: present') }])
  })

  it('page-allowed: the reference of an interface that the package does not have', () => {
    page('api', 'api-reference')
    expect(check()).toMatchObject([
      { rule: 'page-allowed', file: `${ROOT}/api.mdx`, message: expect.stringContaining('interfaces: api') },
    ])
  })

  it('page-fields: a missing, an unknown and a not applicable field', () => {
    write(`${ROOT}/a.mdx`, '---\ntitle: T\npageType: use-case\ntitel: X\nclient: python\n---\n\n## Overview\n')
    const found = check()
    expect(found.every(({ rule, file }) => rule === 'page-fields' && file === `${ROOT}/a.mdx`)).toBe(true)
    expect(found.map(({ line, message }) => [line, message])).toEqual([
      [1, 'The field "description" is required.'],
      [4, 'The field "titel" is not a field of the contract.'],
      [5, 'The field "client" does not apply, only when {"pageType":"client"}.'],
    ])
  })

  it('page-fields: a client that the collection does not declare', () => {
    validSdk()
    rmSync(path.join(tmp, ROOT, 'commands.mdx'))
    page('swift', 'client', headings('Overview', 'Requirements', 'Install', 'Quickstart'), 'client: swift\n')
    expect(check()).toMatchObject([{ rule: 'page-fields', message: expect.stringContaining('"swift" is not one of: js-ts, python') }])
  })

  it('page-folder-name: a folder named by a type of page, once', () => {
    page('reference/a', 'use-case')
    page('reference/b', 'use-case')
    page('audio/concepts/c', 'use-case')
    expect(check()).toMatchObject([
      { rule: 'page-folder-name', message: expect.stringContaining('"audio/concepts/"') },
      { rule: 'page-folder-name', message: expect.stringContaining('"reference/"') },
    ])
  })

  it('page-folder-entry: a topic index with other pages, alone, and out of place', () => {
    page('good/index', 'topic-index')
    page('good/deep/more', 'use-case')
    page('alone/index', 'topic-index')
    page('misplaced', 'topic-index')
    expect(check()).toMatchObject([
      { rule: 'page-folder-entry', file: `${ROOT}/alone/index.mdx` },
      { rule: 'page-folder-entry', file: `${ROOT}/misplaced.mdx` },
    ])
  })
})

describe('the rules of a section', () => {
  beforeEach(validCli)

  it('section-required: a missing section, by its exact heading', () => {
    page('index', 'index', headings('Overview of the tool'))
    expect(check()).toMatchObject([
      { rule: 'section-required', line: 1, message: 'Missing section "Overview". A page of type "index" requires it.' },
    ])
  })

  it('section-required: accepts a second heading, and ignores case', () => {
    page('index', 'index', headings('overview', 'INSTALL'))
    expect(check()).toEqual([])
  })

  it('section-required: a heading of a lower level is not the section', () => {
    page('index', 'index', '## Intro\n\n### Overview\n\nText.\n')
    expect(check()).toMatchObject([{ rule: 'section-required' }])
  })

  it('section-required: each entry of a troubleshooting page', () => {
    page(
      'problems',
      'troubleshooting',
      '## First\n\n### Situation\n\n### Cause\n\n### Solution\n\n## Second\n\n### Situation\n\n### Cause\n',
    )
    expect(check()).toMatchObject([
      {
        rule: 'section-required',
        section: 'problems#second',
        message: 'Missing section "Solution" in the entry "Second". Each entry of a page of type "troubleshooting" requires it.',
      },
    ])
  })

  it('section-allowed: a section of a package with models, in one without', () => {
    page('index', 'index', headings('Overview', 'Models', 'Benchmarks'))
    expect(check()).toMatchObject([
      { rule: 'section-allowed', section: 'index#models', message: expect.stringContaining('inference: true') },
      { rule: 'section-allowed', section: 'index#benchmarks', message: expect.stringContaining('interfaces: api') },
    ])
  })

  it('section-allowed: a Quickstart in the entry page of a package with several clients', () => {
    validSdk()
    rmSync(path.join(tmp, ROOT, 'commands.mdx'))
    page('index', 'index', headings('Overview', 'Quickstart', 'Models'))
    expect(check()).toMatchObject([{ rule: 'section-allowed', section: 'index#quickstart' }])
  })

  it('section-order: listed sections out of order, with free ones between', () => {
    page('index', 'index', headings('Overview', 'Free', 'Quickstart', 'Other', 'Requirements', 'Limitations'))
    expect(check()).toMatchObject([
      {
        rule: 'section-order',
        section: 'index#requirements',
        message: 'The section "Requirements" comes after "Quickstart". A page of type "index" has it before.',
      },
    ])
  })

  it('section-max-words: 250 words pass, and 251 do not', () => {
    const text = (words: number) => `## Overview\n\n${'word '.repeat(words)}\n\n\`\`\`ts\n${'code '.repeat(300)}\n\`\`\`\n`
    page('index', 'index', text(250))
    expect(check()).toEqual([])
    page('index', 'index', text(251))
    expect(check()).toMatchObject([
      { rule: 'section-max-words', section: 'index#overview', message: expect.stringMatching(/251 words. The limit is 250/) },
    ])
  })
})

describe('the contract changes, and no script does', () => {
  const edit = (file: string, from: string, to: string) => {
    const full = path.join(contractDir, file)
    const content = readFileSync(full, 'utf-8')
    expect(content).toContain(from)
    writeFileSync(full, content.replace(from, to))
  }

  it('enforces a page type and a required section that exist only in YAML', () => {
    validCli()
    write('contract/page-types/recipe.yaml', 'description: A recipe.\nrequired: true\nsections:\n  - heading: Ingredients\n    required: true\n')
    expect(check()).toMatchObject([{ rule: 'page-required', message: expect.stringContaining('pageType: recipe') }])
    page('cake', 'recipe', headings('Steps'))
    expect(check()).toMatchObject([{ rule: 'section-required', message: expect.stringContaining('"Ingredients"') }])
    page('cake', 'recipe', headings('Ingredients'))
    expect(check()).toEqual([])
  })

  it('activates what waits in a comment', () => {
    validCli()
    page('index', 'index', headings('Overview', 'Extra'))
    edit('page-types/index.yaml', 'other-sections: true', 'other-sections: false')
    expect(check()).toMatchObject([{ rule: 'section-allowed', section: 'index#extra' }])
  })

  it('checks a collection of kind platform, and the rules of both interfaces', () => {
    validCli()
    collection({ kind: 'platform', interfaces: ['cli', 'http-api'], path: '/ecosystem/packages/demo' })
    expect(check()).toMatchObject([{ rule: 'page-required', message: expect.stringContaining('http-api-reference') }])
  })

  it('blocks when the level of a broken rule is error', () => {
    validCli()
    page('index', 'index', headings('Intro'))
    expect(run([], contractDir, tmp).code).toBe(0)
    edit('section.yaml', 'level: warning', 'level: error')
    expect(run([], contractDir, tmp).code).toBe(1)
  })

  it.each([
    ['a rule that no script checks', 'section.yaml', '  order:\n', '  sorting:\n', /contract\/section\.yaml[\s\S]*rules\.sorting: no script/],
    ['a rule without its value', 'section.yaml', '    value: 250\n', '', /rules\.max-words\.value: must be a number/],
  ])('stops with 2 on %s', (_, file, from, to, message) => {
    validCli()
    edit(file, from, to)
    const output = run([], contractDir, tmp)
    expect(output.code).toBe(2)
    expect(output.stderr).toMatch(message)
  })
})

describe('the command', () => {
  beforeEach(validCli)

  it('stops with 2, and names the file, when the values or a page cannot be read', () => {
    collection({ interfaces: ['gui'] })
    expect(run([], contractDir, tmp)).toMatchObject({ code: 2, stderr: expect.stringContaining(`${valuesFile()} is not valid`) })
    collection()
    page('broken', 'use-case', 'An open {brace\n')
    expect(run([], contractDir, tmp)).toMatchObject({ code: 2, stderr: expect.stringContaining(`${ROOT}/broken.mdx`) })
  })

  it.each([
    [['--collection', 'nope'], /no collection "nope"\. There are: demo/],
    [['--json', '--github'], /cannot be used together/],
    [['--colection', 'demo'], /colection/],
  ])('stops with 2 on the arguments %j', (argv, message) => {
    const output = run(argv, contractDir, tmp)
    expect(output.code).toBe(2)
    expect(output.stderr).toMatch(message)
  })

  it('checks one collection, and writes the summary only for GitHub', () => {
    page('index', 'index', headings('Intro'))
    expect(check('--collection', 'demo')).toHaveLength(1)
    expect(run([], contractDir, tmp).summary).toBe('')
    const github = run(['--github'], contractDir, tmp)
    expect(github.stdout).toMatch(/^::warning file=packages\/demo\/docs\/users\/index\.mdx,line=1,title=section-required::/)
    expect(github.summary).toContain('## Docs contract')
  })
})

describe('the contract and the website', () => {
  it('have the same fields in a page', () => {
    // `full` and `_openapi` come with Fumadocs, and no page of ours uses them.
    const own = Object.keys((docs.docs.schema as unknown as typeof frontmatterSchema).shape)
    const fields = own.filter((name) => name !== 'full' && name !== '_openapi')
    expect(Object.keys(loadContract().page.fields).sort()).toEqual(fields.sort())
  })

  it('no script names a package, a page type or a section', () => {
    const { pageTypes, collection: { 'values-in': valuesPattern } } = loadContract()
    const names = new Set([
      ...pageTypes.keys(),
      ...[...pageTypes.values()].flatMap(({ sections }) => sections.flatMap(({ heading, accepts }) => [heading, ...(accepts ?? [])])),
      ...readdirSync(path.dirname(path.join(WEBSITE, '..', '..', valuesPattern))).map((file) => path.basename(file, '.json')),
    ])
    const dir = path.join(WEBSITE, 'scripts', 'contract')
    for (const file of [...readdirSync(dir).map((name) => path.join(dir, name)), path.join(WEBSITE, 'scripts/check-contract.ts')]) {
      const strings = [...readFileSync(file, 'utf-8').matchAll(/'([^'\n]*)'|"([^"\n]*)"/g)].map((match) => match[1] ?? match[2])
      expect(strings.filter((text) => names.has(text) || text.startsWith('@qvac/')), file).toEqual([])
    }
  })
})
