import test from 'brittle'
import env from 'bare-env'
import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import { clearPlugins } from '@/plugins'
import { close } from '@/dispatch'
import { createVectorIndex, loadVectorIndex } from '@/api/vector-index'
import { disposeAllVectorIndexes } from '@/runtime/vector-index-registry'
import { InferenceCancelledError, VectorIndexFailedError } from '@/errors/index'
import { handleVectorIndex } from '@/handlers/vector-index'
import { getRequestRegistry } from '@/runtime/index'
import { registerProviderPlugin } from './fixtures/turbovec-provider'

// Keep the storage-root lock out of the real home, as dispatch.test.ts does.
env['HOME'] = path.join(os.tmpdir(), `qvac-inference-native-test-${os.pid()}`)

// The addon suite owns calibration, staged search, and dimension rules. This
// file only checks that the adapter reads the addon's controls by the names it
// expects and that the handle carries their state through a snapshot. It lives
// apart from vector-index.test.ts so a missing addon fails only this file.
test('vector index: native controls round trip through the adapter', async (t) => {
  const { IdMapIndex } = await import('@qvac/turbovec-ggml')
  clearPlugins()
  registerProviderPlugin('test-native-vector-index', {
    create: (options) => new IdMapIndex(options),
    load: (snapshotPath) => IdMapIndex.load(snapshotPath)
  })
  const snapshotPath = path.join(os.tmpdir(), `qvac-vector-index-native-${os.pid()}.qvi`)
  // Seeded Gaussian rows, so the first add is large enough to calibrate.
  let seed = 42
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return (seed + 1) / 4294967297
  }
  const vectors = Array.from({ length: 1000 }, () =>
    Array.from(
      { length: 32 },
      () => Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random())
    )
  )
  const ids = vectors.map((_row, i) => String(i))
  try {
    const index = await createVectorIndex({ dim: 32, storage: 'turbovec-q4' })
    t.is(index.calibrated, false)
    t.is(index.stagedSearch, false)
    await index.add({ ids, vectors })
    t.is(index.calibrated, true, 'add reports calibration')
    await index.setStagedSearch({ enabled: true })
    t.is(index.stagedSearch, true)
    await index.write({ path: snapshotPath })
    const loaded = await loadVectorIndex({ path: snapshotPath })
    t.is(loaded.storage, 'turbovec-q4')
    t.is(loaded.calibrated, true, 'load reports calibration')
    t.is(loaded.stagedSearch, false, 'load reports the reset setting')

    const generic = await createVectorIndex({ dim: 8, storage: 'q8' })
    try {
      await generic.setStagedSearch({ enabled: true })
      t.fail('generic storage should reject staged search')
    } catch (error) {
      t.ok(error instanceof VectorIndexFailedError, 'the native rejection maps to a coded error')
    }
    t.is(generic.stagedSearch, false)
  } finally {
    fs.rmSync(snapshotPath, { force: true })
    await disposeAllVectorIndexes()
    await close()
    clearPlugins()
  }
})

test('vector index: native IVF settings round trip through the adapter', async (t) => {
  const { IdMapIndex } = await import('@qvac/turbovec-ggml')
  clearPlugins()
  registerProviderPlugin('test-native-vector-index-ivf', {
    create: (options) => new IdMapIndex(options),
    load: (snapshotPath) => IdMapIndex.load(snapshotPath)
  })
  let seed = 7
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296 - 0.5
  }
  const vectors = Array.from({ length: 256 }, () => Array.from({ length: 32 }, random))
  const ids = vectors.map((_row, i) => String(i))
  const queries = [vectors[3]!, vectors[200]!]
  const idsOf = (rows: { id: string }[][]) => rows.map((row) => row.map((hit) => hit.id))
  try {
    for (const storage of ['f32', 'turbovec-q4'] as const) {
      const index = await createVectorIndex({ dim: 32, storage })
      t.is(index.ivf, null, `${storage}: IVF starts off`)
      await index.add({ ids, vectors })
      const full = await index.search({ queries, k: 5 })
      try {
        await index.search({ query: vectors[3]!, k: 5, nProbe: 1 })
        t.fail(`${storage}: nProbe without IVF should reject`)
      } catch (error) {
        t.ok(
          error instanceof VectorIndexFailedError,
          `${storage}: nProbe without IVF is a coded error`
        )
      }

      await index.setIvf({ nLists: 8, nProbe: 8 })
      t.alike(index.ivf, { nLists: 8, nProbe: 8, built: true })
      t.alike(
        idsOf(await index.search({ queries, k: 5 })),
        idsOf(full),
        `${storage}: probing every list matches the full search`
      )
      const [nearest] = await index.search({ query: vectors[3]!, k: 1, nProbe: 2 })
      t.is(nearest?.id, '3', `${storage}: a stored vector finds itself`)

      await index.add({ ids: ['1000'], vectors: [vectors[0]!] })
      t.is(index.ivf?.built, false, `${storage}: an add discards the IVF lists`)
      const [fallback] = await index.search({ query: vectors[3]!, k: 1 })
      t.is(fallback?.id, '3', `${storage}: stale IVF state falls back to the full scan`)

      await index.setIvf({ nLists: 8, nProbe: 8 })
      const [rebuilt] = await index.search({ query: vectors[3]!, k: 1 })
      t.is(rebuilt?.id, '3', `${storage}: search probes the rebuilt lists`)
      await index.dispose()
    }
  } finally {
    await disposeAllVectorIndexes()
    await close()
    clearPlugins()
  }
})

test('vector index: a native filtered search matches the full ranking cut to the allowed ids', async (t) => {
  const { IdMapIndex } = await import('@qvac/turbovec-ggml')
  clearPlugins()
  registerProviderPlugin('test-native-vector-index-filtered', {
    create: (options) => new IdMapIndex(options),
    load: (snapshotPath) => IdMapIndex.load(snapshotPath)
  })
  let seed = 11
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296 - 0.5
  }
  const vectors = Array.from({ length: 256 }, () => Array.from({ length: 32 }, random))
  const ids = vectors.map((_row, i) => String(i))
  // Every seventh entry, plus ids the index does not hold.
  const allowed = ids.filter((_id, i) => i % 7 === 0)
  const allowedIds = [...allowed, '5000', '5001']
  const queries = [vectors[3]!, vectors[200]!]
  const idsOf = (rows: { id: string }[][]) => rows.map((row) => row.map((hit) => hit.id))
  try {
    for (const storage of ['f32', 'turbovec-q4'] as const) {
      const index = await createVectorIndex({ dim: 32, storage })
      await index.add({ ids, vectors })
      const everything = await index.search({ queries, k: vectors.length })
      const expected = everything.map((row) =>
        row.filter((hit) => allowed.includes(hit.id)).slice(0, 5)
      )
      t.alike(
        idsOf(await index.search({ queries, k: 5, allowedIds })),
        idsOf(expected),
        `${storage}: the filtered hits are the allowed head of the full ranking`
      )
      const few = await index.search({ query: vectors[0]!, k: 5, allowedIds: ['0', '7', '7'] })
      t.alike(
        few.map((hit) => hit.id).sort(),
        ['0', '7'],
        `${storage}: fewer allowed entries than k return each entry once, unpadded`
      )
      t.alike(
        await index.search({ query: vectors[0]!, k: 5, allowedIds: [] }),
        [],
        `${storage}: an empty allow-list returns no hits`
      )

      await index.setIvf({ nLists: 8, nProbe: 1 })
      t.alike(
        idsOf(await index.search({ queries, k: 5, allowedIds })),
        idsOf(expected),
        `${storage}: built IVF lists do not narrow a filtered search`
      )
      await index.dispose()
    }
  } finally {
    await disposeAllVectorIndexes()
    await close()
    clearPlugins()
  }
})

// Staged search applies from 32,768 entries at a dimension divisible by 32,
// and it shortlists among the allowed entries too, so only membership is
// asserted here, not the exact hits.
test('vector index: a native filtered search with staged search on stays in the allow-list', async (t) => {
  const { IdMapIndex } = await import('@qvac/turbovec-ggml')
  clearPlugins()
  registerProviderPlugin('test-native-vector-index-filtered-staged', {
    create: (options) => new IdMapIndex(options),
    load: (snapshotPath) => IdMapIndex.load(snapshotPath)
  })
  let seed = 23
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296 - 0.5
  }
  const vectors = Array.from({ length: 32768 }, () => Array.from({ length: 32 }, random))
  const ids = vectors.map((_row, i) => String(i))
  const allowed = ids.filter((_id, i) => i % 3 === 0)
  const allowedSet = new Set(allowed)
  try {
    const index = await createVectorIndex({ dim: 32, storage: 'turbovec-q4' })
    await index.add({ ids, vectors })
    await index.setStagedSearch({ enabled: true })
    t.is(index.stagedSearch, true)
    const rows = await index.search({
      queries: [vectors[3]!, vectors[30000]!],
      k: 20,
      allowedIds: allowed
    })
    for (const [row, hits] of rows.entries()) {
      t.is(hits.length, 20, `row ${row}: k hits`)
      t.ok(
        hits.every((hit) => allowedSet.has(hit.id)),
        `row ${row}: every hit is an allowed id`
      )
    }
    // Staged search may reorder near neighbours, so only require the match, not its rank.
    t.ok(
      rows[0]?.some((hit) => hit.id === '3'),
      'an allowed stored vector finds itself'
    )
    await index.dispose()
  } finally {
    await disposeAllVectorIndexes()
    await close()
    clearPlugins()
  }
})

test('vector index: native IVF builds with fewer entries than lists', async (t) => {
  const { IdMapIndex } = await import('@qvac/turbovec-ggml')
  clearPlugins()
  registerProviderPlugin('test-native-vector-index-ivf-small', {
    create: (options) => new IdMapIndex(options),
    load: (snapshotPath) => IdMapIndex.load(snapshotPath)
  })
  let seed = 11
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296 - 0.5
  }
  const vectors = Array.from({ length: 5 }, () => Array.from({ length: 32 }, random))
  const ids = vectors.map((_row, i) => String(i))
  const idsOf = (rows: { id: string }[]) => rows.map((hit) => hit.id)
  try {
    for (const storage of ['f32', 'turbovec-q4'] as const) {
      const empty = await createVectorIndex({ dim: 32, storage })
      await empty.setIvf({ nLists: 8, nProbe: 2 })
      t.is(empty.ivf?.built, true, `${storage}: an empty index builds`)
      t.alike(
        await empty.search({ queries: [vectors[0]!], k: 3 }),
        [[]],
        `${storage}: searching the empty lists finds nothing`
      )
      await empty.dispose()

      // Native caps the list count at the entry count.
      const index = await createVectorIndex({ dim: 32, storage })
      await index.add({ ids, vectors })
      const full = await index.search({ query: vectors[2]!, k: 10 })
      await index.setIvf({ nLists: 8, nProbe: 8 })
      t.is(index.ivf?.built, true, `${storage}: more lists than entries builds`)
      t.alike(
        idsOf(await index.search({ query: vectors[2]!, k: 10 })),
        idsOf(full),
        `${storage}: probing every list returns every entry`
      )
      await index.dispose()
    }
  } finally {
    await disposeAllVectorIndexes()
    await close()
    clearPlugins()
  }
})

test('vector index: a native search cancelled while it runs rejects at once', async (t) => {
  const { IdMapIndex } = await import('@qvac/turbovec-ggml')
  clearPlugins()
  registerProviderPlugin('test-native-vector-index-cancel-search', {
    create: (options) => new IdMapIndex(options),
    load: (snapshotPath) => IdMapIndex.load(snapshotPath)
  })
  let seed = 13
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296 - 0.5
  }
  // Large enough that the search is still running when the cancel lands.
  const vectors = Array.from({ length: 8192 }, () => Array.from({ length: 32 }, random))
  const ids = vectors.map((_row, i) => String(i))
  const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve))
  try {
    const index = await createVectorIndex({ dim: 32, storage: 'f32' })
    await index.add({ ids, vectors })
    // Run the warm-up now, so the cancel below lands on the search itself.
    await index.search({ query: vectors[0]!, k: 1 })
    const requestId = 'vi-native-cancel-search'
    const order: string[] = []
    const searching = handleVectorIndex({
      type: 'vectorIndex',
      operation: 'search',
      indexId: index.indexId,
      queries: vectors.slice(0, 2048),
      k: 10,
      requestId
    }).then(
      () => order.push('search'),
      (error: unknown) => {
        order.push('cancel')
        return error
      }
    )
    // Once registered, one more turn lets the search reach the addon. A search
    // that already finished fails the cancel check below.
    while (getRequestRegistry().get(requestId) === null && order.length === 0) await nextTurn()
    await nextTurn()
    t.is(getRequestRegistry().cancel({ requestId }), 1, 'the search is running and cancellable')
    const next = index.search({ query: vectors[3]!, k: 1 }).then((rows) => {
      order.push('next')
      return rows
    })
    t.ok((await searching) instanceof InferenceCancelledError, 'the search reports the cancel')
    const [nearest] = await next
    t.alike(order, ['cancel', 'next'], 'the cancel settles before the native search ends')
    t.is(nearest?.id, '3', 'the next search still answers')
  } finally {
    await disposeAllVectorIndexes()
    await close()
    clearPlugins()
  }
})

test('vector index: a native IVF build cancelled while it runs finishes', async (t) => {
  const { IdMapIndex } = await import('@qvac/turbovec-ggml')
  clearPlugins()
  registerProviderPlugin('test-native-vector-index-cancel-build', {
    create: (options) => new IdMapIndex(options),
    load: (snapshotPath) => IdMapIndex.load(snapshotPath)
  })
  let seed = 17
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296 - 0.5
  }
  // Large enough that the build is still running when the cancel lands.
  const vectors = Array.from({ length: 8192 }, () => Array.from({ length: 32 }, random))
  const ids = vectors.map((_row, i) => String(i))
  const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve))
  try {
    const index = await createVectorIndex({ dim: 32, storage: 'f32' })
    await index.add({ ids, vectors })
    const requestId = 'vi-native-cancel-build'
    let settled = false
    const building = handleVectorIndex({
      type: 'vectorIndex',
      operation: 'setIvf',
      indexId: index.indexId,
      ivf: { nLists: 64, nProbe: 64, nIter: 20 },
      requestId
    }).finally(() => {
      settled = true
    })
    while (getRequestRegistry().get(requestId) === null && !settled) await nextTurn()
    await nextTurn()
    t.is(getRequestRegistry().cancel({ requestId }), 1, 'the build is running and cancellable')
    const response = await building
    t.alike(
      response.operation === 'setIvf' && response.ivf,
      { nLists: 64, nProbe: 64, nIter: 20, built: true },
      'the build reports the lists it built'
    )
    const [probed] = await index.search({ query: vectors[3]!, k: 1, nProbe: 64 })
    t.is(probed?.id, '3', 'search probes the lists the cancelled call built')
  } finally {
    await disposeAllVectorIndexes()
    await close()
    clearPlugins()
  }
})

test('vector index: native threads, storage, sync and fast write round trip', async (t) => {
  const { IdMapIndex } = await import('@qvac/turbovec-ggml')
  clearPlugins()
  // Keep the native indexes so the test can read back the thread count the
  // handle does not report.
  const opened: InstanceType<typeof IdMapIndex>[] = []
  registerProviderPlugin('test-native-vector-index-snapshots', {
    create: (options) => {
      const index = new IdMapIndex(options)
      opened.push(index)
      return index
    },
    load: async (snapshotPath) => {
      const index = await IdMapIndex.load(snapshotPath)
      opened.push(index)
      return index
    }
  })
  const directory = path.join(os.tmpdir(), `qvac-vector-index-native-sync-${os.pid()}`)
  const syncPath = path.join(directory, 'synced.tvim')
  const fastPath = path.join(directory, 'fast.tvim')
  const vector = new Array(8).fill(0.5)
  try {
    const threaded = await createVectorIndex({ dim: 8, storage: 'turbovec-q3', threads: 8 })
    t.is(opened[0]?.threads, 8, 'create applies the thread count')
    await threaded.add({ ids: ['1', '2'], vectors: [vector, vector] })
    await threaded.sync({ path: syncPath })
    const fullSync = fs.statSync(syncPath)
    await threaded.remove({ ids: ['1'] })
    await threaded.sync({ path: syncPath })
    // A whole-file save replaces the file; a sync of only the changes
    // updates it in place.
    t.is(fs.statSync(syncPath).ino, fullSync.ino, 'the second sync updates the file in place')
    await threaded.write({ path: fastPath, durability: 'fast' })

    const fromSync = await loadVectorIndex({ path: syncPath, threads: 4 })
    t.is(opened[1]?.threads, 4, 'load applies the thread count')
    t.is(fromSync.storage, 'turbovec-q3', 'load reads the storage from the snapshot')
    t.alike(await fromSync.contains({ ids: ['1', '2'] }), [false, true])
    const fromFast = await loadVectorIndex({ path: fastPath })
    t.is(fromFast.length, 1)

    const generic = await createVectorIndex({ dim: 8, storage: 'q4' })
    await generic.add({ ids: ['1'], vectors: [new Array(8).fill(0.5)] })
    const genericPath = path.join(directory, 'generic.qvi')
    await generic.write({ path: genericPath })
    const reloadedGeneric = await loadVectorIndex({ path: genericPath })
    t.is(reloadedGeneric.storage, 'q4', 'a generic 4-bit snapshot reports q4')
    for (const [label, action] of [
      ['fast write', () => generic.write({ path: genericPath, durability: 'fast' })],
      ['sync', () => generic.sync({ path: path.join(directory, 'generic.tvim') })]
    ] as const) {
      try {
        await action()
        t.fail(`generic storage should reject ${label}`)
      } catch (error) {
        t.ok(error instanceof VectorIndexFailedError, `generic ${label} maps to a coded error`)
      }
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
    await disposeAllVectorIndexes()
    await close()
    clearPlugins()
  }
})
