import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  createRagBackend,
  DEFAULT_CHUNKING,
  EmbeddingModelChangedError,
  VectorStoreInUseError,
  vectorStoreDirFor,
  ChunkTooLargeError,
  type EmbeddingModelRef,
  type EmbedTexts
} from '@/serve/extensions/openai/adapters/rag-backend'

const WORDS = ['planet', 'moon', 'orbit', 'recipe', 'flour', 'oven', 'river', 'bridge']

// Counts known words, so texts sharing words score higher than unrelated ones.
const embedTexts: EmbedTexts = (_modelId, texts) =>
  Promise.resolve(
    texts.map((text) => {
      const lower = text.toLowerCase()
      return WORDS.map((word) => (lower.includes(word) ? 1 : 0) + 0.01)
    })
  )

const model = {
  alias: 'embed',
  sdkModelId: 'model-1',
  model: 'gte-large.gguf',
  revision: 'abc123',
  config: '{"pooling":"mean"}'
}

function lazy(ref: EmbeddingModelRef): () => Promise<EmbeddingModelRef> {
  return () => Promise.resolve(ref)
}

async function withDir(run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'qvac-cli-rag-'))
  try {
    await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

describe('createRagBackend', () => {
  it('attaches files, searches them by file and keeps them across restarts', async () => {
    await withDir(async (dir) => {
      const backend = createRagBackend({ dir, embedTexts })
      assert.deepEqual(await backend.list(), [])

      await backend.attach('vs_a', model, {
        fileId: 'file-space',
        fileName: 'space.txt',
        text: 'The planet has one moon in a slow orbit.'
      })
      await backend.attach('vs_a', model, {
        fileId: 'file-bread',
        fileName: 'bread.txt',
        text: 'Mix the flour and bake the recipe in the oven.'
      })

      const hits = await backend.search('vs_a', model, 'which moon orbits the planet?', 2)
      assert.equal(hits[0]?.fileId, 'file-space')
      assert.equal(hits[0]?.fileName, 'space.txt')
      assert.match(hits[0]?.content ?? '', /moon/)
      assert.ok((hits[0]?.score ?? 0) > (hits[1]?.score ?? 0))
      await backend.close()

      const reopened = createRagBackend({ dir, embedTexts })
      assert.deepEqual(await reopened.list(), ['vs_a'])
      assert.equal(await reopened.embeddingAlias('vs_a'), 'embed')
      const again = await reopened.search('vs_a', model, 'flour for the oven', 1)
      assert.equal(again[0]?.fileId, 'file-bread')
      await reopened.close()
    })
  })

  it('deletes a store and lets the same id start empty', async () => {
    await withDir(async (dir) => {
      const backend = createRagBackend({ dir, embedTexts })
      await backend.attach('vs_b', model, {
        fileId: 'file-1',
        fileName: 'river.txt',
        text: 'The bridge crosses the river.'
      })
      assert.equal(await backend.delete('vs_b'), true)
      assert.equal(await backend.delete('vs_b'), false)
      assert.deepEqual(await backend.list(), [])
      assert.deepEqual(await backend.search('vs_b', model, 'bridge', 3), [])

      await backend.attach('vs_b', model, {
        fileId: 'file-2',
        fileName: 'moon.txt',
        text: 'A moon in orbit.'
      })
      const hits = await backend.search('vs_b', model, 'river bridge moon', 5)
      assert.deepEqual(
        hits.map((hit) => hit.fileId),
        ['file-2'],
        'the deleted file does not come back'
      )
      await backend.close()
    })
  })

  it('deletes a store when its embedding model is not loaded', async () => {
    await withDir(async (dir) => {
      const first = createRagBackend({ dir, embedTexts })
      await first.attach('vs_c', model, {
        fileId: 'file-1',
        fileName: 'oven.txt',
        text: 'Preheat the oven.'
      })
      await first.close()

      const failing: EmbedTexts = () => Promise.reject(new Error('model not loaded'))
      const second = createRagBackend({ dir, embedTexts: failing })
      assert.equal(await second.delete('vs_c'), true)
      assert.deepEqual(await second.list(), [])
      await second.close()
    })
  })

  it('rejects a store whose alias now points at other weights or config', async () => {
    await withDir(async (dir) => {
      const backend = createRagBackend({ dir, embedTexts })
      await backend.attach('vs_d', model, {
        fileId: 'file-1',
        fileName: 'moon.txt',
        text: 'A moon in orbit.'
      })
      for (const swapped of [
        { ...model, revision: 'def456' },
        { ...model, config: '{"pooling":"cls"}' }
      ]) {
        await assert.rejects(backend.search('vs_d', swapped, 'moon', 1), EmbeddingModelChangedError)
        await assert.rejects(
          backend.attach('vs_d', swapped, { fileId: 'file-2', fileName: 'x.txt', text: 'orbit' }),
          EmbeddingModelChangedError
        )
      }
      await backend.close()
    })
  })

  it('keeps stores written by another server on the same directory', async () => {
    await withDir(async (dir) => {
      const first = createRagBackend({ dir, embedTexts })
      const second = createRagBackend({ dir, embedTexts })
      assert.deepEqual(await first.list(), [])
      assert.deepEqual(await second.list(), [])
      await first.attach('vs_one', model, {
        fileId: 'file-1',
        fileName: 'moon.txt',
        text: 'A moon in orbit.'
      })
      await first.close()
      await second.attach('vs_two', model, {
        fileId: 'file-2',
        fileName: 'oven.txt',
        text: 'Preheat the oven.'
      })
      await second.close()
      const reopened = createRagBackend({ dir, embedTexts })
      assert.deepEqual((await reopened.list()).sort(), ['vs_one', 'vs_two'])
      await reopened.close()
    })
  })

  it('lets two servers write different stores at the same time', async () => {
    await withDir(async (dir) => {
      const first = createRagBackend({ dir, embedTexts })
      const second = createRagBackend({ dir, embedTexts })
      await first.attach('vs_x', model, {
        fileId: 'file-1',
        fileName: 'moon.txt',
        text: 'A moon in orbit.'
      })
      await second.attach('vs_y', model, {
        fileId: 'file-2',
        fileName: 'oven.txt',
        text: 'Preheat the oven.'
      })
      assert.equal((await first.search('vs_x', model, 'moon', 1))[0]?.fileId, 'file-1')
      assert.equal((await second.search('vs_y', model, 'oven', 1))[0]?.fileId, 'file-2')
      await first.close()
      await second.close()
    })
  })

  it('removes the store data from disk on delete', async () => {
    await withDir(async (dir) => {
      const backend = createRagBackend({ dir, embedTexts })
      await backend.attach('vs_e', model, {
        fileId: 'file-1',
        fileName: 'moon.txt',
        text: 'A moon in orbit.'
      })
      assert.equal(await backend.delete('vs_e'), true)
      assert.deepEqual(await readdir(path.join(dir, 'stores')), [])
      await backend.close()
    })
  })

  it('refuses to delete a store another server has open', async () => {
    await withDir(async (dir) => {
      const first = createRagBackend({ dir, embedTexts })
      const second = createRagBackend({ dir, embedTexts })
      await first.attach('vs_h', model, {
        fileId: 'file-1',
        fileName: 'moon.txt',
        text: 'A moon in orbit.'
      })

      await assert.rejects(second.delete('vs_h'), VectorStoreInUseError)
      const hits = await first.search('vs_h', model, 'moon', 1)
      assert.equal(hits[0]?.fileId, 'file-1')

      await first.close()
      assert.equal(await second.delete('vs_h'), true)
      assert.deepEqual(await readdir(path.join(dir, 'stores')), [])
      await second.close()
    })
  })

  it('closes an idle store, so another server can take it, and reopens it on use', async () => {
    await withDir(async (dir) => {
      const first = createRagBackend({ dir, embedTexts, idleMs: 20 })
      const second = createRagBackend({ dir, embedTexts })
      await first.attach('vs_idle', model, {
        fileId: 'file-1',
        fileName: 'moon.txt',
        text: 'A moon in orbit.'
      })

      await eventually(() => second.search('vs_idle', model, 'moon', 1))
      await second.close()
      const hits = await first.search('vs_idle', model, 'moon', 1)
      assert.equal(hits[0]?.fileId, 'file-1')

      await eventually(() => second.delete('vs_idle'))
      assert.deepEqual(await first.search('vs_idle', model, 'moon', 1), [])
      await first.close()
      await second.close()
    })
  })

  // Retries while the store is still held by another server.
  async function eventually<T>(run: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await run()
      } catch (err) {
        if (!(err instanceof VectorStoreInUseError) || attempt >= 100) throw err
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
    }
  }

  // The second server reads the record, then waits on its embedding probe
  // while the first deletes the store, before it opens the store's data.
  function gatedProbe() {
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const embed: EmbedTexts = async (modelId, texts) => {
      if (texts[0] === 'dimension probe') await held
      return embedTexts(modelId, texts)
    }
    return { embed, release }
  }

  it('a search waiting to open a store does not bring it back after a delete', async () => {
    await withDir(async (dir) => {
      const first = createRagBackend({ dir, embedTexts })
      await first.attach('vs_s', model, { fileId: 'file-1', fileName: 'moon.txt', text: 'A moon.' })
      await first.close()
      const gate = gatedProbe()
      const second = createRagBackend({ dir, embedTexts: gate.embed })
      const searching = second.search('vs_s', model, 'moon', 1)
      await new Promise((resolve) => setTimeout(resolve, 20))
      assert.equal(await first.delete('vs_s'), true)
      gate.release()
      assert.deepEqual(await searching, [])
      assert.deepEqual(await readdir(path.join(dir, 'stores')), [])
      await first.close()
      await second.close()
    })
  })

  it('an attach waiting to open a store lands in a new store after a delete', async () => {
    await withDir(async (dir) => {
      const first = createRagBackend({ dir, embedTexts })
      await first.attach('vs_t', model, { fileId: 'file-1', fileName: 'moon.txt', text: 'A moon.' })
      await first.close()
      const gate = gatedProbe()
      const second = createRagBackend({ dir, embedTexts: gate.embed })
      const attaching = second.attach('vs_t', model, {
        fileId: 'file-2',
        fileName: 'oven.txt',
        text: 'Preheat the oven.'
      })
      await new Promise((resolve) => setTimeout(resolve, 20))
      assert.equal(await first.delete('vs_t'), true)
      gate.release()
      await attaching
      const hits = await second.search('vs_t', model, 'oven moon', 5)
      assert.deepEqual(
        hits.map((hit) => hit.fileId),
        ['file-2']
      )
      assert.deepEqual(await readdir(path.join(dir, 'stores')), ['vs_t'])
      await first.close()
      await second.close()
    })
  })

  it('finishes a delete whose data could not be removed', async (t) => {
    if (process.getuid?.() === 0) return t.skip('root ignores directory permissions')
    await withDir(async (dir) => {
      const backend = createRagBackend({ dir, embedTexts })
      await backend.attach('vs_g', model, {
        fileId: 'file-1',
        fileName: 'moon.txt',
        text: 'A moon in orbit.'
      })
      const storesDir = path.join(dir, 'stores')
      const [dataDir = ''] = (await readdir(path.join(storesDir, 'vs_g'))).filter((name) =>
        name.startsWith('data-')
      )
      await chmod(path.join(storesDir, 'vs_g', dataDir, 'corestore'), 0o500)
      await assert.rejects(backend.delete('vs_g'))

      const [leftover = '', ...others] = await readdir(storesDir)
      assert.ok(leftover.startsWith('.deleted-vs_g-'))
      assert.deepEqual(others, [])
      assert.deepEqual(await backend.list(), [])
      assert.deepEqual(await backend.search('vs_g', model, 'moon', 1), [])

      await chmod(path.join(storesDir, leftover, 'corestore'), 0o700)
      assert.deepEqual(await backend.list(), [])
      assert.deepEqual(await readdir(storesDir), [])
      await backend.close()
    })
  })

  it('ingests nothing when the store record cannot be written', async (t) => {
    if (process.getuid?.() === 0) return t.skip('root ignores directory permissions')
    await withDir(async (dir) => {
      const backend = createRagBackend({ dir, embedTexts })
      await backend.attach('vs_f', model, {
        fileId: 'file-1',
        fileName: 'moon.txt',
        text: 'A moon in orbit.'
      })
      const storeDir = path.join(dir, 'stores', 'vs_f')
      await chmod(storeDir, 0o500)
      try {
        await assert.rejects(
          backend.attach('vs_f', model, {
            fileId: 'file-2',
            fileName: 'oven.txt',
            text: 'Preheat the oven.'
          })
        )
      } finally {
        await chmod(storeDir, 0o700)
      }
      const hits = await backend.search('vs_f', model, 'oven moon orbit', 5)
      assert.deepEqual(
        hits.map((hit) => hit.fileId),
        ['file-1']
      )
      await backend.close()
    })
  })

  it('does not hold up other stores or reads while one store ingests', async () => {
    await withDir(async (dir) => {
      let release = () => {}
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      const slow: EmbedTexts = async (modelId, texts) => {
        if (texts.some((text) => text.includes('river'))) await held
        return embedTexts(modelId, texts)
      }
      const backend = createRagBackend({ dir, embedTexts: slow })
      await backend.attach('vs_g', model, {
        fileId: 'file-1',
        fileName: 'moon.txt',
        text: 'A moon in orbit.'
      })
      const ingesting = backend.attach('vs_h', model, {
        fileId: 'file-2',
        fileName: 'river.txt',
        text: 'The bridge crosses the river.'
      })
      assert.ok((await backend.list()).includes('vs_g'))
      assert.equal(await backend.embeddingAlias('vs_g'), 'embed')
      assert.equal((await backend.search('vs_g', model, 'moon', 1))[0]?.fileId, 'file-1')
      release()
      await ingesting
      await backend.close()
    })
  })

  it("a create that loses the race to another server leaves that server's files", async () => {
    await withDir(async (dir) => {
      let release = () => {}
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      let probes = 0
      const slowProbe: EmbedTexts = async (modelId, texts) => {
        if (texts[0] === 'dimension probe' && probes++ === 0) await held
        return embedTexts(modelId, texts)
      }
      const first = createRagBackend({ dir, embedTexts: slowProbe })
      const second = createRagBackend({ dir, embedTexts })
      const losing = first.attach('vs_race', model, {
        fileId: 'file-1',
        fileName: 'moon.txt',
        text: 'A moon in orbit.'
      })
      await new Promise((resolve) => setTimeout(resolve, 20))
      await second.attach('vs_race', model, {
        fileId: 'file-2',
        fileName: 'oven.txt',
        text: 'Preheat the oven.'
      })
      release()
      await assert.rejects(losing, VectorStoreInUseError)
      const hits = await second.search('vs_race', model, 'oven moon orbit', 5)
      assert.deepEqual(
        hits.map((hit) => hit.fileId),
        ['file-2']
      )
      await first.close()
      await second.close()
    })
  })

  // ~600 tokens: one chunk at 4096 tokens, several at 100.
  const LONG_TEXT = Array.from({ length: 150 }, (_, i) => `The moon ${i} orbits a planet.`).join(
    ' '
  )
  const SMALL = { chunkSize: 100, chunkOverlap: 10 }
  const LARGE = { chunkSize: 4096, chunkOverlap: 0 }

  it("chunks files with the store's chunking unless a file brings its own", async () => {
    await withDir(async (dir) => {
      const backend = createRagBackend({ dir, embedTexts })
      const first = await backend.attach(
        'vs_chunk',
        model,
        { fileId: 'file-small', fileName: 'a.txt', text: LONG_TEXT },
        { storeChunking: SMALL }
      )
      assert.deepEqual(first.chunking, SMALL)
      assert.ok(first.chunkCount > 1)

      const own = await backend.attach(
        'vs_chunk',
        model,
        { fileId: 'file-large', fileName: 'b.txt', text: LONG_TEXT },
        { storeChunking: LARGE, chunking: LARGE }
      )
      assert.deepEqual(own.chunking, LARGE)
      assert.equal(own.chunkCount, 1)

      // The store keeps the chunking it was created with.
      const inherited = await backend.attach(
        'vs_chunk',
        model,
        { fileId: 'file-default', fileName: 'c.txt', text: LONG_TEXT },
        { storeChunking: LARGE }
      )
      assert.deepEqual(inherited.chunking, SMALL)
      assert.equal(inherited.chunkCount, first.chunkCount)

      const auto = await backend.attach(
        'vs_chunk',
        model,
        { fileId: 'file-auto', fileName: 'd.txt', text: LONG_TEXT },
        { chunking: null }
      )
      assert.deepEqual(auto.chunking, DEFAULT_CHUNKING)
      await backend.close()

      const reopened = createRagBackend({ dir, embedTexts })
      const files = await reopened.listFiles('vs_chunk', lazy(model))
      assert.deepEqual(
        files.map((f) => [f.fileId, f.chunking, f.chunkCount]),
        [
          ['file-small', SMALL, first.chunkCount],
          ['file-large', LARGE, 1],
          ['file-default', SMALL, first.chunkCount],
          ['file-auto', DEFAULT_CHUNKING, auto.chunkCount]
        ]
      )
      await reopened.close()
    })
  })

  it('lists files in ingest order with their size and attach time', async () => {
    await withDir(async (dir) => {
      const backend = createRagBackend({ dir, embedTexts })
      assert.deepEqual(await backend.listFiles('vs_list', lazy(model)), [])
      const before = Date.now()
      await backend.attach('vs_list', model, {
        fileId: 'file-z',
        fileName: 'z.txt',
        text: 'A moon.',
        usageBytes: 9
      })
      await backend.attach('vs_list', model, { fileId: 'file-a', fileName: 'a.txt', text: 'Oven.' })
      const files = await backend.listFiles('vs_list', lazy(model))
      assert.deepEqual(
        files.map((f) => [f.fileId, f.fileName, f.usageBytes]),
        [
          ['file-z', 'z.txt', 9],
          ['file-a', 'a.txt', 5]
        ]
      )
      assert.ok(files.every((f) => f.createdAt >= before && f.chunkCount === 1))

      // Attaching a file again moves it to the end.
      await backend.attach('vs_list', model, {
        fileId: 'file-z',
        fileName: 'z.txt',
        text: 'A moon in orbit.'
      })
      assert.deepEqual(
        (await backend.listFiles('vs_list', lazy(model))).map((f) => f.fileId),
        ['file-a', 'file-z']
      )

      // So does attaching it again with unchanged content.
      await backend.attach('vs_list', model, { fileId: 'file-a', fileName: 'a.txt', text: 'Oven.' })
      assert.deepEqual(
        (await backend.listFiles('vs_list', lazy(model))).map((f) => f.fileId),
        ['file-z', 'file-a']
      )
      await backend.close()
    })
  })

  it('keeps the listing order of records written before attach order was kept', async () => {
    await withDir(async (dir) => {
      const backend = createRagBackend({ dir, embedTexts })
      const seeded: [string, string][] = [
        ['file-1', 'Moon.'],
        ['file-2', 'Oven.'],
        ['file-3', 'Tide.']
      ]
      for (const [fileId, text] of seeded) {
        await backend.attach('vs_mig', model, { fileId, fileName: `${fileId}.txt`, text })
      }
      const before = await backend.listFiles('vs_mig', lazy(model))
      await backend.close()

      const recordPath = path.join(dir, 'stores', 'vs_mig', 'store.json')
      const record = JSON.parse(await readFile(recordPath, 'utf8')) as {
        fileDetails: Record<string, Record<string, unknown>>
      }
      for (const details of Object.values(record.fileDetails)) {
        delete details['seq']
        delete details['chunkCount']
      }
      await writeFile(recordPath, JSON.stringify(record))

      const reopened = createRagBackend({ dir, embedTexts })
      assert.deepEqual(await reopened.listFiles('vs_mig', lazy(model)), before)
      // Unchanged content leaves RAG's order alone; the attach order still moves.
      await reopened.attach('vs_mig', model, {
        fileId: 'file-1',
        fileName: 'file-1.txt',
        text: 'Moon.'
      })
      assert.deepEqual(
        (await reopened.listFiles('vs_mig', lazy(model))).map((f) => f.fileId),
        ['file-2', 'file-3', 'file-1']
      )
      await reopened.close()
    })
  })

  it('keeps the previous details when attaching a file again fails', async () => {
    await withDir(async (dir) => {
      let fail = false
      // The dimension probe still answers, so the failure lands in the ingest.
      const flaky: EmbedTexts = (modelId, texts) =>
        fail && texts[0] !== 'dimension probe'
          ? Promise.reject(new Error('embedding failed'))
          : embedTexts(modelId, texts)
      const backend = createRagBackend({ dir, embedTexts: flaky })
      await backend.attach(
        'vs_retry',
        model,
        { fileId: 'file-1', fileName: 'a.txt', text: LONG_TEXT, usageBytes: 7 },
        { storeChunking: SMALL }
      )
      const [before] = await backend.listFiles('vs_retry', lazy(model))

      fail = true
      await assert.rejects(
        backend.attach(
          'vs_retry',
          model,
          { fileId: 'file-1', fileName: 'a.txt', text: `${LONG_TEXT} More.`, usageBytes: 99 },
          { chunking: LARGE }
        ),
        /embedding failed/
      )
      assert.deepEqual(await backend.listFiles('vs_retry', lazy(model)), [before])
      assert.deepEqual(await backend.getFile('vs_retry', lazy(model), 'file-1'), before)
      await backend.close()
    })
  })

  it('reads one file, or null when the store does not have it', async () => {
    await withDir(async (dir) => {
      const backend = createRagBackend({ dir, embedTexts })
      assert.equal(await backend.getFile('vs_get', lazy(model), 'file-1'), null)
      await backend.attach('vs_get', model, { fileId: 'file-1', fileName: 'm.txt', text: 'Moon.' })
      await backend.attach('vs_get', model, { fileId: 'file-2', fileName: 'o.txt', text: 'Oven.' })
      const listed = await backend.listFiles('vs_get', lazy(model))
      assert.deepEqual(await backend.getFile('vs_get', lazy(model), 'file-2'), listed[1])
      assert.equal(await backend.getFile('vs_get', lazy(model), 'file-nope'), null)
      await backend.close()
    })
  })

  it('lists files attached before their details were recorded', async () => {
    await withDir(async (dir) => {
      const backend = createRagBackend({ dir, embedTexts })
      await backend.attach('vs_old', model, { fileId: 'file-1', fileName: 'm.txt', text: 'Moon.' })
      await backend.close()
      const recordPath = path.join(dir, 'stores', 'vs_old', 'store.json')
      const record = JSON.parse(await readFile(recordPath, 'utf8')) as Record<string, unknown>
      delete record['chunking']
      delete record['fileDetails']
      await writeFile(recordPath, JSON.stringify(record))

      const reopened = createRagBackend({ dir, embedTexts })
      const [file] = await reopened.listFiles('vs_old', lazy(model))
      assert.deepEqual(
        { ...file },
        {
          fileId: 'file-1',
          fileName: 'm.txt',
          createdAt: 0,
          usageBytes: 0,
          chunking: DEFAULT_CHUNKING,
          chunkCount: 1
        }
      )
      await reopened.close()
    })
  })

  it('deletes one file and keeps the store and its other files', async () => {
    await withDir(async (dir) => {
      const backend = createRagBackend({ dir, embedTexts })
      assert.equal(await backend.deleteFile('vs_del', model, 'file-1'), false)
      await backend.attach('vs_del', model, { fileId: 'file-1', fileName: 'm.txt', text: 'Moon.' })
      await backend.attach('vs_del', model, { fileId: 'file-2', fileName: 'o.txt', text: 'Oven.' })

      assert.equal(await backend.deleteFile('vs_del', model, 'file-1'), true)
      assert.equal(await backend.deleteFile('vs_del', model, 'file-1'), false)
      assert.deepEqual(
        (await backend.listFiles('vs_del', lazy(model))).map((f) => f.fileId),
        ['file-2']
      )
      const hits = await backend.search('vs_del', model, 'moon oven', 5)
      assert.deepEqual(
        hits.map((h) => h.fileId),
        ['file-2']
      )

      assert.equal(await backend.deleteFile('vs_del', model, 'file-2'), true)
      assert.deepEqual(await backend.list(), ['vs_del'])
      assert.deepEqual(await backend.listFiles('vs_del', lazy(model)), [])
      await backend.close()
    })
  })

  it('has no files named after object prototype keys', async () => {
    await withDir(async (dir) => {
      const backend = createRagBackend({ dir, embedTexts })
      await backend.attach('vs_proto', model, {
        fileId: 'file-1',
        fileName: 'm.txt',
        text: 'Moon.'
      })
      for (const fileId of ['constructor', '__proto__', 'toString']) {
        assert.equal(await backend.getFile('vs_proto', lazy(model), fileId), null)
        assert.equal(await backend.deleteFile('vs_proto', model, fileId), false)
      }
      assert.deepEqual(
        (await backend.listFiles('vs_proto', lazy(model))).map((f) => f.fileId),
        ['file-1']
      )
      await backend.close()
    })
  })

  it('tells whether a store exists, and throws when its record cannot be read', async () => {
    await withDir(async (dir) => {
      const backend = createRagBackend({ dir, embedTexts })
      assert.equal(await backend.exists('vs_here'), false)
      await backend.attach('vs_here', model, { fileId: 'file-1', fileName: 'm.txt', text: 'Moon.' })
      assert.equal(await backend.exists('vs_here'), true)
      await backend.close()

      await writeFile(path.join(dir, 'stores', 'vs_here', 'store.json'), '{ not json')
      const reopened = createRagBackend({ dir, embedTexts })
      await assert.rejects(reopened.exists('vs_here'), SyntaxError)
      await reopened.close()
    })
  })

  it('lists and reads files without the model unless the record needs migrating', async () => {
    await withDir(async (dir) => {
      const backend = createRagBackend({ dir, embedTexts })
      await backend.attach('vs_lazy', model, { fileId: 'file-1', fileName: 'm.txt', text: 'Moon.' })
      await backend.close()

      const reopened = createRagBackend({ dir, embedTexts })
      const unresolved = () => Promise.reject(new Error('model resolved'))
      const [file] = await reopened.listFiles('vs_lazy', unresolved)
      assert.equal(file?.fileId, 'file-1')
      assert.equal((await reopened.getFile('vs_lazy', unresolved, 'file-1'))?.fileId, 'file-1')
      assert.equal(await reopened.getFile('vs_lazy', unresolved, 'file-nope'), null)

      const recordPath = path.join(dir, 'stores', 'vs_lazy', 'store.json')
      const record = JSON.parse(await readFile(recordPath, 'utf8')) as {
        fileDetails: Record<string, Record<string, unknown>>
      }
      delete record.fileDetails['file-1']?.['seq']
      await writeFile(recordPath, JSON.stringify(record))
      await assert.rejects(reopened.listFiles('vs_lazy', unresolved), /model resolved/)
      await assert.rejects(
        reopened.listFiles('vs_lazy', lazy({ ...model, revision: 'def456' })),
        EmbeddingModelChangedError
      )
      assert.equal((await reopened.listFiles('vs_lazy', lazy(model)))[0]?.fileId, 'file-1')
      await reopened.close()
    })
  })

  it('lists a file whose attach stopped after RAG stored it but before its count was saved', async () => {
    await withDir(async (dir) => {
      const backend = createRagBackend({ dir, embedTexts })
      await backend.attach('vs_cut', model, { fileId: 'file-1', fileName: 'm.txt', text: 'Moon.' })
      await backend.attach('vs_cut', model, { fileId: 'file-2', fileName: 'o.txt', text: 'Oven.' })
      const before = await backend.listFiles('vs_cut', lazy(model))
      await backend.close()

      const recordPath = path.join(dir, 'stores', 'vs_cut', 'store.json')
      const record = JSON.parse(await readFile(recordPath, 'utf8')) as {
        fileDetails: Record<string, Record<string, unknown>>
      }
      delete record.fileDetails['file-2']?.['chunkCount']
      await writeFile(recordPath, JSON.stringify(record))

      const reopened = createRagBackend({ dir, embedTexts })
      assert.deepEqual(await reopened.listFiles('vs_cut', lazy(model)), before)
      assert.deepEqual(await reopened.getFile('vs_cut', lazy(model), 'file-2'), before[1])
      // Reconciled once; later reads need no model.
      const unresolved = () => Promise.reject(new Error('model resolved'))
      assert.deepEqual(await reopened.listFiles('vs_cut', unresolved), before)
      await reopened.close()
    })
  })

  it('drops a file whose attach stopped before RAG stored it', async () => {
    await withDir(async (dir) => {
      const backend = createRagBackend({ dir, embedTexts })
      await backend.attach('vs_lost', model, { fileId: 'file-1', fileName: 'm.txt', text: 'Moon.' })
      const before = await backend.listFiles('vs_lost', lazy(model))
      await backend.close()

      const recordPath = path.join(dir, 'stores', 'vs_lost', 'store.json')
      const record = JSON.parse(await readFile(recordPath, 'utf8')) as {
        files: Record<string, string>
        fileDetails: Record<string, Record<string, unknown>>
      }
      record.files['file-2'] = 'o.txt'
      record.fileDetails['file-2'] = { createdAt: 1, usageBytes: 5, chunking: null, seq: 2 }
      await writeFile(recordPath, JSON.stringify(record))

      const reopened = createRagBackend({ dir, embedTexts })
      assert.deepEqual(await reopened.listFiles('vs_lost', lazy(model)), before)
      assert.equal(await reopened.getFile('vs_lost', lazy(model), 'file-2'), null)
      const saved = JSON.parse(await readFile(recordPath, 'utf8')) as {
        files: Record<string, string>
        fileDetails: Record<string, unknown>
      }
      assert.deepEqual(Object.keys(saved.files), ['file-1'])
      assert.deepEqual(Object.keys(saved.fileDetails), ['file-1'])
      await reopened.close()
    })
  })

  it('does not list a file whose delete stopped after RAG removed it', async () => {
    await withDir(async (dir) => {
      const backend = createRagBackend({ dir, embedTexts })
      await backend.attach('vs_del', model, { fileId: 'file-1', fileName: 'm.txt', text: 'Moon.' })
      await backend.attach('vs_del', model, { fileId: 'file-2', fileName: 'o.txt', text: 'Oven.' })
      const recordPath = path.join(dir, 'stores', 'vs_del', 'store.json')
      const before = JSON.parse(await readFile(recordPath, 'utf8')) as {
        fileDetails: Record<string, Record<string, unknown>>
      }
      const [kept] = await backend.listFiles('vs_del', lazy(model))
      assert.equal(await backend.deleteFile('vs_del', model, 'file-2'), true)
      await backend.close()

      // The record as written before RAG dropped the file, never updated after.
      delete before.fileDetails['file-2']?.['chunkCount']
      await writeFile(recordPath, JSON.stringify(before))

      const reopened = createRagBackend({ dir, embedTexts })
      assert.equal(await reopened.getFile('vs_del', lazy(model), 'file-2'), null)
      // Repaired once; later reads need no model.
      const unresolved = () => Promise.reject(new Error('model resolved'))
      assert.deepEqual(await reopened.listFiles('vs_del', unresolved), [kept])
      const saved = JSON.parse(await readFile(recordPath, 'utf8')) as {
        files: Record<string, string>
      }
      assert.deepEqual(Object.keys(saved.files), ['file-1'])
      await reopened.close()
    })
  })

  it('keeps a file listed when RAG fails to delete it', async () => {
    await withDir(async (dir) => {
      const backend = createRagBackend({ dir, embedTexts })
      await backend.attach('vs_keep', model, { fileId: 'file-1', fileName: 'm.txt', text: 'Moon.' })
      // RAG refuses this id, so deleting it fails.
      const bad = 'file-\ud800'
      const recordPath = path.join(dir, 'stores', 'vs_keep', 'store.json')
      const record = JSON.parse(await readFile(recordPath, 'utf8')) as {
        files: Record<string, string>
        fileDetails: Record<string, Record<string, unknown>>
      }
      record.files[bad] = 'bad.txt'
      record.fileDetails[bad] = { ...record.fileDetails['file-1'], seq: 2 }
      await writeFile(recordPath, JSON.stringify(record))
      const before = await readFile(recordPath, 'utf8')
      const listed = await backend.listFiles('vs_keep', lazy(model))
      assert.equal(listed.length, 2)

      await assert.rejects(backend.deleteFile('vs_keep', model, bad))
      const unresolved = () => Promise.reject(new Error('model resolved'))
      assert.deepEqual(await backend.listFiles('vs_keep', unresolved), listed)
      assert.deepEqual(JSON.parse(await readFile(recordPath, 'utf8')), JSON.parse(before))
      await backend.close()
    })
  })

  it('rejects searching or deleting files with another embedding model', async () => {
    await withDir(async (dir) => {
      const backend = createRagBackend({ dir, embedTexts })
      await backend.attach('vs_m', model, { fileId: 'file-1', fileName: 'm.txt', text: 'Moon.' })
      const swapped = { ...model, revision: 'def456' }
      await assert.rejects(backend.search('vs_m', swapped, 'moon', 1), EmbeddingModelChangedError)
      await assert.rejects(
        backend.deleteFile('vs_m', swapped, 'file-1'),
        EmbeddingModelChangedError
      )
      await backend.close()
    })
  })

  it('refuses a chunk size the embedding model cannot take before ingesting', async () => {
    await withDir(async (dir) => {
      let embedded = 0
      const counting: EmbedTexts = (modelId, texts) => {
        embedded++
        return embedTexts(modelId, texts)
      }
      const backend = createRagBackend({ dir, embedTexts: counting })
      const small = { ...model, maxInputTokens: 512 }
      const err = await backend
        .attach(
          'vs_fit',
          small,
          { fileId: 'file-1', fileName: 'a.txt', text: 'Moon.' },
          { chunking: { chunkSize: 512, chunkOverlap: 0 } }
        )
        .catch((e: unknown) => e)
      assert.ok(err instanceof ChunkTooLargeError)
      assert.equal(err.chunkSize, 512)
      assert.equal(err.limit, 512)
      assert.match(err.message, /512 tokens/)
      assert.equal(embedded, 0)
      assert.deepEqual(await backend.list(), [])

      // The store's default counts too, and the rag default fits.
      await assert.rejects(
        backend.attach(
          'vs_fit',
          small,
          { fileId: 'file-1', fileName: 'a.txt', text: 'Moon.' },
          { storeChunking: { chunkSize: 800, chunkOverlap: 400 } }
        ),
        ChunkTooLargeError
      )
      const info = await backend.attach('vs_fit', small, {
        fileId: 'file-1',
        fileName: 'a.txt',
        text: 'Moon.'
      })
      assert.deepEqual(info.chunking, DEFAULT_CHUNKING)
      await backend.close()
    })
  })

  it('reports an embedding input over the model limit as a chunk size error', async () => {
    await withDir(async (dir) => {
      const overflow: EmbedTexts = (modelId, texts) =>
        texts[0] === 'dimension probe'
          ? embedTexts(modelId, texts)
          : Promise.reject(
              new Error('embed failed', {
                cause: new Error(
                  'tokenizeInput: context overflow: number of tokens in prompt 0 (530) ' +
                    'exceeds effective context size (512)'
                )
              })
            )
      const backend = createRagBackend({ dir, embedTexts: overflow })
      const err = await backend
        .attach(
          'vs_over',
          model,
          { fileId: 'file-1', fileName: 'a.txt', text: LONG_TEXT },
          { chunking: { chunkSize: 400, chunkOverlap: 0 } }
        )
        .catch((e: unknown) => e)
      assert.ok(err instanceof ChunkTooLargeError, String(err))
      assert.equal(err.chunkSize, 400)
      assert.equal(err.limit, 512)
      assert.deepEqual(await backend.list(), [])
      await backend.close()
    })
  })

  it('keeps vector stores next to the configured model cache', () => {
    assert.equal(
      vectorStoreDirFor('/data/qvac/models'),
      path.join('/data/qvac', 'serve', 'vector-stores')
    )
  })

  it('keeps vector stores under QVAC_HOME_DIR, read when asked, without a model cache', (t) => {
    const previous = process.env['QVAC_HOME_DIR']
    t.after(() => {
      if (previous === undefined) delete process.env['QVAC_HOME_DIR']
      else process.env['QVAC_HOME_DIR'] = previous
    })
    const home = path.join(os.tmpdir(), 'qvac-home')
    process.env['QVAC_HOME_DIR'] = home
    assert.equal(vectorStoreDirFor(undefined), path.join(home, '.qvac', 'serve', 'vector-stores'))
  })
})
