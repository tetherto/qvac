/**
 * The surface of the real packages. Needs their dependencies and their build,
 * so it runs only when `SURFACE_ROOT` says where a prepared checkout is:
 *
 *   SURFACE_ROOT=../.. npx vitest run tests/surface-repository.test.ts
 */
import { readdirSync, readFileSync } from 'node:fs'
import * as path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { run } from '../scripts/build-surface'
import { find, indexOf, partIds, type Index } from '../scripts/surface/ids'
import { typesOf, walk, type Surface, type SurfaceSymbol, type TypeNode } from '../scripts/surface/ir'
import type { Report } from '../scripts/surface/report'
import { temporary } from './surface-helpers'

const root = process.env.SURFACE_ROOT
const MINUTE = 60_000

interface Result {
  surfaces: Record<string, Surface & { index: Index }>
  reports: Report[]
}

async function build(...argv: string[]): Promise<Result> {
  const out = temporary()
  const { code, stdout, stderr } = await run(['--no-prepare', '--json', '--root', root as string, '--out', out, ...argv])
  if (code !== 0) throw new Error(stderr)
  const reports = JSON.parse(stdout) as Report[]
  const surfaces = Object.fromEntries(
    reports.map(({ name, entry }) => {
      const surface = JSON.parse(readFileSync(path.join(out, name, `${entry}.json`), 'utf-8')) as Surface
      return [`${name}/${entry}`, { ...surface, index: indexOf(surface) }]
    }),
  )
  return { surfaces, reports }
}

/** What is not resolved in the parameters of a symbol, through its types. */
function openParams(symbol: SurfaceSymbol, index: Index): string[] {
  const found: string[] = []
  const seen = new Set<string>()
  const visit = (type: TypeNode) =>
    walk(type, (node) => {
      if (node.kind === 'opaque') found.push(`${node.text}: ${node.reason}`)
      const target = node.kind === 'ref' && !seen.has(node.id) && seen.add(node.id) ? index.get(node.id) : undefined
      if (target) typesOf(target).forEach(visit)
    })
  for (const { params } of symbol.signatures ?? []) params.forEach((param) => visit(param.type))
  return found
}

describe.runIf(root)('the SDK', () => {
  let sdk: Result
  beforeAll(async () => {
    sdk = await build('--package', 'sdk')
  }, 3 * MINUTE)
  const js = () => sdk.surfaces['sdk/js']

  it('has every type of every function resolved', () => {
    expect(sdk.reports.find(({ entry }) => entry === 'js')?.unresolved).toEqual([])
  })

  it('has the text of every option of the configuration file, and every built-in plugin', () => {
    const [config] = sdk.surfaces['sdk/config'].symbols.filter(({ exported }) => exported)
    const fields = config.type?.kind === 'object' ? config.type.fields : []
    expect(fields.length).toBeGreaterThanOrEqual(19)
    expect(fields.filter(({ description }) => !description)).toEqual([])
    expect(sdk.surfaces['sdk/plugins'].symbols.length).toBeGreaterThanOrEqual(19)
  })

  it('has one part for each type of model in loadModel, with its options', () => {
    const load = js().index.get('fn:loadModel') as SurfaceSymbol
    const parts = partIds(load, js().index)
    expect(parts.length).toBeGreaterThanOrEqual(19)
    for (const model of ['llm', 'ocr', 'whisper']) {
      expect(find(js().index, `fn:loadModel#modelType=${model}.modelConfig`)?.node).toMatchObject({ name: 'modelConfig' })
    }
    expect(openParams(load, js().index)).toEqual([])
  })

  it('has the same types of model in the contract, with the same options', () => {
    const contract = sdk.surfaces['sdk/contract']
    const parts = partIds(contract.index.get('contract/method:loadModel') as SurfaceSymbol, contract.index).filter((id) => /#modelType=[^*]/.test(id))
    expect(parts).toHaveLength(19)
    const names = (index: Index, id: string) => {
      const node = find(index, id)?.node
      const found = new Set<string>()
      const seen = new Set<string>()
      const visit = (type: TypeNode | undefined): void => {
        if (type?.kind === 'object') type.fields.forEach(({ name }) => found.add(name))
        else if (type?.kind === 'union') type.of.forEach(visit)
        else if (type?.kind === 'ref' && !seen.has(type.id)) {
          seen.add(type.id)
          visit(index.get(type.id)?.type)
        }
      }
      visit(node && 'type' in node ? (node.type as TypeNode) : undefined)
      return [...found].sort()
    }
    const differences = parts.flatMap((id) => {
      const model = id.split('=')[1]
      const [wire, code] = [names(contract.index, `${id}.modelConfig`), names(js().index, `fn:loadModel#modelType=${model}.modelConfig`)]
      const missing = code.filter((name) => !wire.includes(name))
      return code.length === 0 || missing.length > 0 ? [`${model}: ${missing.join(', ') || 'no options in the code'}`] : []
    })
    expect(differences).toEqual([])
  })

  it.each([
    ['python', 'python/fn:load_model', 'python/fn:ocr_stream'],
    ['kotlin', 'kotlin/class:QvacModels.load', 'kotlin/class:QvacVision.ocr'],
    ['swift', 'swift/class:QvacModels.load', 'swift/class:QvacVision.ocr'],
  ])('has loadModel and OCR of %s linked, with no parameter open', (entry, load, ocr) => {
    const { index } = sdk.surfaces[`sdk/${entry}`]
    for (const [id, same] of [[load, 'fn:loadModel'], [ocr, 'fn:ocr']]) {
      const symbol = index.get(id) as SurfaceSymbol
      expect(symbol.same).toBe(same)
      // The transport is how the client reaches the worker, and is the same for every function.
      const signatures = symbol.signatures?.map((signature) => ({ ...signature, params: signature.params.filter(({ name }) => name !== 'transport') }))
      expect(openParams({ ...symbol, signatures }, index)).toEqual([])
    }
    expect(partIds(index.get(load) as SurfaceSymbol, index).filter((part) => !part.endsWith('=*')).length).toBeGreaterThanOrEqual(19)
  })

  it('describes an option of loadModel only with what is true of every model', () => {
    const param = (entry: string, id: string, name: string) => sdk.surfaces[`sdk/${entry}`].index.get(id)?.signatures?.flatMap(({ params }) => params).find((item) => item.name === name)
    expect(param('kotlin', 'kotlin/class:QvacModels.load', 'modelType')).not.toHaveProperty('description')
    expect(param('swift', 'swift/class:QvacModels.load', 'modelType')).not.toHaveProperty('description')
    expect(param('python', 'python/fn:load_model', 'model_src')).toMatchObject({ type: { name: 'unknown' }, description: expect.stringContaining('ModelConstant') })
  })

  it.each(['kotlin', 'swift'])('reads every declaration of %s, and what it generates agrees with the contract', (entry) => {
    expect(sdk.surfaces[`sdk/${entry}`].notes.filter(({ kind }) => kind === 'syntax' || kind === 'generated')).toEqual([])
  })

  it('has every name of the typed loadModel in the README of Kotlin', () => {
    const { index } = sdk.surfaces['sdk/kotlin']
    const readme = readFileSync(path.join(root as string, 'packages/sdk-kotlin/README.md'), 'utf-8')
    const example = /val request = (LoadModelRequest[\s\S]*?)\nval /.exec(readme)?.[1] ?? ''
    const written = [...example.matchAll(/\b([A-Z]\w*(?:\.[A-Z]\w*)?)\(/g)].map(([, name]) => name)
    expect(written.length).toBeGreaterThanOrEqual(4)
    const names = new Set<string>()
    walk(index.get('kotlin/type:LoadModelRequest')?.type as TypeNode, ({ written: own }) => [...(own?.cases ?? []), own?.name ?? ''].forEach((name) => names.add(name)))
    expect(written.filter((name) => !names.has(name))).toEqual([])
  })

  it.each(['kotlin', 'swift'])('gives each value of an enum of %s its own case', (entry) => {
    const plain = (text: unknown) => String(text).toLowerCase().replace(/[^a-z0-9]/g, '')
    const wrong: string[] = []
    let count = 0
    for (const symbol of sdk.surfaces[`sdk/${entry}`].symbols) {
      for (const type of typesOf(symbol)) {
        walk(type, (node) => {
          const name = node.kind === 'literal' && typeof node.value === 'string' && /[a-z]/i.test(node.value) ? node.written?.cases?.at(-1)?.split('.').pop() : undefined
          if (!name || node.kind !== 'literal') return
          count += 1
          // The generators number a value that is alone beside other types.
          if (!/^variant\d+$/i.test(name) && !plain(name).includes(plain(node.value))) wrong.push(`${node.value}: ${name}`)
        })
      }
    }
    expect(count).toBeGreaterThan(100)
    expect([...new Set(wrong)]).toEqual([])
  })

  it('groups every constant of a model by its type of model', () => {
    const models = js().symbols.filter(({ kind, type }) => kind === 'const' && type?.kind === 'object' && type.fields.some(({ name }) => name === 'registryPath'))
    expect(models.length).toBeGreaterThan(400)
    const parts = new Set(partIds(js().index.get('fn:loadModel') as SurfaceSymbol, js().index).flatMap((id) => id.split('=')[1].split('|')))
    expect(models.filter(({ group }) => !group || !parts.has(group)).map(({ name, group }) => `${name}: ${group}`)).toEqual([])
  })
})

describe.runIf(root)('the command line and the HTTP API', () => {
  let cli: Result
  beforeAll(async () => {
    cli = await build('--package', 'sdk-tools')
  }, MINUTE)

  it('has every command, with its options', () => {
    const { index } = cli.surfaces['sdk-tools/commands']
    expect(index.get('command:serve openai')?.deprecated).toBeDefined()
    expect(find(index, 'command:serve#--port')?.node).toMatchObject({ default: '11435' })
    expect(index.get('command:bundle sdk')?.isDefault).toBe(true)
  })

  it('has every route that the server registers', () => {
    const routes = path.join(root as string, 'packages/sdk-tools/src/serve/extensions')
    const registered = readdirSync(routes, { recursive: true, encoding: 'utf-8' })
      .filter((file) => file.endsWith('.ts'))
      .flatMap((file) => [...readFileSync(path.join(routes, file), 'utf-8').matchAll(/\.(get|post|put|patch|delete)(?:<[^(]*>)?\(\s*'(\/[^']+)'/g)])
      .map(([, method, route]) => `${method.toUpperCase()} ${route.replace(/:(\w+)/g, '{$1}')}`)
    const documented = cli.surfaces['sdk-tools/http'].symbols.map(({ name }) => name)
    expect(registered.length).toBeGreaterThan(60)
    expect(registered.filter((route) => !documented.includes(route))).toEqual([])
  })
})

describe.runIf(root)('packages of other kinds, with the same code', () => {
  let others: Result
  beforeAll(async () => {
    const versions = path.resolve(import.meta.dirname, 'fixtures', 'versions')
    const [rag, fixtures] = await Promise.all([build('--package', 'rag'), build('--versions', versions)])
    others = { surfaces: { ...rag.surfaces, ...fixtures.surfaces }, reports: [...rag.reports, ...fixtures.reports] }
  }, 3 * MINUTE)

  it('reads RAG, where the functions are methods of the object that createRag returns', () => {
    expect(others.surfaces['rag/js'].index.get('object:Rag.search')).toMatchObject({ kind: 'method', call: 'rag.search' })
  })

  it('reads an addon, with its class and its namespace', () => {
    const { index } = others.surfaces['llm-llamacpp/main']
    expect(index.get('class:LlmLlamacpp')).toMatchObject({ call: 'new LlmLlamacpp' })
    expect(index.get('class:LlmLlamacpp.run')?.signatures).toHaveLength(2)
    expect(index.get('type:RunOptions')).toBeDefined()
    expect(others.surfaces['llm-llamacpp/logging'].index.get('logging/fn:setLogger')).toBeDefined()
  })

  it('reads an internal library', () => {
    expect(others.surfaces['inference/js'].symbols.length).toBeGreaterThan(500)
  })
})
