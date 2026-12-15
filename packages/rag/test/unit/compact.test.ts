import test from 'brittle'
import tmp from 'test-tmp'
import fs from 'bare-fs'
import Corestore from 'corestore'

import { createRag } from '../../src/index.js'
import { ERR_CODES } from '../../src/errors.js'
import { SPACE, doc, openRag, rejectsWithCode, settles, type Test } from './helpers.js'
import type { Corestore as Store } from '../../src/db/db-types.js'
import type { EmbeddedDocumentInput, Rag } from '../../src/types.js'

const DOCUMENTS = 8
const CHUNKS = 12

interface Blocks {
  length: number
  has(index: number): Promise<boolean>
  close(): Promise<void>
}

// The blocks of the RAG's core still in storage.
async function heldBlocks(store: Store): Promise<number> {
  const core = store.get({ name: 'qvac-rag' }) as unknown as Blocks & { ready(): Promise<void> }
  await core.ready()
  let held = 0
  for (let index = 0; index < core.length; index++) {
    if (await core.has(index)) held++
  }
  await core.close()
  return held
}

function version(id: number, round: number, spaceId: string): EmbeddedDocumentInput {
  return doc(
    `doc-${id}`,
    spaceId,
    Array.from({ length: CHUNKS }, (_, chunk): [string, number[]] => [
      `document ${id} chunk ${chunk} round ${round}`,
      [1, (id + 1) / DOCUMENTS, (chunk + round) / (CHUNKS + round)]
    ])
  )
}

// Replaces every document `rounds` times, then deletes two of them.
async function churn(rag: Rag, spaceId: string, rounds: number): Promise<void> {
  for (let round = 0; round <= rounds; round++) {
    for (let id = 0; id < DOCUMENTS; id++) {
      await rag.ingest({ namespace: 'ns', documents: [version(id, round, spaceId)] })
    }
  }
  await rag.deleteDocuments({ namespace: 'ns', documentIds: ['doc-0', 'doc-5'] })
}

// Everything a caller can read back, so a compaction can be checked as "nothing changed".
async function contents(rag: Rag, spaceId: string) {
  const listed = await rag.listDocuments({ namespace: 'ns' })
  const documents = []
  for (const { documentId } of listed.documents) {
    const page = await rag.readDocument({ namespace: 'ns', documentId, limit: 1024 })
    documents.push({
      documentId,
      generation: page.generation,
      chunks: page.chunks.map((chunk) => chunk.content)
    })
  }
  const hits = await rag.search({
    scope: { namespace: 'ns' },
    vector: [1, 0.5, 0.5],
    spaceId,
    k: 10
  })
  return {
    documents,
    hits: hits.map((hit) => [hit.documentId, hit.ordinal, hit.score]),
    namespaces: await rag.listNamespaces()
  }
}

async function collect(source: AsyncIterable<Uint8Array>): Promise<Uint8Array[]> {
  const frames: Uint8Array[] = []
  for await (const frame of source) frames.push(frame)
  return frames
}

async function* replay(frames: Uint8Array[]): AsyncGenerator<Uint8Array> {
  yield* frames
}

async function openStore(t: Test): Promise<Store & { close(): Promise<void> }> {
  const store = new Corestore(await tmp(t))
  t.teardown(() => store.close(), { order: 1 })
  return store
}

test('compact frees the blocks of replaced and deleted documents and changes no row', async (t) => {
  const store = await openStore(t)
  const rag = createRag({ corestore: store })
  await rag.ready()
  const { spaceId } = await rag.createNamespace({ name: 'ns', space: SPACE })
  await churn(rag, spaceId, 6)
  const before = await contents(rag, spaceId)
  const heldBefore = await heldBlocks(store)

  await rag.compact()

  const heldAfter = await heldBlocks(store)
  t.ok(heldAfter * 3 < heldBefore, `most blocks were freed: ${heldBefore} to ${heldAfter}`)
  t.alike(await contents(rag, spaceId), before, 'reads and search are unchanged')

  await rag.close()
  const reopened = createRag({ corestore: store })
  await reopened.ready()
  t.teardown(() => reopened.close())
  t.alike(await contents(reopened, spaceId), before, 'and unchanged after a reopen')
})

function sizeOf(path: string): number {
  let total = 0
  for (const entry of fs.readdirSync(path) as string[]) {
    const stat = fs.statSync(`${path}/${entry}`)
    total += stat.isDirectory() ? sizeOf(`${path}/${entry}`) : stat.size
  }
  return total
}

// Reopening flushes RocksDB's write-ahead log into its files.
async function settledSize(dir: string): Promise<number> {
  const store = new Corestore(dir)
  await store.ready()
  await store.close()
  return sizeOf(dir)
}

async function session(dir: string, run: (rag: Rag) => Promise<void>): Promise<void> {
  const store = new Corestore(dir)
  const rag = createRag({ corestore: store })
  await rag.ready()
  await run(rag)
  await rag.close()
  await store.close()
}

function large(id: number, round: number, spaceId: string): EmbeddedDocumentInput {
  return doc(
    `doc-${id}`,
    spaceId,
    Array.from({ length: CHUNKS }, (_, chunk): [string, number[]] => [
      `document ${id} chunk ${chunk} round ${round} `.padEnd(8192, 'lorem ipsum '),
      [1, id / DOCUMENTS, chunk / CHUNKS]
    ])
  )
}

test('the disk space of a storage compaction returns when the RAG closes', async (t) => {
  const dir = await tmp(t)
  let spaceId = ''
  const write = async (rag: Rag, round: number) => {
    for (let id = 0; id < DOCUMENTS; id++) {
      await rag.ingest({ namespace: 'ns', documents: [large(id, round, spaceId)] })
    }
  }
  await session(dir, async (rag) => {
    spaceId = (await rag.createNamespace({ name: 'ns', space: SPACE })).spaceId
    await write(rag, 0)
  })
  const live = await settledSize(dir)
  await session(dir, async (rag) => {
    for (let round = 1; round <= 8; round++) await write(rag, round)
  })
  const replaced = await settledSize(dir)
  t.ok(replaced > live * 4, `replacing grew the store: ${live} to ${replaced} bytes`)

  await session(dir, (rag) => rag.compact({ storage: true }))

  const compacted = await settledSize(dir)
  t.ok(compacted < live * 2, `compacting returned it: ${compacted} bytes`)
  await session(dir, async (rag) => {
    const page = await rag.readDocument({ namespace: 'ns', documentId: 'doc-3', limit: 1024 })
    t.is(page.chunks.length, CHUNKS)
    t.ok(page.chunks[0]?.content.startsWith('document 3 chunk 0 round 8 '))
  })
})

test('the storage is compacted on close only when a compaction asked for it', async (t) => {
  const store = await openStore(t)
  const ranges: unknown[][] = []
  const corestore = {
    storage: {
      db: {
        closed: false,
        compactRange: (...range: unknown[]) => {
          ranges.push(range)
          return Promise.resolve()
        }
      }
    },
    ready: () => store.ready(),
    get: (options: { name: string }) => store.get(options)
  }
  const plain = createRag({ corestore })
  await plain.ready()
  await plain.compact()
  await plain.compact({})
  await plain.compact({ storage: false })
  await plain.close()
  t.is(ranges.length, 0, 'left alone by default')

  const asked = createRag({ corestore })
  await asked.ready()
  await asked.compact({ storage: true })
  await asked.compact()
  t.is(ranges.length, 0, 'not while the RAG is open')
  await asked.close()
  t.is(ranges.length, 1, 'compacted once on close')
})

test('a storage compaction that fails rejects the close and leaves the store usable', async (t) => {
  const store = await openStore(t)
  let fail = true
  const corestore = {
    storage: {
      db: {
        closed: false,
        compactRange: () => (fail ? Promise.reject(new Error('disk full')) : Promise.resolve())
      }
    },
    ready: () => store.ready(),
    get: (options: { name: string }) => store.get(options)
  }
  const rag = createRag({ corestore })
  await rag.ready()
  const { spaceId } = await rag.createNamespace({ name: 'ns', space: SPACE })
  await churn(rag, spaceId, 2)
  const before = await contents(rag, spaceId)
  await rag.compact({ storage: true })

  await rejectsWithCode(t, () => rag.close(), ERR_CODES.DB_OPERATION_FAILED, 'close')

  fail = false
  const reopened = createRag({ corestore })
  await reopened.ready()
  t.alike(await contents(reopened, spaceId), before)
  await reopened.compact({ storage: true })
  await settles(reopened.close(), 'the next close')
})

test('a compaction flushes the storage, and a flush that fails does not fail it', async (t) => {
  const store = await openStore(t)
  let flushes = 0
  const corestore = {
    storage: {
      db: {
        closed: false,
        compactRange: () => Promise.resolve(),
        flush: () => (++flushes === 1 ? Promise.resolve() : Promise.reject(new Error('disk full')))
      }
    },
    ready: () => store.ready(),
    get: (options: { name: string }) => store.get(options)
  }
  const rag = createRag({ corestore })
  await rag.ready()
  t.teardown(() => rag.close(), { order: -1 })
  const { spaceId } = await rag.createNamespace({ name: 'ns', space: SPACE })
  await churn(rag, spaceId, 2)

  await rag.compact()
  t.is(flushes, 1, 'flushed after the pass')
  await rag.compact()
  t.is(flushes, 2, 'and a failed flush is not an error')
})

test('compact rejects options it does not know', async (t) => {
  const { rag } = await openRag(t, [])
  await rejectsWithCode(
    t,
    () => rag.compact({ storage: 'yes' } as never),
    ERR_CODES.INVALID_INPUT,
    'storage that is not a boolean'
  )
  await rejectsWithCode(
    t,
    () => rag.compact({ range: 1 } as never),
    ERR_CODES.INVALID_INPUT,
    'unknown option'
  )
})

test('a store without a compactable storage still compacts', async (t) => {
  const store = await openStore(t)
  const wrapper = {
    ready: () => store.ready(),
    get: (options: { name: string }) => store.get(options)
  }
  const rag = createRag({ corestore: wrapper })
  await rag.ready()
  const { spaceId } = await rag.createNamespace({ name: 'ns', space: SPACE })
  await churn(rag, spaceId, 3)
  const before = await contents(rag, spaceId)
  const held = await heldBlocks(store)

  await rag.compact()
  await settles(rag.close(), 'close')

  t.ok((await heldBlocks(store)) < held, 'the blocks were cleared')
  const reopened = createRag({ corestore: store })
  await reopened.ready()
  t.teardown(() => reopened.close())
  t.alike(await contents(reopened, spaceId), before)
})

test('the disk space returns when the last RAG to close came through a wrapper', async (t) => {
  const dir = await tmp(t)
  let spaceId = ''
  await session(dir, async (rag) => {
    spaceId = (await rag.createNamespace({ name: 'ns', space: SPACE })).spaceId
    for (let id = 0; id < DOCUMENTS; id++) {
      await rag.ingest({ namespace: 'ns', documents: [large(id, 0, spaceId)] })
    }
  })
  const live = await settledSize(dir)

  const store = new Corestore(dir)
  const rag = createRag({ corestore: store })
  const wrapped = createRag({
    corestore: {
      ready: () => store.ready(),
      get: (options: { name: string }) => store.get(options)
    }
  })
  await rag.ready()
  await wrapped.ready()
  for (let round = 1; round <= 8; round++) {
    for (let id = 0; id < DOCUMENTS; id++) {
      await rag.ingest({ namespace: 'ns', documents: [large(id, round, spaceId)] })
    }
  }
  await rag.compact({ storage: true })
  await rag.close()
  await wrapped.close()
  await store.close()

  const compacted = await settledSize(dir)
  t.ok(compacted < live * 2, `compacting returned it: ${live} live, ${compacted} bytes after`)
})

test('compact leaves a store with nothing to free as it was', async (t) => {
  const { rag, store, spaceId } = await openRag(t)
  for (let id = 0; id < DOCUMENTS; id++) {
    await rag.ingest({ namespace: 'ns', documents: [version(id, 0, spaceId)] })
  }
  await rag.compact()
  const before = await contents(rag, spaceId)
  const held = await heldBlocks(store)

  await rag.compact()

  t.is(await heldBlocks(store), held, 'a second pass frees nothing')
  t.alike(await contents(rag, spaceId), before)
})

test('compact on an empty store resolves', async (t) => {
  const { rag } = await openRag(t, [])
  await rag.compact()
  t.alike(await rag.listNamespaces(), [])
})

test('a compacted store takes writes, deletes and a second compaction', async (t) => {
  const { rag, store, spaceId } = await openRag(t)
  await churn(rag, spaceId, 3)
  await rag.compact()

  await rag.ingest({ namespace: 'ns', documents: [version(1, 9, spaceId), version(0, 9, spaceId)] })
  await rag.deleteDocuments({ namespace: 'ns', documentIds: ['doc-2'] })
  const before = await contents(rag, spaceId)
  t.is(before.documents.length, DOCUMENTS - 2, 'doc-0 is back, doc-2 and doc-5 are gone')
  t.is(
    before.documents.find((entry) => entry.documentId === 'doc-1')?.chunks[0],
    'document 1 chunk 0 round 9'
  )
  const held = await heldBlocks(store)

  await rag.compact()

  t.ok((await heldBlocks(store)) < held, 'the rows those writes replaced were freed')
  t.alike(await contents(rag, spaceId), before)
})

test('a compacted namespace exports and imports whole', async (t) => {
  const { rag, spaceId } = await openRag(t)
  await churn(rag, spaceId, 3)
  await rag.compact()
  const frames = await collect(rag.exportNamespace({ namespace: 'ns' }))

  const target = await openRag(t, [])
  const result = await target.rag.importNamespace({ namespace: 'ns', source: replay(frames) })

  t.is(result.documents.filter((entry) => entry.status === 'created').length, DOCUMENTS - 2)
  const source = await contents(rag, spaceId)
  const imported = await contents(target.rag, spaceId)
  t.alike(imported.documents, source.documents)
  t.alike(imported.hits, source.hits)
})

test('writes started during a compaction commit after it', async (t) => {
  const { rag, spaceId } = await openRag(t)
  await churn(rag, spaceId, 4)

  const compacting = rag.compact()
  const writes = [
    rag.ingest({ namespace: 'ns', documents: [version(3, 20, spaceId)] }),
    rag.deleteDocuments({ namespace: 'ns', documentIds: ['doc-4'] }),
    rag.ingest({ namespace: 'ns', documents: [version(0, 20, spaceId)] })
  ]
  await settles(Promise.all([compacting, ...writes]), 'compact with writes')

  const after = await contents(rag, spaceId)
  t.alike(
    after.documents.map((entry) => entry.documentId),
    ['doc-0', 'doc-1', 'doc-2', 'doc-3', 'doc-6', 'doc-7']
  )
  t.is(after.documents[3]?.chunks[0], 'document 3 chunk 0 round 20')
  await rag.compact()
  t.alike(await contents(rag, spaceId), after, 'a pass after them loses nothing')
})

test('an export opened before a compaction still reads its snapshot', async (t) => {
  const { rag, spaceId } = await openRag(t)
  await churn(rag, spaceId, 2)
  const expected = await collect(rag.exportNamespace({ namespace: 'ns' }))

  const frames = rag.exportNamespace({ namespace: 'ns' })[Symbol.asyncIterator]()
  const first = await frames.next()
  // Everything the export has not read yet is replaced, then freed.
  for (let id = 1; id < DOCUMENTS; id++) {
    if (id !== 5) await rag.ingest({ namespace: 'ns', documents: [version(id, 30, spaceId)] })
  }
  await rag.compact()

  const read: Uint8Array[] = [first.value as Uint8Array]
  await settles(
    (async () => {
      for (let next = await frames.next(); !next.done; next = await frames.next()) {
        read.push(next.value)
      }
    })(),
    'the export'
  )
  t.alike(read, expected, 'the frames are those of the snapshot it opened on')
})

test('searches run while a compaction does', async (t) => {
  const { rag, spaceId } = await openRag(t)
  await churn(rag, spaceId, 4)
  const before = await contents(rag, spaceId)

  const compacting = rag.compact()
  const during = await contents(rag, spaceId)
  await settles(compacting, 'compact')

  t.alike(during, before)
})

test('a search that writes an index snapshot does not wait for a compaction', async (t) => {
  const store = await openStore(t)
  // Holds the compaction at its first cleared block until the search is back.
  let reached = (): void => {}
  let release = (): void => {}
  const clearing = new Promise<void>((resolve) => (reached = resolve))
  const held = new Promise<void>((resolve) => (release = resolve))
  const corestore = {
    ready: () => store.ready(),
    get: (options: { name: string }) => {
      const core = store.get(options) as ReturnType<typeof store.get> & {
        clear(...range: unknown[]): Promise<unknown>
      }
      const clear = core.clear.bind(core)
      core.clear = async (...range) => {
        reached()
        await held
        return clear(...range)
      }
      return core
    }
  }
  const rag = createRag({
    corestore,
    index: { dir: await tmp(t), snapshotEvery: 1 }
  })
  await rag.ready()
  t.teardown(() => rag.close(), { order: -1 })
  const { spaceId } = await rag.createNamespace({ name: 'ns', space: SPACE })
  await churn(rag, spaceId, 3)

  const compacting = rag.compact()
  try {
    await settles(clearing, 'the compaction reaching its first block')
    await settles(
      rag.search({ scope: { namespace: 'ns' }, vector: [1, 0.5, 0.5], spaceId, k: 3 }),
      'the search'
    )
  } finally {
    release()
  }
  await compacting
  const status = await rag.indexStatus({ namespace: 'ns' })
  t.is(status.mode === 'index' && status.snapshot, 'ok', 'and wrote its snapshot')
})

test('a compaction clears blocks in runs, across the gaps an earlier one left', async (t) => {
  const store = await openStore(t)
  let calls = 0
  let blocks = 0
  const corestore = {
    ready: () => store.ready(),
    get: (options: { name: string }) => {
      const core = store.get(options) as ReturnType<typeof store.get> & {
        clear(start: number, end?: number): Promise<unknown>
      }
      const clear = core.clear.bind(core)
      core.clear = (start, end = start + 1) => {
        calls++
        blocks += end - start
        return clear(start, end)
      }
      return core
    }
  }
  const rag = createRag({ corestore })
  await rag.ready()
  t.teardown(() => rag.close(), { order: -1 })
  const { spaceId } = await rag.createNamespace({ name: 'ns', space: SPACE })

  await churn(rag, spaceId, 6)
  await rag.compact()
  t.ok(calls * 4 < blocks, `first pass: ${blocks} blocks in ${calls} clears`)

  // What this pass frees lies between the blocks the first one cleared.
  calls = blocks = 0
  await churn(rag, spaceId, 1)
  const before = await contents(rag, spaceId)
  await rag.compact()
  t.ok(calls * 4 < blocks, `second pass: ${blocks} blocks in ${calls} clears`)
  t.alike(await contents(rag, spaceId), before)
})

test('two RAGs on one store share a compaction', async (t) => {
  const { rag, store, spaceId } = await openRag(t)
  const other = createRag({ corestore: store })
  await other.ready()
  t.teardown(() => other.close(), { order: -1 })
  await churn(rag, spaceId, 3)
  const before = await contents(rag, spaceId)

  await settles(Promise.all([rag.compact(), other.compact()]), 'both compactions')

  t.alike(await contents(other, spaceId), before)
})

test('compact needs an open RAG', async (t) => {
  const store = await openStore(t)
  const rag = createRag({ corestore: store })
  await rejectsWithCode(t, () => rag.compact(), ERR_CODES.NOT_READY, 'before ready()')
  await rag.ready()
  await rag.close()
  await rejectsWithCode(t, () => rag.compact(), ERR_CODES.NOT_READY, 'after close()')
})

test('close waits for a running compaction', async (t) => {
  const store = await openStore(t)
  const rag = createRag({ corestore: store })
  await rag.ready()
  const { spaceId } = await rag.createNamespace({ name: 'ns', space: SPACE })
  await churn(rag, spaceId, 3)

  const compacting = rag.compact()
  await settles(rag.close(), 'close')
  await compacting

  const reopened = createRag({ corestore: store })
  await reopened.ready()
  t.teardown(() => reopened.close())
  t.is((await contents(reopened, spaceId)).documents.length, DOCUMENTS - 2)
})

test('compact on a store the host closed fails with DB_OPERATION_FAILED', async (t) => {
  const store = new Corestore(await tmp(t))
  const rag = createRag({ corestore: store })
  await rag.ready()
  await store.close()

  await rejectsWithCode(
    t,
    settles(rag.compact(), 'compact'),
    ERR_CODES.DB_OPERATION_FAILED,
    'closed store'
  )
  await settles(rag.close(), 'close')
})

test('close settles when the host closed a compacted store first', async (t) => {
  const store = new Corestore(await tmp(t))
  const rag = createRag({ corestore: store })
  await rag.ready()
  const { spaceId } = await rag.createNamespace({ name: 'ns', space: SPACE })
  await churn(rag, spaceId, 2)
  await rag.compact({ storage: true })
  await store.close()

  await settles(rag.close(), 'close')
  t.pass('close settled')
})
