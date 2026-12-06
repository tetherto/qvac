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

test('a clean frozen TTS install includes ASR and decoder dependencies across version bumps', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'qvac-workspace-filter-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const { packageManager } = manifestAt(REPO)
  writeManifest(root, { private: true, packageManager })
  copyFileSync(join(REPO, 'pnpm-workspace.yaml'), join(root, 'pnpm-workspace.yaml'))

  const packages = join(root, 'packages')
  const marker = join(packages, 'filter-fixture')
  writeManifest(marker, { name: MARKER, version: FIXTURE_VERSION })

  const decoder = join(packages, 'decoder-audio')
  const asr = join(packages, 'asr-ggml')
  const tts = join(packages, 'tts-ggml')
  const asrManifest = manifestAt(join(REPO, 'packages', 'asr-ggml'))
  const ttsManifest = manifestAt(join(REPO, 'packages', 'tts-ggml'))
  const decoderName = '@qvac/decoder-audio'

  writeManifest(decoder, {
    name: decoderName,
    version: FIXTURE_VERSION,
    dependencies: { [MARKER]: 'workspace:*' }
  })
  writeManifest(asr, {
    name: asrManifest.name,
    version: FIXTURE_VERSION,
    dependencies: { [MARKER]: 'workspace:*' },
    devDependencies: { [decoderName]: asrManifest.devDependencies[decoderName] }
  })
  writeManifest(tts, {
    name: ttsManifest.name,
    version: ttsManifest.version,
    devDependencies: { [asrManifest.name]: ttsManifest.devDependencies[asrManifest.name] }
  })

  install(root, ['--lockfile-only'])
  install(root, ['--frozen-lockfile', '--filter', '.', '--filter', `${ttsManifest.name}...`])

  assertLink(tts, asrManifest.name, asr)
  assertLink(asr, decoderName, decoder)
  assertLink(asr, MARKER, marker)
  assertLink(decoder, MARKER, marker)
})
