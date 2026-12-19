import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { combine, parseRunnerLabels, select, selectionOutputs } from '../select-projects.mjs'

const root = fileURLToPath(new URL('../../..', import.meta.url))
const read = (file) => readFileSync(join(root, file), 'utf8')
const workflow = '.github/workflows/pr-build-test.yml'
const inputs = JSON.parse(
  execFileSync('yq', ['-o=json', '.jobs.select.with', join(root, workflow)])
)

function outputs(text) {
  return Object.fromEntries(
    text
      .trimEnd()
      .split('\n')
      .map((line) => {
        const at = line.indexOf('=')
        return [line.slice(0, at), line.slice(at + 1)]
      })
  )
}

// Reproduce the full selection offline, including the toolchain Nx adds to each build target.
function allAddons() {
  const nodes = {}
  const defaults = JSON.parse(read('nx.json')).targetDefaults.build.metadata
  for (const parent of ['packages', 'plugins']) {
    for (const dir of readdirSync(join(root, parent))) {
      const file = join(parent, dir, 'project.json')
      if (!existsSync(join(root, file))) continue
      const data = JSON.parse(read(file))
      if (!data.tags?.includes('ci:addons')) continue
      const build = data.targets.build
      if (build) build.metadata = { ...defaults, ...build.metadata }
      nodes[data.name] = { name: data.name, data }
    }
  }
  const labels = parseRunnerLabels(read('.github/workflows/reusable-runner-names.yml'))
  const result = select({
    graph: { nodes },
    affected: null,
    targets: inputs.targets.split(/[\s,]+/),
    labels
  })
  Object.assign(result.matrices, combine(result.matrices, inputs.combine))
  return { ...result, labels, base: 'a'.repeat(40), head: 'b'.repeat(40) }
}

test('full PR build fits the GitHub job output limit and retains every consumed matrix', () => {
  const selection = allAddons()
  assert.ok(selection.projects.length && selection.matrices.desktop.length)
  assert.match(
    read('.github/workflows/_select-projects.yml'),
    /MATRIX_KEYS: \$\{\{ inputs\.matrix-keys \}\}/
  )
  const output = selectionOutputs(selection, inputs['matrix-keys'])
  const bytes = Buffer.byteLength(output, 'utf16le')
  assert.ok(bytes < 1024 * 1024, `selector job outputs use ${bytes} UTF-16 bytes`)
  const matrices = JSON.parse(outputs(output).matrices)
  const references = /fromJSON\(needs\.select\.outputs\.matrices\)(?:\.(\w+)|\['([^']+)'\])/g
  const keys = new Set([...read(workflow).matchAll(references)].map((m) => m[1] || m[2]))
  assert.deepEqual(new Set(Object.keys(matrices)), keys)
  for (const key of keys) assert.deepEqual(matrices[key], selection.matrices[key], key)
})

test('matrix filtering preserves empty rows and project outputs and rejects unknown keys', () => {
  const selection = {
    matrices: { build: [], desktop: [{ project: 'example' }], 'ci:setup': [] },
    projects: [{ name: 'example', targets: ['ci:setup', 'test:integration'] }],
    labels: { linux: 'runner' },
    base: 'base',
    head: 'head'
  }
  const all = outputs(selectionOutputs(selection))
  assert.deepEqual(JSON.parse(all.matrices), selection.matrices)
  assert.deepEqual(outputs(selectionOutputs(selection, '')), all)
  const filtered = outputs(selectionOutputs(selection, 'build, desktop'))
  assert.deepEqual(filtered, {
    ...all,
    matrices: JSON.stringify({ build: [], desktop: selection.matrices.desktop })
  })
  assert.throws(() => selectionOutputs(selection, 'build,typo'), /Unknown output matrix: typo/)
  assert.throws(() => selectionOutputs(selection, 'toString'), /Unknown output matrix/)
})
