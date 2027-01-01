import test from 'brittle'
import tmp from 'test-tmp'
import fs from 'bare-fs'

import { memoryIndex } from '../../src/vector-index/memory.js'
import {
  PADDING_ID,
  type NativeIndex,
  type NativeIndexModule
} from '../../src/vector-index/native.js'
import { realNativeIndex } from './helpers.js'

const DIMS = 48

let state = 9
function random(): number {
  state = (Math.imul(state, 1664525) + 1013904223) >>> 0
  return state / 0x100000000
}

function rows(count: number, dims = DIMS): Float32Array {
  return Float32Array.from({ length: count * dims }, () => random() - 0.5)
}

function range(first: number, count: number): BigUint64Array {
  return BigUint64Array.from({ length: count }, (_, i) => BigInt(first + i))
}

async function memory(): Promise<NativeIndexModule> {
  const module = await memoryIndex()
  if (!module) throw new Error('WebAssembly is missing')
  return module
}

async function found(index: NativeIndex, query: Float32Array, k: number, allowed?: BigUint64Array) {
  const { ids, scores } = allowed
    ? await (index.searchFiltered as NonNullable<NativeIndex['searchFiltered']>)(query, k, allowed)
    : await index.search(query, k)
  const count = ids.indexOf(PADDING_ID)
  return { ids: Array.from(ids).slice(0, count < 0 ? k : count), scores: Array.from(scores) }
}

test('the memory index ranks rows as TurboVec q8 does, through adds, removals and filters', async (t) => {
  const mine = await (await memory()).create(DIMS, 'q8')
  const native = (await realNativeIndex()).create(DIMS, 'q8')
  // Past one segment, so a row moves between segments when it fills a hole.
  const vectors = rows(9000)
  for (const index of [mine, native]) {
    await index.addWithIds(vectors.subarray(0, 5000 * DIMS), range(1, 5000))
    await index.addWithIds(vectors.subarray(5000 * DIMS), range(5001, 4000))
  }
  for (let i = 0; i < 700; i++) {
    const id = BigInt(1 + Math.floor(random() * 9000))
    if ((await mine.remove(id)) !== (await native.remove(id))) t.fail(`remove ${id} differs`)
  }
  t.is(mine.length, native.length)
  const allowed = BigUint64Array.from({ length: 900 }, () => BigInt(Math.floor(random() * 10000)))
  let drift = 0
  for (let i = 0; i < 20; i++) {
    const query = rows(1)
    for (const filter of [undefined, allowed, range(100, 3)]) {
      const actual = await found(mine, query, 26, filter)
      const expected = await found(native, query, 26, filter)
      if (JSON.stringify(actual.ids.map(String)) !== JSON.stringify(expected.ids.map(String))) {
        t.fail(`query ${i} differs`)
      }
      actual.ids.forEach((_, at) => {
        drift = Math.max(drift, Math.abs(actual.scores[at] - expected.scores[at]))
      })
    }
  }
  t.ok(drift < 1e-3, `scores within the query's quantization (${drift})`)
  await mine.dispose()
  await native.dispose()
})

test('snapshots move between the memory index and TurboVec', async (t) => {
  const dir = await tmp(t)
  const module = await memory()
  const real = await realNativeIndex()
  const load = module.load as (path: string) => Promise<NativeIndex>
  const vectors = rows(5000)
  const query = rows(1)
  for (const [from, to] of [
    [module, real.load],
    [real, load]
  ] as const) {
    const index = await from.create(DIMS, 'q8')
    await index.addWithIds(vectors, range(1, 5000))
    await index.remove(17n)
    const path = `${dir}/${from === module ? 'memory' : 'turbovec'}.tvec`
    await (index.write as (path: string) => Promise<void>)(path)
    const copy = await to(path)
    t.is(copy.length, 4999)
    t.absent(await copy.contains(17n))
    t.alike((await found(copy, query, 10)).ids, (await found(index, query, 10)).ids)
    await index.dispose()
    await copy.dispose()
  }
  const damaged = fs.readFileSync(`${dir}/memory.tvec`) as Uint8Array
  damaged[damaged.length - 100]++
  fs.writeFileSync(`${dir}/damaged.tvec`, damaged)
  await t.exception(load(`${dir}/damaged.tvec`), /damaged/)
})

test('the memory index refuses what TurboVec refuses', async (t) => {
  const index = await (await memory()).create(DIMS, 'q8')
  await index.addWithIds(rows(2), range(1, 2))
  await t.exception(index.addWithIds(rows(1), range(2, 1)), /already in the index/)
  await t.exception(index.addWithIds(rows(2), BigUint64Array.of(5n, 5n)), /repeated/)
  await t.exception(index.addWithIds(rows(1), BigUint64Array.of(PADDING_ID)), /reserved/)
  await t.exception(index.addWithIds(rows(1).fill(NaN), range(9, 1)), /finite/)
  t.is(index.length, 2)
  t.alike((await found(index, new Float32Array(DIMS), 5)).ids, [1n, 2n], 'ties go by ID')
  await index.dispose()
})
