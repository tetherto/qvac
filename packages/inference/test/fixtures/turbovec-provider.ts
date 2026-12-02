// In-memory TurboVec index provider fixture. Tests exercise the TurboVec
// adapter path without a native addon; `calls` records provider usage so
// tests can assert the native index is actually consulted.
import fs from 'bare-fs'
import { z } from 'zod'
import type {
  TurboVecCallOptions,
  TurboVecIndexProvider,
  TurboVecIndexSearchResult as SearchResult,
  TurboVecWriteOptions
} from '@/plugins/turbovec-index'
import type { VectorIndexStorage } from '@/schemas/index'
import { registerPlugin } from '@/plugins'
import type { IndexWithControls } from '@/plugins/turbovec-backend'

type FakeIndex = IndexWithControls

/**
 * With `ivf: true`, `searchIvf` throws on stale lists as the native index
 * does, so tests catch an adapter that probes them. With `filtered: true` the
 * index has `searchFiltered`, which returns only the allowed entries it holds,
 * each once, as the native index does. Index methods return
 * promises as `@qvac/turbovec-ggml` does; `sync: true` returns values
 * directly, as another provider may. `threadsAndSnapshotSync: true` adds the
 * `setThreads()` and `sync()` calls of `@qvac/turbovec-ggml` 0.9. A loaded
 * index reports a bit width of 8, and also `loadStorage` when it is set.
 */
export function observableIndexProvider({
  ivf = false,
  filtered = false,
  sync = false,
  threadsAndSnapshotSync = false,
  loadStorage
}: {
  ivf?: boolean
  filtered?: boolean
  sync?: boolean
  threadsAndSnapshotSync?: boolean
  loadStorage?: VectorIndexStorage
} = {}) {
  const calls = {
    create: 0,
    load: 0,
    addWithIds: 0,
    search: 0,
    remove: 0,
    contains: 0,
    prepare: 0,
    write: 0,
    dispose: 0,
    buildIvf: 0,
    searchIvf: 0,
    searchFiltered: 0,
    setThreads: 0,
    sync: 0
  }

  // Arguments the provider received, in call order.
  const received = {
    create: [] as { dim: number; storage: string; threads?: number }[],
    write: [] as { path: string; options: TurboVecWriteOptions | undefined }[],
    setThreads: [] as number[],
    sync: [] as string[]
  }

  // The allow-list the last `searchFiltered` call received.
  const lastFilter: { allowedIds: BigUint64Array | null } = { allowedIds: null }

  const lastIvfArgs: { nLists?: number; nIter?: number | undefined; nProbe?: number } = {}

  // Forced native failures, one switch per backend call. A test flips one to
  // assert what the registry does when that call throws; success-path
  // assertions cannot tell a correct ordering from an inverted one.
  const failures = {
    create: false,
    load: false,
    addWithIds: false,
    search: false,
    contains: false,
    remove: false,
    prepare: false,
    write: false,
    dispose: false,
    buildIvf: false,
    searchFiltered: false,
    setThreads: false,
    sync: false
  }

  // `remove` is the one batched call, so its switch names a single id rather
  // than the whole batch; that is what exposes partial application.
  const failRemoveId: { id: bigint | null } = { id: null }

  // Promises a call waits on before it returns, so a test can act while the
  // native call is in flight. Methods on an open index only wait on gates
  // when the index is async.
  const gates: {
    create: (() => Promise<void>) | null
    load: (() => Promise<void>) | null
    search: ((options?: TurboVecCallOptions) => Promise<void>) | null
    prepare: ((options?: TurboVecCallOptions) => Promise<void>) | null
    remove: ((id: bigint) => Promise<void>) | null
    buildIvf: (() => Promise<void>) | null
  } = {
    create: null,
    load: null,
    search: null,
    prepare: null,
    remove: null,
    buildIvf: null
  }

  function fail(call: string): never {
    throw new Error(`native ${call} failed`)
  }

  function createIndex(
    dim: number,
    loaded?: { bitWidth: number; storage: VectorIndexStorage | undefined }
  ): FakeIndex {
    const indexIds: bigint[] = []
    let ivfBuilt = false
    let disposed = false
    const index: FakeIndex = {
      // The native getters throw once the index is disposed.
      get length() {
        if (disposed) throw new Error('IdMapIndex has been disposed')
        return indexIds.length
      },
      dim,
      ...(loaded && { bitWidth: loaded.bitWidth }),
      ...(loaded?.storage !== undefined && { storage: loaded.storage }),
      addWithIds(_vectors, ids) {
        calls.addWithIds++
        if (failures.addWithIds) fail('addWithIds')
        for (const id of ids) {
          if (indexIds.includes(id)) throw new Error(`duplicate id ${id}`)
        }
        for (const id of ids) indexIds.push(id)
        ivfBuilt = false
      },
      search(queries, k) {
        calls.search++
        if (failures.search) fail('search')
        return paddedRows(queries, k)
      },
      contains(id) {
        calls.contains++
        if (failures.contains) fail('contains')
        return indexIds.includes(id)
      },
      remove(id) {
        calls.remove++
        if (failures.remove || failRemoveId.id === id) fail('remove')
        const index = indexIds.indexOf(id)
        if (index === -1) return false
        indexIds.splice(index, 1)
        ivfBuilt = false
        return true
      },
      prepare() {
        calls.prepare++
        if (failures.prepare) fail('prepare')
      },
      write(snapshotPath, options) {
        calls.write++
        received.write.push({ path: snapshotPath, options })
        if (disposed) throw new Error('IdMapIndex has been disposed')
        if (failures.write) fail('write')
        fs.writeFileSync(snapshotPath, 'test index\n')
      },
      dispose() {
        calls.dispose++
        if (failures.dispose) throw new Error('native dispose failed')
        disposed = true
      }
    }

    // Pads short rows with UINT64_MAX and a very negative score, as the
    // native index does.
    function paddedRows(queries: Float32Array, k: number, from = indexIds): SearchResult {
      const m = queries.length / dim
      const ids = from.slice(0, k)
      const paddedIds = new BigUint64Array(m * k).fill(0xffffffffffffffffn)
      const scores = new Float32Array(m * k).fill(-3.4e38)
      for (let row = 0; row < m; row++) {
        paddedIds.set(ids, row * k)
        scores.fill(1, row * k, row * k + ids.length)
      }
      return { scores, ids: paddedIds, m, k }
    }

    if (ivf) {
      index.buildIvf = (nLists, nIter) => {
        calls.buildIvf++
        if (failures.buildIvf) fail('buildIvf')
        lastIvfArgs.nLists = nLists
        lastIvfArgs.nIter = nIter
        ivfBuilt = true
      }
      index.searchIvf = (queries, k, nProbe) => {
        calls.searchIvf++
        lastIvfArgs.nProbe = nProbe
        if (!ivfBuilt) throw new Error('InvalidArgument')
        return paddedRows(queries, k)
      }
    }
    if (filtered) {
      index.searchFiltered = (queries, k, allowedIds) => {
        calls.searchFiltered++
        if (failures.searchFiltered) fail('searchFiltered')
        lastFilter.allowedIds = allowedIds
        const allowed = new Set(allowedIds)
        return paddedRows(
          queries,
          k,
          indexIds.filter((id) => allowed.has(id))
        )
      }
    }
    if (threadsAndSnapshotSync) {
      index.setThreads = (threads) => {
        calls.setThreads++
        received.setThreads.push(threads)
        if (failures.setThreads) fail('setThreads')
      }
      index.sync = (snapshotPath) => {
        calls.sync++
        received.sync.push(snapshotPath)
        if (disposed) throw new Error('IdMapIndex has been disposed')
        if (failures.sync) fail('sync')
        fs.writeFileSync(snapshotPath, 'test index\n')
      }
    }
    if (sync) return index
    const asyncIndex = asAsync(index)
    const search = asyncIndex.search
    asyncIndex.search = async (queries, k, options) => {
      if (gates.search) await gates.search(options)
      return search(queries, k)
    }
    // A filtered search waits on the same gate as a plain one.
    const searchFiltered = asyncIndex.searchFiltered
    if (searchFiltered) {
      asyncIndex.searchFiltered = async (queries, k, allowedIds, options) => {
        if (gates.search) await gates.search(options)
        return searchFiltered(queries, k, allowedIds)
      }
    }
    const prepare = asyncIndex.prepare
    asyncIndex.prepare = async (options) => {
      if (gates.prepare) await gates.prepare(options)
      return prepare()
    }
    const remove = asyncIndex.remove
    asyncIndex.remove = async (id) => {
      if (gates.remove) await gates.remove(id)
      return remove(id)
    }
    const buildIvf = asyncIndex.buildIvf
    if (buildIvf) {
      asyncIndex.buildIvf = async (nLists, nIter) => {
        if (gates.buildIvf) await gates.buildIvf()
        return buildIvf(nLists, nIter)
      }
    }
    return asyncIndex
  }

  const provider: TurboVecIndexProvider = {
    async create(options) {
      calls.create++
      received.create.push({ ...options })
      if (failures.create) fail('create')
      if (gates.create) await gates.create()
      return createIndex(options.dim)
    },
    async load() {
      calls.load++
      if (failures.load) fail('load')
      if (gates.load) await gates.load()
      return createIndex(8, { bitWidth: 8, storage: loadStorage })
    }
  }
  return { provider, calls, received, failures, failRemoveId, lastIvfArgs, lastFilter, gates }
}

const INDEX_METHODS = [
  'addWithIds',
  'search',
  'contains',
  'remove',
  'prepare',
  'write',
  'dispose',
  'buildIvf',
  'searchIvf',
  'searchFiltered',
  'setThreads',
  'sync'
] as const

// Each call settles after a microtask, so a caller that forgets to await sees
// a pending promise instead of the result, and native failures reject.
function asAsync(index: FakeIndex): FakeIndex {
  const methods = index as unknown as Record<string, ((...args: unknown[]) => unknown) | undefined>
  for (const name of INDEX_METHODS) {
    const method = methods[name]
    if (!method) continue
    methods[name] = async (...args: unknown[]) => {
      await Promise.resolve()
      return method.apply(index, args)
    }
  }
  return index
}

export function registerProviderPlugin(modelType: string, provider: TurboVecIndexProvider) {
  registerPlugin({
    modelType,
    displayName: modelType,
    addonPackage: '@qvac/test-addon',
    loadConfigSchema: z.object({}),
    createModel() {
      return {
        model: { load: async function () {} }
      }
    },
    handlers: {},
    capabilities: {
      turbovecIndexProvider: provider
    }
  })
}
