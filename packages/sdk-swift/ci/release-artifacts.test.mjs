import test from 'node:test'
import assert from 'node:assert/strict'
import {
  copyFileSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  symlinkSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const version = '1.2.3'
const source = 'a'.repeat(40)
const consumer = 'tetherto/qvac-sdk-swift'
const merged = 'b'.repeat(40)
const head = 'c'.repeat(40)
const trailer = `Source: tetherto/qvac@${source}`

test('pinning the consumer preserves the SDK BareKit engine without enabling the default engine', async () => {
  const { pinnedDependency, readManifest } = await import('../scripts/manifest.mjs')
  const { text } = await readManifest()
  const { pins } = JSON.parse(readFileSync(new URL('../Package.resolved', import.meta.url)))
  for (const pin of pins) {
    const dependency = pinnedDependency(pin, text)
    assert.ok(dependency.includes(`revision: "${pin.state.revision}"`))
    if (pin.identity === 'bare-kit-swift') {
      assert.ok(dependency.endsWith('traits: ["JavaScriptCore"])'))
    } else {
      assert.doesNotMatch(dependency, /traits:/)
    }
  }
})

test('both assembly modes accept versioned addons and reject mismatched archive names', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'swift-assembly-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const swift = join(root, 'packages/sdk-swift')
  for (const dir of ['scripts', 'ci', 'Sources', 'Tests', 'release', 'build/profiles', '../sdk']) {
    mkdirSync(join(swift, dir), { recursive: true })
  }
  for (const path of [
    'scripts/assemble-release.mjs',
    'scripts/manifest.mjs',
    'ci/native-archive.mjs'
  ]) {
    copyFileSync(new URL('../' + path, import.meta.url), join(swift, path))
  }
  for (const path of ['Package.swift', 'release/README.md', '../sdk/NOTICE', '../../LICENSE']) {
    writeFileSync(join(swift, path), '')
  }
  const name = 'bare-tcp.2.6.1'
  const file = name + '.xcframework.zip'
  writeFileSync(join(swift, 'build/profiles', file), 'corrupt archive')
  const assemble = (archive, ...args) => {
    const artifacts = { [name]: { file: archive, checksum: '0'.repeat(64) } }
    writeFileSync(
      join(swift, 'build/profiles/manifest.json'),
      JSON.stringify({ profiles: {}, artifacts })
    )
    return spawnSync(
      process.execPath,
      [
        'scripts/assemble-release.mjs',
        '--base-url',
        'https://example.org',
        '--out',
        'out',
        ...args
      ],
      { cwd: swift, encoding: 'utf8' }
    )
  }
  const result = assemble(file)
  assert.equal(result.status, 0, result.stderr)
  assert.ok(
    readFileSync(join(swift, 'out/Package.swift'), 'utf8').includes('https://example.org/' + file)
  )
  // Local staging must reach checksum verification before attempting extraction.
  assert.match(assemble(file, '--local-artifacts').stderr, /Invalid native artifact checksum/)
  for (const args of [[], ['--local-artifacts']]) {
    assert.match(assemble('other.xcframework.zip', ...args).stderr, /Invalid native artifact name/)
  }
})

test('consumer tag identifies the merged release PR and its original head trailer', async () => {
  const { verifyConsumerTag } = await import('./release-artifacts.mjs')
  const pull = {
    state: 'closed',
    merged_at: '2026-01-01T00:00:00Z',
    merge_commit_sha: merged,
    base: { ref: 'main', repo: { full_name: consumer } },
    head: { ref: 'release/' + version, sha: head, repo: { full_name: consumer } }
  }
  const tag = { type: 'tag', sha: 'd'.repeat(40) }
  const commit = { type: 'commit', sha: merged }
  const check = (pulls, message, object = tag) =>
    verifyConsumerTag(version, source, (path) => {
      assert.ok(path.startsWith('repos/' + consumer + '/'))
      const route = path.slice(('repos/' + consumer + '/').length)
      if (route === 'git/ref/tags/' + version) return { ref: 'refs/tags/' + version, object }
      if (route === 'git/tags/' + tag.sha) return { sha: tag.sha, object: commit }
      if (route === 'commits/' + merged + '/pulls?per_page=100') return pulls
      if (route === 'commits/' + head) return { sha: head, commit: { message } }
      assert.fail('unexpected route: ' + route)
    })
  const valid = 'Release 1.2.3\n\n' + trailer
  check([pull], valid)
  check([pull], valid, commit)
  assert.throws(() => check([], valid), /merged release PR/)
  assert.throws(() => check([pull, pull], valid), /merged release PR/)
  assert.throws(() => check([{ ...pull, merge_commit_sha: head }], valid), /merged release PR/)
  assert.throws(() => check([{ ...pull, merged_at: null }], valid), /merged release PR/)
  assert.throws(() => check([pull], valid + '\n\nBody only'), /Source trailer/)
  assert.throws(() => check([pull], valid + '\nSource: wrong'), /Source trailer/)
  assert.throws(() => check([pull], valid + '\n' + trailer), /Source trailer/)
})

test('a changed native asset and matching replacement checksum list cannot pass a retry', async () => {
  const { verifyPublishedAssets } = await import('./release-artifacts.mjs')
  const directory = mkdtempSync(join(tmpdir(), 'swift-retry-'))
  try {
    const { names, manifest } = artifacts(directory)
    const sums = names.at(-1)
    const signed = { ...manifest.files }
    const verified = []
    const verify = (file) => {
      const name = names.find((name) => file === join(directory, name))
      assert.ok(name)
      assert.equal(
        createHash('sha256').update(readFileSync(file)).digest('hex'),
        signed[name],
        'unattested content'
      )
      verified.push(name)
    }
    const retry = () =>
      verifyPublishedAssets(
        directory,
        version,
        source,
        names.map((name) => ({ name, digest: 'sha256:' + manifest.files[name] })),
        verify
      )
    retry()
    assert.deepEqual(new Set(verified), new Set(names.slice(-2)))
    const changed = 'f'.repeat(64)
    const list = readFileSync(join(directory, sums), 'utf8').replace(
      manifest.files[names[0]],
      changed
    )
    writeFileSync(join(directory, sums), list)
    manifest.files[names[0]] = changed
    manifest.files[sums] = createHash('sha256').update(list).digest('hex')
    assert.throws(retry, /unattested content/)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

function artifacts(dir) {
  const names = ['All', 'Assistant', 'LLM', 'Speech', 'Vision', 'Media', 'Robotics'].map(
    (name) => `QvacWorker${name}.xcframework.zip`
  )
  names.push(
    'bare-tcp.2.6.1.xcframework.zip',
    `qvac-sdk-swift-${version}.zip`,
    `qvac-sdk-swift-${version}-SHA256SUMS`
  )
  const manifest = {
    version,
    source,
    files: Object.fromEntries(
      names.map((name) => {
        writeFileSync(join(dir, name), name)
        return [name, createHash('sha256').update(name).digest('hex')]
      })
    )
  }
  const sums =
    names
      .slice(0, -1)
      .map((name) => manifest.files[name] + '  ' + name)
      .join('\n') + '\n'
  writeFileSync(join(dir, names.at(-1)), sums)
  manifest.files[names.at(-1)] = createHash('sha256').update(sums).digest('hex')
  return { names, manifest }
}
test('workflow artifact must belong to this run, source, version and upload digest', async () => {
  const { validateBuildArtifact } = await import('./release-artifacts.mjs')
  const expected = { id: '12', run: '34', source, version, digest: 'b'.repeat(64) }
  const artifact = {
    id: 12,
    expired: false,
    name: 'swift-package-1.2.3-34-1',
    digest: 'sha256:' + expected.digest,
    workflow_run: { id: 34, head_sha: source }
  }
  validateBuildArtifact(artifact, expected)
  for (const changed of [
    { ...artifact, expired: true },
    { ...artifact, id: 13 },
    { ...artifact, workflow_run: { id: 35, head_sha: source } },
    { ...artifact, workflow_run: { id: 34, head_sha: 'c'.repeat(40) } },
    { ...artifact, digest: 'sha256:' + 'c'.repeat(64) },
    { ...artifact, name: 'different-artifact' }
  ]) {
    assert.throws(() => validateBuildArtifact(changed, expected))
  }
})
test('publication verifies every file before allowing uploads and rejects changed or extra assets', async () => {
  const { validateArtifacts, planPublication } = await import('./release-artifacts.mjs')
  const dir = mkdtempSync(join(tmpdir(), 'swift-assets-'))
  try {
    const { names, manifest } = artifacts(dir)
    validateArtifacts(dir, manifest, version, source)
    for (const name of ['../escape', 'a/b', 'a\\b', '-flag', '.hidden', 'a..b', 'a b', 'a\nb']) {
      const invalid = structuredClone(manifest)
      invalid.files[name + '.xcframework.zip'] = manifest.files[names[0]]
      assert.throws(() => validateArtifacts(dir, invalid, version, source), /invalid asset name/)
    }
    const existing = [{ name: names[0], digest: 'sha256:' + manifest.files[names[0]] }]
    const missing = planPublication(manifest, existing)
    assert.deepEqual(new Set(missing), new Set(names.slice(1)))
    assert.equal(missing.at(-1), names.at(-1), 'checksum marker must be uploaded last')
    assert.deepEqual(
      planPublication(
        manifest,
        names.map((name) => ({ name, digest: 'sha256:' + manifest.files[name] }))
      ),
      []
    )
    assert.throws(
      () => planPublication(manifest, [{ name: names[0], digest: 'sha256:' + 'b'.repeat(64) }]),
      /different|digest/
    )
    assert.throws(
      () =>
        planPublication(manifest, [
          { name: 'Unexpected.xcframework.zip', digest: 'sha256:' + 'b'.repeat(64) }
        ]),
      /unexpected/
    )
    assert.throws(() => planPublication(manifest, [...existing, ...existing]), /duplicate/)
    writeFileSync(join(dir, names[1]), 'changed')
    assert.throws(() => validateArtifacts(dir, manifest, version, source), /checksum/)
    assert.throws(
      () => validateArtifacts(dir, { ...manifest, source: 'c'.repeat(40) }, version, source),
      /source/
    )
    assert.throws(
      () =>
        validateArtifacts(
          dir,
          { ...manifest, files: { '../outside.zip': 'a'.repeat(64) } },
          version,
          source
        ),
      /name|package/
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('real publisher CLI resumes identical partial uploads, is idempotent, and makes no upload on mismatches', () => {
  const root = mkdtempSync(join(tmpdir(), 'swift-publisher-cli-'))
  const assets = join(root, 'assets')
  mkdirSync(assets)
  const bin = join(root, 'bin')
  mkdirSync(bin)
  const statePath = join(root, 'state.json')
  const calls = join(root, 'calls.json')
  const { names, manifest } = artifacts(assets)
  writeFileSync(join(assets, 'manifest.json'), JSON.stringify(manifest))
  const initial = {
    draft: false,
    assets: [{ name: names[0], digest: 'sha256:' + manifest.files[names[0]] }]
  }
  writeFileSync(statePath, JSON.stringify(initial))
  writeFileSync(calls, '[]')
  writeFileSync(
    join(bin, 'gh'),
    `#!${process.execPath}
const fs = require('node:fs'); const path = require('node:path'); const crypto = require('node:crypto');
const args = process.argv.slice(2); const state = JSON.parse(fs.readFileSync(process.env.FIXTURE_STATE));
if (args[0] === 'api' && args[1] === 'repos/tetherto/qvac/commits/sdk-v1.2.3') console.log(JSON.stringify({sha:'${source}'}));
else if (args[0] === 'api' && args[1] === 'repos/tetherto/qvac/releases/tags/sdk-v1.2.3') console.log(JSON.stringify(state));
else if (args[0] === 'release' && args[1] === 'upload' && args[2] === 'sdk-v1.2.3' && args[4] === '--repo' && args[5] === 'tetherto/qvac' && args.length === 6) {
  const name = path.basename(args[3]); if (state.assets.some(a=>a.name===name)) throw new Error('must not overwrite');
  const calls = JSON.parse(fs.readFileSync(process.env.FIXTURE_CALLS)); calls.push(name); fs.writeFileSync(process.env.FIXTURE_CALLS,JSON.stringify(calls));
  state.assets.push({name,digest:'sha256:'+crypto.createHash('sha256').update(fs.readFileSync(args[3])).digest('hex')}); fs.writeFileSync(process.env.FIXTURE_STATE,JSON.stringify(state));
} else { console.error('Unexpected GitHub operation refused:', JSON.stringify(args)); process.exit(1); }
`,
    { mode: 0o755 }
  )
  const env = {
    PATH: bin + ':' + process.env.PATH,
    GITHUB_REPOSITORY: 'tetherto/qvac',
    GITHUB_SHA: source,
    VERSION: version,
    FIXTURE_STATE: statePath,
    FIXTURE_CALLS: calls
  }
  const run = () =>
    spawnSync(
      process.execPath,
      [fileURLToPath(new URL('./release-artifacts.mjs', import.meta.url)), 'publish', assets],
      { env, encoding: 'utf8' }
    )
  try {
    const first = run()
    assert.equal(first.status, 0, first.stderr)
    const uploaded = JSON.parse(readFileSync(calls))
    assert.deepEqual(new Set(uploaded), new Set(names.slice(1)))
    assert.equal(uploaded.at(-1), names.at(-1))
    assert.equal(run().status, 0)
    assert.deepEqual(JSON.parse(readFileSync(calls)), uploaded)
    const changed = structuredClone(initial)
    changed.assets[0].digest = 'sha256:' + 'b'.repeat(64)
    writeFileSync(statePath, JSON.stringify(changed))
    writeFileSync(calls, '[]')
    const rejected = run()
    assert.notEqual(rejected.status, 0)
    assert.match(rejected.stderr, /different digest/)
    assert.deepEqual(JSON.parse(readFileSync(calls)), [])
    const outside = join(root, 'sentinel')
    writeFileSync(outside, 'unchanged')
    rmSync(join(assets, names[0]))
    symlinkSync(outside, join(assets, names[0]))
    assert.notEqual(run().status, 0)
    assert.equal(readFileSync(outside, 'utf8'), 'unchanged')
    assert.deepEqual(JSON.parse(readFileSync(calls)), [])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
