import test from 'brittle'
import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import AbortController from 'bare-abort-controller'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import {
  downloadModelFromRegistry,
  findModelShards,
  huggingFaceUrl,
  selectDeclaredShards
} from '@/browser/registry'
import { models } from '@/models/registry/models'
import {
  cancelTransfer,
  createRegistryCacheKey,
  createRegistryDownloadKey
} from '@/handlers/load-model/download-manager'
import { acquireDownloadLock, partialDownloadPath } from '@/handlers/load-model/download-lock'
import { DownloadCancelledError } from '@/errors/index'
import { setConfig } from '@/runtime/state'
import { generateShortHash, getShardPath } from '@/utils/index'

test('huggingFaceUrl: a blob path becomes a resolve download URL', (t) => {
  t.is(
    huggingFaceUrl(
      'unsloth/Qwen3-0.6B-GGUF/blob/50968a4468ef4233ed78cd7c3de230dd1d61a56b/Qwen3-0.6B-Q4_0.gguf'
    ),
    'https://huggingface.co/unsloth/Qwen3-0.6B-GGUF/resolve/50968a4468ef4233ed78cd7c3de230dd1d61a56b/Qwen3-0.6B-Q4_0.gguf'
  )
})

test('huggingFaceUrl: a resolve path is kept as is', (t) => {
  t.is(
    huggingFaceUrl(
      'unsloth/Qwen3-1.7B-GGUF/resolve/d7f544eead698dbd1f15126ef60b45a1e1933222/Qwen3-1.7B-Q4_0.gguf'
    ),
    'https://huggingface.co/unsloth/Qwen3-1.7B-GGUF/resolve/d7f544eead698dbd1f15126ef60b45a1e1933222/Qwen3-1.7B-Q4_0.gguf'
  )
})

test('findModelShards: catalog metadata supplies the complete declared group', async (t) => {
  const model = models.find(
    (candidate) => candidate.registrySource === 'hf' && 'shardMetadata' in candidate
  )!
  if (!('shardMetadata' in model)) throw new Error('Expected a sharded Hugging Face model')
  const shards = await findModelShards(model.registryPath)
  t.is(shards.length, model.shardMetadata.length)
  t.alike(
    selectDeclaredShards(model.registryPath, shards).map((shard) => shard.path),
    shards.map((shard) => shard.path)
  )
  t.exception(() => selectDeclaredShards(model.registryPath, shards.slice(1)), /Expected .* shards/)
})

test('downloadModelFromRegistry: cancelling with clearCache removes only partial downloads', async (t) => {
  setConfig({ cacheDirectory: fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-browser-cancel-')) })
  const directory = 'qvac-test/browser-cancel/resolve/0000000000000000000000000000000000000000/'
  const contents = ['first shard', 'second shard', 'third shard'].map((text) => Buffer.from(text))
  const filenames = [1, 2, 3].map((index) => `model-0000${index}-of-00003.gguf`)
  const registryPath = directory + filenames[0]
  const entry = {
    name: 'TEST_BROWSER_CANCEL',
    registryPath,
    registrySource: 'hf',
    modelId: filenames[0],
    expectedSize: contents[0]!.length,
    sha256Checksum: bytesToHex(sha256(contents[0]!)),
    shardMetadata: filenames.map((filename, index) => ({
      filename,
      expectedSize: contents[index]!.length,
      sha256Checksum: bytesToHex(sha256(contents[index]!))
    }))
  }
  ;(models as unknown as (typeof entry)[]).push(entry)
  t.teardown(() => {
    const list = models as unknown as (typeof entry)[]
    list.splice(list.indexOf(entry), 1)
  })

  const downloadKey = createRegistryDownloadKey('hf', registryPath)
  const paths = filenames.map((filename) => getShardPath(generateShortHash(registryPath), filename))

  for (let run = 0; run < 20; run++) {
    fs.writeFileSync(paths[0]!, contents[0]!)
    fs.writeFileSync(paths[1]!, contents[1]!)
    fs.writeFileSync(partialDownloadPath(paths[2]!), contents[2]!.subarray(0, 4))
    let validated = 0
    const download = downloadModelFromRegistry(registryPath, 'hf', undefined, undefined, {
      addChecksumValidationTimeMs: () => {
        if (++validated === 2) cancelTransfer(downloadKey, true)
      }
    })
    await t.exception(download, DownloadCancelledError)
    // The download keeps its lock until its cancellation cleanup is done.
    const lock = await acquireDownloadLock(
      createRegistryCacheKey(registryPath),
      new AbortController().signal
    )
    await lock[Symbol.asyncDispose]()
    t.ok(fs.existsSync(paths[0]!) && fs.existsSync(paths[1]!), `run ${run}: completed shards kept`)
    t.absent(fs.existsSync(partialDownloadPath(paths[2]!)), `run ${run}: partial download removed`)
  }
})
