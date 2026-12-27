import test from 'brittle'
import crypto from 'bare-crypto'
import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'

import type { AbortSignal } from 'bare-abort-controller'

import {
  fetchFitStub,
  fetchFitStubSet,
  type FitBlobBinding,
  type FitStubEntry,
  type FitStubRef,
  type FitStubSet
} from '@/model-fit/description/fetch'
import { getEngineLogger } from '@/logging/index'

const REF: FitStubRef = {
  name: 'Llama-3.2-1B-Instruct-Q4_0',
  sha256Checksum: 'a'.repeat(64),
  registryPath: 'models/llama-3.2-1b',
  registrySource: 'huggingface'
}

const STUB_BYTES = Buffer.from('GGUF' + 'x'.repeat(28))

function sha256(bytes: Buffer): string {
  return crypto.createHash('sha-256').update(bytes).digest('hex')
}

const BINDING: FitBlobBinding = {
  coreKey: 'c'.repeat(64),
  blockOffset: 0,
  blockLength: 1,
  byteOffset: 0,
  byteLength: STUB_BYTES.length,
  sha256: sha256(STUB_BYTES)
}

const ENTRY: FitStubEntry = { fitBlobBinding: BINDING }

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'fit-stub-'))
}

// Stands in for the registry writing the blob to the path it was handed.
function writesStub(bytes: Buffer = STUB_BYTES) {
  const calls: string[] = []
  return {
    calls,
    downloadBlob: async (_binding: FitBlobBinding, outputFile: string) => {
      calls.push(outputFile)
      fs.writeFileSync(outputFile, bytes)
    }
  }
}

test('a ref with no registry coordinates is unresolvable', async function (t) {
  const res = await fetchFitStub(
    { name: 'local', sha256Checksum: 'c'.repeat(64) },
    { cacheDir: tempDir(), getEntry: async () => ENTRY }
  )

  t.is(res.status, 'unavailable')
  if (res.status === 'unavailable') t.is(res.reason, 'unresolvable-ref')
})

test('a record the registry does not have is not an error', async function (t) {
  const res = await fetchFitStub(REF, { cacheDir: tempDir(), getEntry: async () => null })

  t.is(res.status, 'unavailable')
  if (res.status === 'unavailable') t.is(res.reason, 'not-in-registry')
})

// The field is optional on the record: an artifact ingested before fit blobs
// existed, or one whose description could not be built, simply has none.
test('an entry without a fit blob is not an error', async function (t) {
  const res = await fetchFitStub(REF, { cacheDir: tempDir(), getEntry: async () => ({}) })

  t.is(res.status, 'unavailable')
  if (res.status === 'unavailable') t.is(res.reason, 'no-fit-blob')
})

test('a fit stub is fetched into its own directory under a fixed name', async function (t) {
  const cacheDir = tempDir()
  const downloader = writesStub()

  const res = await fetchFitStub(REF, {
    cacheDir,
    getEntry: async () => ENTRY,
    downloadBlob: downloader.downloadBlob
  })

  t.is(res.status, 'ready')
  if (res.status !== 'ready') return

  t.is(path.basename(res.path), 'stub.gguf', 'the name carries nothing from the record')
  t.is(path.dirname(path.dirname(res.path)), cacheDir, 'staged one directory below the root')
  t.is(res.bytes, STUB_BYTES.length)
  t.alike(fs.readFileSync(res.path), STUB_BYTES, 'the bytes landed')
  t.alike(downloader.calls, [res.path], 'downloaded straight to the returned path')
})

// Two assessments of the same model must never share a file that one of them
// is about to remove.
test('two fetches of the same stub do not share a path', async function (t) {
  const cacheDir = tempDir()
  const options = { cacheDir, getEntry: async () => ENTRY, downloadBlob: writesStub().downloadBlob }

  const [a, b] = await Promise.all([fetchFitStub(REF, options), fetchFitStub(REF, options)])

  t.is(a.status, 'ready')
  t.is(b.status, 'ready')
  if (a.status === 'ready' && b.status === 'ready') t.not(a.path, b.path)
})

test('a failed download reports rather than throwing, and leaves nothing behind', async function (t) {
  const cacheDir = tempDir()

  const res = await fetchFitStub(REF, {
    cacheDir,
    getEntry: async () => ENTRY,
    downloadBlob: async (_binding, outputFile) => {
      fs.writeFileSync(outputFile, Buffer.from('half'))
      throw new Error('peer went away')
    }
  })

  t.is(res.status, 'unavailable')
  if (res.status === 'unavailable') {
    t.is(res.reason, 'download-failed')
    t.ok(res.message?.includes('peer went away'), 'the cause is carried')
  }
  t.alike(fs.readdirSync(cacheDir), [], 'the staging directory is gone')
})

// A record that carries a path in place of its digest must not steer a write
// or a delete outside the staging root.
test('a binding whose digest is not hex is refused before anything is staged', async function (t) {
  const root = tempDir()
  const cacheDir = path.join(root, 'cache')
  const victim = path.join(root, 'victim')
  fs.mkdirSync(cacheDir)
  fs.mkdirSync(victim)
  fs.writeFileSync(path.join(victim, 'keep.txt'), 'keep')
  const downloader = writesStub()
  const warnings: unknown[] = []
  const logger = { ...getEngineLogger(), warn: (...args: unknown[]) => warnings.push(...args) }

  const res = await fetchFitStub(REF, {
    cacheDir,
    logger,
    getEntry: async () => ({ fitBlobBinding: { ...BINDING, sha256: '../../victim/stub' } }),
    downloadBlob: downloader.downloadBlob
  })

  t.is(res.status, 'unavailable')
  if (res.status === 'unavailable') t.is(res.reason, 'no-fit-blob')
  t.is(warnings.length, 1, 'the refusal is logged')
  t.ok(String(warnings[0]).includes('../../victim/stub'), 'the log names the rejected value')
  t.alike(downloader.calls, [], 'nothing was downloaded')
  t.alike(fs.readdirSync(cacheDir), [], 'nothing was staged')
  t.alike(fs.readdirSync(victim), ['keep.txt'], 'the directory outside the root is untouched')
})

test('a stub that does not match the recorded length is rejected', async function (t) {
  const cacheDir = tempDir()

  const res = await fetchFitStub(REF, {
    cacheDir,
    getEntry: async () => ENTRY,
    downloadBlob: writesStub(Buffer.from('GGUF')).downloadBlob
  })

  t.is(res.status, 'unavailable')
  if (res.status === 'unavailable') {
    t.is(res.reason, 'download-failed')
    t.ok(res.message?.includes('the record says'), 'the mismatch is named')
  }
  t.alike(fs.readdirSync(cacheDir), [], 'the short stub is not kept')
})

// Right length, wrong bytes: only the digest the record binds can tell.
test('a stub that does not match the recorded digest is rejected', async function (t) {
  const cacheDir = tempDir()
  const corrupt = Buffer.from('GGUF' + 'y'.repeat(28))

  const res = await fetchFitStub(REF, {
    cacheDir,
    getEntry: async () => ENTRY,
    downloadBlob: writesStub(corrupt).downloadBlob
  })

  t.is(res.status, 'unavailable')
  if (res.status === 'unavailable') {
    t.is(res.reason, 'download-failed')
    t.ok(res.message?.includes('hashes to'), 'the digest mismatch is named')
  }
  t.alike(fs.readdirSync(cacheDir), [], 'the corrupt stub is not kept')
})

const COSYVOICE_SET: FitStubSet = {
  primary: {
    name: 'cosyvoice3-llm-q8_0.gguf',
    sha256Checksum: 'a'.repeat(64),
    registryPath: 'models/cosy_voice/cosyvoice3-llm-q8_0.gguf',
    registrySource: 's3',
    targetName: 'cosyvoice3-llm-q8_0.gguf'
  },
  others: [
    {
      name: 'cosyvoice3-flow-f32.gguf',
      sha256Checksum: 'b'.repeat(64),
      registryPath: 'models/cosy_voice/cosyvoice3-flow-f32.gguf',
      registrySource: 's3',
      targetName: 'cosyvoice3-flow-f32.gguf'
    },
    {
      name: 'voice.gguf',
      sha256Checksum: 'd'.repeat(64),
      registryPath: 'models/cosy_voice/voice-en.gguf',
      registrySource: 's3',
      targetName: 'voice.gguf'
    },
    {
      name: 'vocab.json',
      sha256Checksum: 'e'.repeat(64),
      registryPath: 'models/cosy_voice/vocab.json',
      registrySource: 's3',
      targetName: 'vocab.json'
    }
  ]
}

test('a companion set is staged into one directory under its target names', async function (t) {
  const cacheDir = tempDir()

  const res = await fetchFitStubSet(COSYVOICE_SET, {
    cacheDir,
    getEntry: async () => ENTRY,
    downloadBlob: writesStub().downloadBlob
  })

  t.is(res.status, 'ready')
  if (res.status !== 'ready') return

  t.is(path.basename(res.path), 'cosyvoice3-llm-q8_0.gguf', 'the primary keeps its target name')
  t.alike(
    fs.readdirSync(path.dirname(res.path)).sort(),
    ['cosyvoice3-flow-f32.gguf', 'cosyvoice3-llm-q8_0.gguf', 'vocab.json', 'voice.gguf'],
    'every member is staged beside the primary'
  )
})

test('a companion without a description does not fail the set', async function (t) {
  const cacheDir = tempDir()

  const res = await fetchFitStubSet(COSYVOICE_SET, {
    cacheDir,
    getEntry: async (registryPath) => (registryPath.endsWith('vocab.json') ? {} : ENTRY),
    downloadBlob: writesStub().downloadBlob
  })

  t.is(res.status, 'ready')
  if (res.status !== 'ready') return

  t.absent(
    fs.readdirSync(path.dirname(res.path)).includes('vocab.json'),
    'the member with no fit blob is left out'
  )
})

test('a set whose primary has no description stages nothing', async function (t) {
  const cacheDir = tempDir()

  const res = await fetchFitStubSet(COSYVOICE_SET, {
    cacheDir,
    getEntry: async (registryPath) =>
      registryPath.endsWith('cosyvoice3-llm-q8_0.gguf') ? {} : ENTRY,
    downloadBlob: writesStub().downloadBlob
  })

  t.is(res.status, 'unavailable')
  if (res.status === 'unavailable') t.is(res.reason, 'no-fit-blob')
  t.alike(fs.readdirSync(cacheDir), [], 'no staging directory is left behind')
})

test('a set that outlives the budget after its primary leaves nothing behind', async function (t) {
  const cacheDir = tempDir()
  const primary = COSYVOICE_SET.primary.targetName

  const res = await fetchFitStubSet(COSYVOICE_SET, {
    cacheDir,
    budgetMs: 50,
    getEntry: async () => ENTRY,
    downloadBlob: async (_binding: FitBlobBinding, outputFile: string, signal?: AbortSignal) => {
      fs.writeFileSync(outputFile, STUB_BYTES)
      if (path.basename(outputFile) !== primary) {
        await new Promise<void>((resolve) => {
          signal?.addEventListener('abort', () => resolve())
        })
      }
    }
  })

  t.is(res.status, 'unavailable')
  if (res.status === 'unavailable') t.is(res.reason, 'timed-out')
  await settle(20)
  t.alike(fs.readdirSync(cacheDir), [], 'the staged primary is gone')
})

test('a set whose primary fails to download leaves nothing behind', async function (t) {
  const cacheDir = tempDir()

  const res = await fetchFitStubSet(COSYVOICE_SET, {
    cacheDir,
    getEntry: async () => ENTRY,
    downloadBlob: async (_binding, outputFile) => {
      fs.writeFileSync(outputFile, Buffer.from('half'))
      throw new Error('peer went away')
    }
  })

  t.is(res.status, 'unavailable')
  if (res.status === 'unavailable') t.is(res.reason, 'download-failed')
  t.alike(fs.readdirSync(cacheDir), [], 'the staging directory is gone')
})

function settle(ms: number) {
  return new Promise<void>((resolve) => {
    setTimeout(() => resolve(), ms)
  })
}

// The download timeout alone leaves the lookup unbounded: a cold worker joins
// the swarm and waits for the registry view before `getModel` answers.
test('a registry lookup that does not answer within the budget times out', async function (t) {
  const cacheDir = tempDir()
  const started = Date.now()

  const res = await fetchFitStub(REF, {
    cacheDir,
    budgetMs: 50,
    getEntry: () => new Promise(() => {})
  })

  t.is(res.status, 'unavailable')
  if (res.status === 'unavailable') t.is(res.reason, 'timed-out')
  t.ok(Date.now() - started < 2_000, 'returned on the budget, not on the lookup')
  t.alike(fs.readdirSync(cacheDir), [], 'nothing was staged')
})

test('a download that outlives the budget is aborted and leaves nothing behind', async function (t) {
  const cacheDir = tempDir()
  let aborted = false

  const res = await fetchFitStub(REF, {
    cacheDir,
    budgetMs: 50,
    getEntry: async () => ENTRY,
    downloadBlob: (_binding, outputFile, signal?: AbortSignal) =>
      new Promise((_resolve, reject) => {
        fs.writeFileSync(outputFile, Buffer.from('half'))
        signal?.addEventListener('abort', () => {
          aborted = true
          reject(new Error('Download cancelled'))
        })
      })
  })

  t.is(res.status, 'unavailable')
  if (res.status === 'unavailable') t.is(res.reason, 'timed-out')
  t.ok(aborted, 'the download was told to stop')
  await settle(20)
  t.alike(fs.readdirSync(cacheDir), [], 'the half-written stub is gone')
})
