import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { parseRunnerLabels, rows } from '../select-projects.mjs'

const REPO = fileURLToPath(new URL('../../../', import.meta.url))
const FIXTURE_VERSION = '99.0.0'
const MARKER = '@qvac/filter-fixture'

function manifestAt(dir) {
  return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
}

function writeManifest(dir, manifest) {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
}

function install(root, args) {
  const result = spawnSync('pnpm', ['install', '--ignore-scripts', '--offline', ...args], {
    cwd: root,
    encoding: 'utf8',
    shell: process.platform === 'win32',
    env: { ...process.env, CI: 'true' }
  })
  assert.ifError(result.error)
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
}

function assertLink(dir, name, target) {
  assert.equal(realpathSync(join(dir, 'node_modules', name)), realpathSync(target))
}

const tts = manifestAt(join(REPO, 'packages', 'tts-ggml'))
const project = JSON.parse(readFileSync(join(REPO, 'packages/tts-ggml/project.json'), 'utf8'))
const labels = parseRunnerLabels(readFileSync(join(REPO, '.github/workflows/reusable-runner-names.yml'), 'utf8'))

function installFor(root, target, config, released) {
  const row = rows(project, target, labels).find((row) => row.config === config)
  assert.ok(row)
  const installer = join(REPO, '.github/scripts/workspace-install.mjs')
  const result = spawnSync(process.execPath, [installer], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      CI: 'true',
      npm_config_offline: 'true',
      NPM: tts.name,
      WORKSPACE_INSTALL: JSON.stringify(row.workspaceInstall),
      RELEASED: String(released)
    }
  })
  assert.ifError(result.error)
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
}

function workspaceFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'qvac-workspace-filter-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const { packageManager } = manifestAt(REPO)
  writeManifest(root, { private: true, packageManager })
  copyFileSync(join(REPO, 'pnpm-workspace.yaml'), join(root, 'pnpm-workspace.yaml'))

  const packages = join(root, 'packages')
  const marker = join(packages, 'filter-fixture')
  writeManifest(marker, { name: MARKER, version: FIXTURE_VERSION })

  const asr = join(packages, 'asr-ggml')
  const tts = join(packages, 'tts-ggml')
  const asrManifest = manifestAt(join(REPO, 'packages', 'asr-ggml'))
  writeManifest(asr, {
    name: asrManifest.name,
    version: FIXTURE_VERSION,
    dependencies: { [MARKER]: 'workspace:*' }
  })
  writeManifest(tts, { name: project.name, version: FIXTURE_VERSION })

  install(root, ['--lockfile-only'])
  return { root, asr, tts, marker, asrName: asrManifest.name }
}

for (const scenario of [
  { target: 'build', config: 'darwin-arm64', released: false, includesAsr: true },
  { target: 'test:integration', config: 'darwin-arm64', released: false, includesAsr: true },
  { target: 'benchmark', config: 'linux-x64-2604', released: false, includesAsr: true },
  { target: 'build', config: 'ios-arm64', released: false, includesAsr: false },
  { target: 'build', config: 'darwin-arm64', released: true, includesAsr: false }
]) {
  const { target, config, released, includesAsr } = scenario
  test(`${released ? 'standalone publish' : target} ${config} selects the configured workspace packages`, (t) => {
    const { root, asr, tts, marker, asrName } = workspaceFixture(t)
    installFor(root, target, config, released)
    assert.throws(() => realpathSync(join(tts, 'node_modules', asrName)), { code: 'ENOENT' })
    if (includesAsr) assertLink(asr, MARKER, marker)
    else assert.throws(() => realpathSync(join(asr, 'node_modules', MARKER)), { code: 'ENOENT' })
  })
}

test('build and desktop jobs use the shared installer with the selected row inputs', () => {
  for (const workflow of ['_build.yml', '_desktop.yml']) {
    const source = readFileSync(join(REPO, '.github/workflows', workflow), 'utf8')
    assert.match(source, /WORKSPACE_INSTALL: .*\.workspaceInstall/)
    assert.match(source, /node \.\.\/\.github\/scripts\/workspace-install\.mjs/)
  }
})
