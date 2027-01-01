// Privileged publication handles archives as opaque bytes. It never extracts or
// executes a build artifact, installs dependencies, or overwrites public assets.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  readFileSync,
  writeFileSync,
  appendFileSync,
  readdirSync,
  lstatSync,
  mkdtempSync,
  rmSync
} from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { isNativeArchive } from './native-archive.mjs'

const workers = ['All', 'Assistant', 'LLM', 'Speech', 'Vision', 'Media', 'Robotics'].map(
  (name) => `QvacWorker${name}.xcframework.zip`
)
const digest = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')
const packageName = (version) => `qvac-sdk-swift-${version}.zip`
const sumsName = (version) => `qvac-sdk-swift-${version}-SHA256SUMS`
const relevant = (name) => name.endsWith('.xcframework.zip') || name.startsWith('qvac-sdk-swift-')
function identity(version, source) {
  assert.match(version || '', /^\d+\.\d+\.\d+$/, 'invalid release version')
  assert.match(source || '', /^[0-9a-f]{40}$/, 'invalid release source commit')
}
export function validateBuildArtifact(artifact, expected) {
  assert.match(expected.id || '', /^[1-9][0-9]*$/, 'invalid artifact id')
  assert.match(expected.run || '', /^[1-9][0-9]*$/, 'invalid workflow run id')
  assert.match(expected.digest || '', /^[0-9a-f]{64}$/, 'invalid artifact digest')
  assert.ok(
    Number.isSafeInteger(artifact.id) && Number.isSafeInteger(artifact.workflow_run?.id),
    'invalid artifact identity types'
  )
  assert.equal(String(artifact.id), expected.id, 'artifact id mismatch')
  assert.equal(artifact.expired, false, 'artifact has expired')
  assert.equal(
    String(artifact.workflow_run?.id),
    expected.run,
    'artifact is from a different workflow run'
  )
  assert.equal(
    artifact.workflow_run?.head_sha,
    expected.source,
    'artifact is from a different source'
  )
  assert.equal(artifact.digest, 'sha256:' + expected.digest, 'artifact upload digest mismatch')
  const prefix = `swift-package-${expected.version}-${expected.run}-`
  assert.ok(
    artifact.name.startsWith(prefix) && /^[1-9][0-9]*$/.test(artifact.name.slice(prefix.length)),
    'unexpected workflow artifact name'
  )
}
function namesOf(manifest) {
  const names = Object.keys(manifest.files || {})
  assert.ok(
    names.length >= workers.length + 2 && names.length <= 200,
    'incomplete package asset names'
  )
  for (const name of [...workers, packageName(manifest.version), sumsName(manifest.version)]) {
    assert.ok(names.includes(name), 'missing package asset name: ' + name)
  }
  for (const name of names) {
    assert.ok(
      name === packageName(manifest.version) ||
        name === sumsName(manifest.version) ||
        isNativeArchive(name),
      'invalid asset name'
    )
    assert.match(manifest.files[name], /^[0-9a-f]{64}$/, 'invalid asset digest')
  }
  return names
}
function checksumEntries(text) {
  const result = {}
  for (const line of text.trimEnd().split('\n')) {
    const match = /^([0-9a-f]{64}) [ *]([^/\\\r\n]+)$/.exec(line)
    assert.ok(match && !Object.hasOwn(result, match[2]), 'invalid or duplicate checksum entry')
    result[match[2]] = match[1]
  }
  return result
}
export function validateArtifacts(directory, manifest, version, source) {
  identity(version, source)
  assert.equal(manifest.version, version, 'artifact version mismatch')
  assert.equal(manifest.source, source, 'artifact source mismatch')
  const names = namesOf(manifest)
  assert.deepEqual(
    readdirSync(directory)
      .filter((name) => name !== 'manifest.json')
      .sort(),
    [...names].sort(),
    'unexpected artifact file'
  )
  for (const name of names) {
    assert.ok(lstatSync(join(directory, name)).isFile(), 'asset must be a regular file')
    assert.equal(
      digest(join(directory, name)),
      manifest.files[name],
      'asset checksum mismatch: ' + name
    )
  }
  const sums = checksumEntries(readFileSync(join(directory, sumsName(version)), 'utf8'))
  assert.deepEqual(
    sums,
    Object.fromEntries(
      names.filter((name) => name !== sumsName(version)).map((name) => [name, manifest.files[name]])
    ),
    'checksum list differs from tested assets'
  )
}
export function planPublication(manifest, existing) {
  const names = namesOf(manifest)
  const seen = new Set()
  for (const asset of existing.filter((asset) => relevant(asset.name))) {
    assert.ok(!seen.has(asset.name), 'duplicate public asset')
    assert.ok(names.includes(asset.name), 'unexpected public Swift asset: ' + asset.name)
    assert.equal(
      asset.digest,
      'sha256:' + manifest.files[asset.name],
      'public asset has different digest: ' + asset.name
    )
    seen.add(asset.name)
  }
  // The checksum list is the last marker; all native files and the package are
  // uploaded before it. Re-running this publisher reuses only identical bytes.
  return names
    .filter((name) => !seen.has(name))
    .sort((a, b) => {
      const rank = (name) =>
        name === sumsName(manifest.version) ? 2 : name === packageName(manifest.version) ? 1 : 0
      return rank(a) - rank(b) || a.localeCompare(b)
    })
}
function gh(args, optional = false) {
  const result = spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  if (result.status !== 0) {
    let missing = false
    try {
      missing = JSON.parse(result.stdout).status === '404'
    } catch {
      /* not a GitHub 404 */
    }
    if (optional && missing) return null
    throw new Error(
      'GitHub operation failed: ' + (result.stderr || result.error?.message || 'unknown error')
    )
  }
  return result.stdout
}
const api = (path, optional = false) => {
  const text = gh(['api', path], optional)
  return text === null ? null : JSON.parse(text)
}
function sourceRelease(version, source, repository) {
  assert.equal(repository, 'tetherto/qvac', 'unexpected source repository')
  const commit = api(`repos/${repository}/commits/sdk-v${version}`)
  assert.equal(commit.sha, source, 'dispatch must run from the SDK release tag commit')
  const release = api(`repos/${repository}/releases/tags/sdk-v${version}`)
  assert.equal(release.draft, false, 'source SDK release must be published')
  return release
}

// The consumer publishes the merged commit. Its generated Source trailer lives
// on the reviewed PR head and need not survive a squash or merge commit.
export function verifyConsumerTag(version, source, request = api) {
  const consumer = 'tetherto/qvac-sdk-swift'
  const repo = 'repos/' + consumer
  const tag = request(repo + '/git/ref/tags/' + version, true)
  if (tag === null) return false
  assert.equal(tag.ref, 'refs/tags/' + version, 'unexpected consumer tag')
  let target = tag.object
  if (target.type === 'tag') {
    assert.match(target.sha, /^[0-9a-f]{40}$/)
    const annotated = request(repo + '/git/tags/' + target.sha)
    assert.equal(annotated.sha, target.sha)
    target = annotated.object
  }
  assert.equal(target.type, 'commit', 'consumer tag must point to a commit')
  assert.match(target.sha, /^[0-9a-f]{40}$/)
  const pulls = request(repo + '/commits/' + target.sha + '/pulls?per_page=100')
  assert.ok(Array.isArray(pulls) && pulls.length < 100, 'ambiguous consumer PR history')
  const matches = pulls.filter(
    (pr) =>
      pr.state === 'closed' &&
      pr.merged_at &&
      pr.merge_commit_sha === target.sha &&
      pr.base.repo?.full_name === consumer &&
      pr.base.ref === 'main' &&
      pr.head.repo?.full_name === consumer &&
      pr.head.ref === 'release/' + version
  )
  assert.equal(matches.length, 1, 'expected one merged release PR for the consumer tag')
  const head = matches[0].head.sha
  assert.match(head, /^[0-9a-f]{40}$/)
  const commit = request(repo + '/commits/' + head)
  assert.equal(commit.sha, head)
  assert.equal(typeof commit.commit.message, 'string', 'missing release commit message')
  const parsed = spawnSync('git', ['interpret-trailers', '--parse'], {
    input: commit.commit.message,
    encoding: 'utf8'
  })
  assert.equal(parsed.status, 0, 'could not parse release commit trailers')
  const sources = parsed.stdout.split('\n').filter((line) => /^source\s*:/i.test(line))
  assert.deepEqual(sources, ['Source: tetherto/qvac@' + source], 'invalid release Source trailer')
  return true
}

export function verifyPublishedAssets(directory, version, source, assets, verifyAttestation) {
  const sums = join(directory, sumsName(version))
  const archive = join(directory, packageName(version))
  // Authenticate the list before trusting any native filename or digest in it.
  verifyAttestation(sums)
  verifyAttestation(archive)
  const files = checksumEntries(readFileSync(sums, 'utf8'))
  files[sumsName(version)] = digest(sums)
  assert.deepEqual(
    planPublication({ version, source, files }, assets),
    [],
    'published Swift assets are incomplete'
  )
  assert.equal(digest(archive), files[packageName(version)], 'published package checksum mismatch')
}

function check(version, source, repository) {
  const release = sourceRelease(version, source, repository)
  const assets = release.assets.filter((asset) => relevant(asset.name))
  const consumerTag = verifyConsumerTag(version, source)
  let complete = false
  if (
    assets.some((asset) => asset.name === packageName(version)) &&
    assets.some((asset) => asset.name === sumsName(version))
  ) {
    const directory = mkdtempSync(join(tmpdir(), 'swift-published-'))
    try {
      gh([
        'release',
        'download',
        `sdk-v${version}`,
        '--repo',
        repository,
        '--dir',
        directory,
        '--pattern',
        packageName(version),
        '--pattern',
        sumsName(version)
      ])
      verifyPublishedAssets(directory, version, source, assets, (file) =>
        gh([
          'attestation',
          'verify',
          file,
          '--repo',
          repository,
          '--signer-workflow',
          `${repository}/.github/workflows/publish-swift.yml`,
          '--source-digest',
          source,
          '--deny-self-hosted-runners'
        ])
      )
      complete = true
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  }
  assert.ok(!consumerTag || complete, 'Swift version exists but its source assets are incomplete')
  appendFileSync(process.env.GITHUB_OUTPUT, `done=${complete}\n`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, directoryArg] = process.argv.slice(2)
  const version = process.env.VERSION
  const source = process.env.GITHUB_SHA
  identity(version, source)
  const directory = resolve(directoryArg || '.')
  if (command === 'artifact') {
    assert.equal(process.env.GITHUB_REPOSITORY, 'tetherto/qvac', 'unexpected source repository')
    assert.match(process.env.ARTIFACT_ID || '', /^[1-9][0-9]*$/, 'invalid artifact id')
    const artifact = api(
      `repos/${process.env.GITHUB_REPOSITORY}/actions/artifacts/${process.env.ARTIFACT_ID}`
    )
    validateBuildArtifact(artifact, {
      id: process.env.ARTIFACT_ID,
      run: process.env.GITHUB_RUN_ID,
      digest: process.env.ARTIFACT_DIGEST,
      version,
      source
    })
  } else if (command === 'check') check(version, source, process.env.GITHUB_REPOSITORY)
  else if (command === 'manifest') {
    const names = readdirSync(directory).filter((name) => name !== 'manifest.json')
    const manifest = {
      version,
      source,
      files: Object.fromEntries(names.sort().map((name) => [name, digest(join(directory, name))]))
    }
    validateArtifacts(directory, manifest, version, source)
    writeFileSync(join(directory, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  } else if (['verify', 'publish'].includes(command)) {
    assert.ok(
      lstatSync(join(directory, 'manifest.json')).isFile(),
      'manifest must be a regular file'
    )
    const manifest = JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8'))
    validateArtifacts(directory, manifest, version, source)
    const release = sourceRelease(version, source, process.env.GITHUB_REPOSITORY)
    const missing = planPublication(manifest, release.assets)
    if (command === 'publish') {
      for (const name of missing) {
        gh([
          'release',
          'upload',
          `sdk-v${version}`,
          join(directory, name),
          '--repo',
          process.env.GITHUB_REPOSITORY
        ])
      }
      const after = sourceRelease(version, source, process.env.GITHUB_REPOSITORY)
      assert.deepEqual(planPublication(manifest, after.assets), [], 'incomplete Swift publication')
    }
  } else {
    throw new Error(
      'usage: release-artifacts.mjs check | manifest <dir> | verify <dir> | publish <dir>'
    )
  }
}
