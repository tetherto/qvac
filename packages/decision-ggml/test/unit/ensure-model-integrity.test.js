'use strict'

// Offline integrity/manifest proof for decision-ggml, mirroring
// diffusion-cpp/test/unit/ensure-model-integrity.test.js: ensureModel resolves
// URL + sha256/bytes from models.manifest.json, re-downloads poisoned/truncated
// caches, requires fully pinned entries, and the real manifest is well-formed.
// No network and no native addon are touched — downloads are injected.

const test = require('brittle')
const fs = require('bare-fs')
const os = require('bare-os')
const path = require('bare-path')
const {
  ensureModel,
  verifyModelFile,
  verifyModelFileOnce,
  sha256File,
  resetVerificationCache,
  copyPrestagedModel,
  loadManifest,
  resolveModelEntry,
  getDownloadCount,
  resetDownloadCount,
  MODEL_CONFIGS
} = require('../integration/utils.js')

const GOOD = 'qvac-integrity-fixture-GOOD-content-0123456789'
const BAD_SAME_LEN = 'qvac-integrity-fixture-BADD-content-0123456789'
const BAD_SHORT = 'too-short'

function mkTmpDir() {
  const base = (typeof os.tmpdir === 'function' && os.tmpdir()) || '/tmp'
  const dir = path.join(
    base,
    `qvac-embed-integrity-${Date.now()}-${Math.random().toString(36).slice(2)}`
  )
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

function writeModel(dir, name, content) {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, name), content)
}

function fakeDownloader(content, spy) {
  return async function (_urls, dest) {
    spy.calls++
    fs.writeFileSync(dest, content)
  }
}

async function buildManifest(modelName) {
  const dir = mkTmpDir()
  const p = path.join(dir, '_probe')
  fs.writeFileSync(p, GOOD)
  const sha256 = await sha256File(p)
  fs.rmSync(dir, { recursive: true, force: true })
  return {
    sha256,
    manifest: {
      models: {
        [modelName]: { urls: ['https://example.invalid/model'], sha256, bytes: GOOD.length }
      }
    }
  }
}

test('bare-crypto sha256 is available in this runtime', async function (t) {
  const dir = mkTmpDir()
  try {
    const p = path.join(dir, 'x')
    fs.writeFileSync(p, GOOD)
    const sha = await sha256File(p)
    t.ok(sha && sha.length === 64, 'sha256File returns a 64-char hex digest')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('pinned sha256 verification fails closed when hashing cannot complete', async function (t) {
  const dir = mkTmpDir()
  try {
    const p = path.join(dir, 'x')
    fs.writeFileSync(p, GOOD)
    const entry = { sha256: '0'.repeat(64), bytes: GOOD.length }
    const missing = await verifyModelFile(p, entry, function () {
      return Promise.resolve(null)
    })
    t.absent(missing.ok, 'missing digest is a verification failure')
    const failed = await verifyModelFile(p, entry, function () {
      return Promise.reject(new Error('hash unavailable'))
    })
    t.absent(failed.ok, 'hashing error is a verification failure')
    t.ok(/hash unavailable/.test(failed.reason), 'hashing error is preserved')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('repeated verification hashes an unchanged model only once per process', async function (t) {
  const name = 'tinyopenjev-for-testing-Q8_0.gguf'
  const { manifest, sha256 } = await buildManifest(name)
  const dir = mkTmpDir()
  const modelPath = path.join(dir, name)
  let hashes = 0
  try {
    writeModel(dir, name, GOOD)
    resetVerificationCache()
    const hashFile = async function () {
      hashes++
      return sha256
    }
    const first = await verifyModelFileOnce(modelPath, manifest.models[name], hashFile)
    const second = await verifyModelFileOnce(modelPath, manifest.models[name], hashFile)
    t.ok(first.ok)
    t.ok(second.ok)
    t.is(hashes, 1, 'unchanged file and pins reuse the verification result')
  } finally {
    resetVerificationCache()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('pre-staged model is verified and removed on mismatch', async function (t) {
  const name = 'tinyopenjev-for-testing-Q8_0.gguf'
  const { manifest } = await buildManifest(name)
  const stagedDir = mkTmpDir()
  const modelDir = mkTmpDir()
  const modelPath = path.join(modelDir, name)
  try {
    writeModel(stagedDir, name, BAD_SAME_LEN)
    await t.exception(
      copyPrestagedModel({
        stagedDir,
        modelName: name,
        modelPath,
        entry: manifest.models[name]
      }),
      /failed integrity/
    )
    t.absent(fs.existsSync(modelPath), 'mismatched pre-staged copy is removed')
  } finally {
    fs.rmSync(stagedDir, { recursive: true, force: true })
    fs.rmSync(modelDir, { recursive: true, force: true })
  }
})

test('correct cached file verifies and performs NO download', async function (t) {
  const name = 'tinyopenjev-for-testing-Q8_0.gguf'
  const { manifest } = await buildManifest(name)
  const dir = mkTmpDir()
  const spy = { calls: 0 }
  try {
    writeModel(dir, name, GOOD)
    resetDownloadCount()
    const [, resolvedDir] = await ensureModel({
      modelName: name,
      modelDir: dir,
      manifest,
      download: fakeDownloader(GOOD, spy)
    })
    t.is(spy.calls, 0, 'no download for a valid cached file')
    t.is(getDownloadCount(), 0, 'download counter stays 0 on a warm run')
    t.is(resolvedDir, dir)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('poisoned cached file (sha mismatch) is deleted and re-downloaded', async function (t) {
  const name = 'tinyopenjev-for-testing-Q8_0.gguf'
  const { manifest } = await buildManifest(name)
  const dir = mkTmpDir()
  const spy = { calls: 0 }
  try {
    writeModel(dir, name, BAD_SAME_LEN) // same length -> defeats size check, forces sha path
    resetDownloadCount()
    await ensureModel({
      modelName: name,
      modelDir: dir,
      manifest,
      download: fakeDownloader(GOOD, spy)
    })
    t.is(spy.calls, 1, 're-downloaded exactly once after integrity failure')
    t.is(getDownloadCount(), 1, 'download counter incremented')
    t.is(fs.readFileSync(path.join(dir, name), 'utf8'), GOOD, 'file replaced with correct content')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('truncated cached file (size mismatch) is re-downloaded', async function (t) {
  const name = 'tinyopenjev-for-testing-Q8_0.gguf'
  const { manifest } = await buildManifest(name)
  const dir = mkTmpDir()
  const spy = { calls: 0 }
  try {
    writeModel(dir, name, BAD_SHORT)
    await ensureModel({
      modelName: name,
      modelDir: dir,
      manifest,
      download: fakeDownloader(GOOD, spy)
    })
    t.is(spy.calls, 1, 'size mismatch triggered a re-download')
    t.is(fs.readFileSync(path.join(dir, name), 'utf8'), GOOD)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('persistent mismatch hard-fails and removes the bad file', async function (t) {
  const name = 'tinyopenjev-for-testing-Q8_0.gguf'
  const { manifest } = await buildManifest(name)
  const dir = mkTmpDir()
  const spy = { calls: 0 }
  try {
    writeModel(dir, name, BAD_SAME_LEN)
    await t.exception(
      ensureModel({
        modelName: name,
        modelDir: dir,
        manifest,
        download: fakeDownloader(BAD_SAME_LEN, spy)
      }),
      /failed integrity/
    )
    t.is(spy.calls, 1, 'attempted a re-download before failing')
    t.absent(fs.existsSync(path.join(dir, name)), 'bad file removed, not left in place')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('missing file downloads then verifies', async function (t) {
  const name = 'tinyopenjev-for-testing-Q8_0.gguf'
  const { manifest } = await buildManifest(name)
  const dir = mkTmpDir()
  const spy = { calls: 0 }
  try {
    await ensureModel({
      modelName: name,
      modelDir: dir,
      manifest,
      download: fakeDownloader(GOOD, spy)
    })
    t.is(spy.calls, 1, 'downloaded the missing file')
    t.is(fs.readFileSync(path.join(dir, name), 'utf8'), GOOD)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('entry without pinned integrity is rejected before cache use', async function (t) {
  const name = 'tinyopenjev-for-testing-Q8_0.gguf'
  const manifest = {
    models: { [name]: { urls: ['https://example.invalid/x'], sha256: null, bytes: null } }
  }
  const dir = mkTmpDir()
  const spy = { calls: 0 }
  try {
    writeModel(dir, name, BAD_SAME_LEN)
    await t.exception(
      ensureModel({
        modelName: name,
        modelDir: dir,
        manifest,
        download: fakeDownloader(GOOD, spy)
      }),
      /no valid SHA-256 pin/
    )
    t.is(spy.calls, 0, 'invalid manifest fails before download or cache use')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('MODEL_CONFIGS URL cannot bypass a missing manifest entry', async function (t) {
  const name = 'tinyopenjev-for-testing-Q8_0.gguf' // known in MODEL_CONFIGS
  const dir = mkTmpDir()
  const spy = { calls: 0 }
  try {
    t.ok(MODEL_CONFIGS[name], 'model is declared in MODEL_CONFIGS')
    await t.exception(
      ensureModel({
        modelName: name,
        modelDir: dir,
        manifest: { models: {} },
        download: fakeDownloader(GOOD, spy)
      }),
      /missing from required models\.manifest\.json/
    )
    t.is(spy.calls, 0, 'missing entry fails before MODEL_CONFIGS fallback')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// An S3-only entry: CI stages the file into the model dir before the run.
async function buildS3Manifest(modelName) {
  const { sha256 } = await buildManifest(modelName)
  const s3Path = 'qvac_models_compiled/ggml/x/model.gguf'
  return { s3Path, manifest: { models: { [modelName]: { s3Path, sha256, bytes: GOOD.length } } } }
}

test('staged S3-only model verifies and performs NO download', async function (t) {
  const name = 'laya-multilingual-Q8_0.gguf'
  const { manifest } = await buildS3Manifest(name)
  const dir = mkTmpDir()
  const spy = { calls: 0 }
  try {
    writeModel(dir, name, GOOD)
    resetDownloadCount()
    const [, resolvedDir] = await ensureModel({
      modelName: name,
      modelDir: dir,
      manifest,
      download: fakeDownloader(GOOD, spy)
    })
    t.is(spy.calls, 0, 'no download for a staged S3-only model')
    t.is(getDownloadCount(), 0)
    t.is(resolvedDir, dir)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('unstaged S3-only model fails naming its path, without a download', async function (t) {
  const name = 'laya-multilingual-Q8_0.gguf'
  const { manifest } = await buildS3Manifest(name)
  const dir = mkTmpDir()
  const spy = { calls: 0 }
  try {
    resetDownloadCount()
    await t.exception(
      ensureModel({
        modelName: name,
        modelDir: dir,
        manifest,
        download: fakeDownloader(GOOD, spy)
      }),
      /is S3-only \(qvac_models_compiled\/ggml\/x\/model\.gguf\) and was not staged/
    )
    t.is(spy.calls, 0, 'no download attempted')
    t.is(getDownloadCount(), 0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('malformed manifest fails explicitly', function (t) {
  const dir = mkTmpDir()
  const manifestPath = path.join(dir, 'models.manifest.json')
  try {
    fs.writeFileSync(manifestPath, '{broken')
    t.exception(
      () => loadManifest(manifestPath),
      /Failed to load required model manifest/,
      'invalid JSON cannot disable integrity checks'
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('verifyModelFile flags size before hashing (fail-fast)', async function (t) {
  const { sha256 } = await buildManifest('probe')
  const dir = mkTmpDir()
  try {
    const p = path.join(dir, 'model.gguf')
    fs.writeFileSync(p, BAD_SHORT)
    const res = await verifyModelFile(p, { sha256, bytes: GOOD.length })
    t.absent(res.ok)
    t.ok(/size/.test(res.reason), 'reason mentions size mismatch')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('integration manifest is well-formed and covers MODEL_CONFIGS', function (t) {
  const manifest = loadManifest()
  t.ok(manifest && manifest.models, 'models.manifest.json loads')
  t.is(
    Object.keys(manifest).sort().join(','),
    'cacheEpoch,models',
    'top level contains only cache-key-bearing fields'
  )
  t.ok(Number.isInteger(manifest.cacheEpoch) && manifest.cacheEpoch > 0, 'cacheEpoch is positive')
  const names = Object.keys(manifest.models)
  t.is(new Set(names).size, names.length, 'no duplicate model keys')

  for (const [name, entry] of Object.entries(manifest.models)) {
    // CI-only entries: an S3 object, or a pinned URL for another target, each with its dest.
    const ciKeys = ['dest', 'skip', 'targets']
    if (entry.s3Path) {
      // As llm's S3 entries on main: sha256 and bytes, when known, let models-download verify the object.
      const extra = Object.keys(entry).filter((k) => !ciKeys.includes(k) && k !== 's3Path')
      t.ok(
        extra.every((k) => k === 'sha256' || k === 'bytes'),
        `${name} is an S3 entry, with only its sha256 and bytes besides`
      )
      if (entry.sha256 !== undefined || entry.bytes !== undefined) {
        t.ok(/^[0-9a-f]{64}$/i.test(entry.sha256), `${name} sha256 is pinned`)
        t.ok(Number.isInteger(entry.bytes) && entry.bytes > 0, `${name} bytes is pinned`)
      }
      t.ok(typeof entry.dest === 'string' && entry.dest, `${name} names its dest`)
      continue
    }
    t.is(
      Object.keys(entry)
        .filter((k) => !(entry.targets && ciKeys.includes(k)))
        .sort()
        .join(','),
      'bytes,sha256,urls',
      `${name} contains only cache-key-bearing fields`
    )
    const hasUrl =
      Array.isArray(entry.urls) &&
      entry.urls.length > 0 &&
      entry.urls.every(
        (url) =>
          typeof url === 'string' &&
          /^https:\/\/huggingface\.co\/[^/]+\/[^/]+\/resolve\/[0-9a-f]{40}\//i.test(url)
      )
    t.ok(hasUrl, `${name} has at least one immutable Hugging Face URL`)
    t.ok(/^[0-9a-f]{64}$/i.test(entry.sha256), `${name} sha256 is pinned`)
    t.ok(Number.isInteger(entry.bytes) && entry.bytes > 0, `${name} bytes is pinned`)
  }

  // Every MODEL_CONFIGS model must be represented so warm covers it.
  for (const name of Object.keys(MODEL_CONFIGS)) {
    t.ok(resolveModelEntry(name), `${name} present in manifest`)
  }
})
