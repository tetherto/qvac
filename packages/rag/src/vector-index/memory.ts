import { yieldForAbort, throwIfAborted } from '../search.js'
import { importers } from './imports.js'
import { KERNEL_WASM } from './kernel.js'
import { PADDING_ID, type NativeIndex, type NativeIndexModule } from './native.js'

// The index of hosts without the TurboVec addon, such as Node: q8 codes in
// WebAssembly memory, every row scored per search. It reads and writes
// TurboVec's own q8 snapshots, so a store moves between hosts.
const SEGMENT_ROWS = 4096
const PAGE = 65536
// Below it are the kernel's tables and stack.
const QUERY_AT = PAGE
// Segments scored between turns of the event loop.
const SEGMENTS_PER_TURN = 16
// Skipping fewer rows than this costs more than scoring them.
const RUN_GAP = 8

const HEADER_BYTES = 32
const MAGIC = 0x49505654
const VERSION = 2
const STORAGE_Q8 = 2
const FLAG_CRC32C = 1

interface Kernel {
  scan(
    codes: number,
    rows: number,
    dim: number,
    query: number,
    scales: number,
    step: number,
    scores: number
  ): void
  crc32c(crc: number, at: number, size: number): number
}

interface Memory {
  buffer: ArrayBuffer
  grow(pages: number): number
}

interface WasmApi {
  Module: new (bytes: Uint8Array) => object
  Instance: new (module: object, imports: object) => { exports: unknown }
  Memory: new (limits: { initial: number; maximum: number }) => Memory
}

interface FileHandle {
  read(buffer: Uint8Array, offset: number, length: number, position: number): Promise<unknown>
  write(buffer: Uint8Array, offset: number, length: number, position: number): Promise<unknown>
  sync(): Promise<void>
  close(): Promise<void>
}

type OpenFile = (path: string, flags: string) => Promise<FileHandle>

interface Segment {
  scales: number
  codes: number
  ids: BigUint64Array
}

let module: object | null = null

// Null where WebAssembly SIMD is missing; searches then scan HyperDB.
export async function memoryIndex(): Promise<NativeIndexModule | null> {
  const wasm = (globalThis as { WebAssembly?: WasmApi }).WebAssembly
  if (!wasm) return null
  try {
    module ??= new wasm.Module(decodeBase64(KERNEL_WASM))
  } catch {
    return null
  }
  const kernel = module
  const open = await fileOpener()
  const create = (dim: number) => createMemoryIndex(wasm, kernel, dim, open)
  return open ? { create, load: (path) => loadMemoryIndex(create, open, path) } : { create }
}

async function fileOpener(): Promise<OpenFile | null> {
  try {
    const { promises } = (await importers.fs()) as { promises: { open?: OpenFile } }
    return promises.open?.bind(promises) ?? null
  } catch {
    return null
  }
}

interface MemoryIndex extends NativeIndex {
  // Fills an empty index from a snapshot whose header was already checked.
  read(file: FileHandle, header: Uint8Array, rows: number): Promise<void>
}

function createMemoryIndex(
  wasm: WasmApi,
  kernelModule: object,
  dim: number,
  open: OpenFile | null
): MemoryIndex {
  const width = Math.ceil(dim / 16) * 16
  const scoresAt = align(QUERY_AT + width * 2)
  // Also holds a segment's IDs while they are checksummed.
  const heapAt = align(scoresAt + SEGMENT_ROWS * 8)
  const segmentBytes = align(SEGMENT_ROWS * 4) + align(SEGMENT_ROWS * dim + 16)
  // One int32 lane adds two products for every 16 components.
  const levels = Math.min(32767, Math.floor(2 ** 31 / (254 * (width / 16))) - 1)
  const memory = new wasm.Memory({ initial: Math.ceil(heapAt / PAGE), maximum: PAGE })
  const kernel = new wasm.Instance(kernelModule, { env: { memory } }).exports as Kernel
  const segments: Segment[] = []
  const slots = new Map<bigint, number>()
  let length = 0
  let disposed = false
  let tail: Promise<unknown> = Promise.resolve()

  // Calls take effect in the order they are made.
  function queued<T>(run: () => T | Promise<T>): Promise<T> {
    const next = tail.then(() => {
      if (disposed) throw new Error('the index was disposed')
      return run()
    })
    tail = next.catch(() => {})
    return next
  }

  function reserve(rows: number): void {
    const needed = Math.ceil(rows / SEGMENT_ROWS)
    const pages =
      Math.ceil((heapAt + needed * segmentBytes) / PAGE) - memory.buffer.byteLength / PAGE
    if (pages > 0) memory.grow(pages)
    while (segments.length < needed) {
      const scales = heapAt + segments.length * segmentBytes
      const codes = scales + align(SEGMENT_ROWS * 4)
      segments.push({ scales, codes, ids: new BigUint64Array(SEGMENT_ROWS) })
    }
  }

  function segmentOf(slot: number): { segment: Segment; row: number } {
    return { segment: segments[Math.floor(slot / SEGMENT_ROWS)], row: slot % SEGMENT_ROWS }
  }

  function add(vectors: Float32Array, ids: BigUint64Array): void {
    const batch = new Set(ids)
    if (batch.size !== ids.length || ids.some((id) => id === PADDING_ID || slots.has(id))) {
      throw new Error('an id is reserved, repeated or already in the index')
    }
    if (vectors.length !== ids.length * dim || !vectors.every(Number.isFinite)) {
      throw new Error(`expected ${ids.length} rows of ${dim} finite components`)
    }
    reserve(length + ids.length)
    const codes = new Int8Array(memory.buffer)
    const floats = new Float32Array(memory.buffer)
    for (let i = 0; i < ids.length; i++) {
      const { segment, row } = segmentOf(length)
      const from = i * dim
      let largest = 0
      for (let d = 0; d < dim; d++) largest = Math.max(largest, Math.abs(vectors[from + d]))
      const scale = largest === 0 ? 1 : Math.fround(largest / 127) || largest
      const at = segment.codes + row * dim
      for (let d = 0; d < dim; d++) {
        codes[at + d] = Math.max(-127, Math.min(127, Math.round(vectors[from + d] / scale)))
      }
      floats[segment.scales / 4 + row] = scale
      segment.ids[row] = ids[i]
      slots.set(ids[i], length++)
    }
  }

  // The last row moves into the hole, so rows stay contiguous.
  function remove(id: bigint): boolean {
    const slot = slots.get(id)
    if (slot === undefined) return false
    const hole = segmentOf(slot)
    const last = segmentOf(length - 1)
    const bytes = new Uint8Array(memory.buffer)
    const floats = new Float32Array(memory.buffer)
    const from = last.segment.codes + last.row * dim
    bytes.copyWithin(hole.segment.codes + hole.row * dim, from, from + dim)
    floats[hole.segment.scales / 4 + hole.row] = floats[last.segment.scales / 4 + last.row]
    const moved = last.segment.ids[last.row]
    hole.segment.ids[hole.row] = moved
    slots.set(moved, slot)
    slots.delete(id)
    length--
    return true
  }

  // Quantizes the query to 16 bits and returns the size of one step.
  function setQuery(query: Float32Array): number {
    if (query.length !== dim) {
      throw new Error(`the query has ${query.length} components, not ${dim}`)
    }
    let largest = 0
    for (const value of query) largest = Math.max(largest, Math.abs(value))
    const target = new Int16Array(memory.buffer, QUERY_AT, width).fill(0)
    if (largest === 0) return 0
    const step = largest / levels
    for (let d = 0; d < dim; d++) target[d] = Math.round(query[d] / step)
    return step
  }

  function score({ codes, scales }: Segment, first: number, rows: number, step: number): void {
    kernel.scan(
      codes + first * dim,
      rows,
      dim,
      QUERY_AT,
      scales + first * 4,
      step,
      scoresAt + first * 4
    )
  }

  async function searchAll(query: Float32Array, k: number, signal?: AbortSignal) {
    const step = setQuery(query)
    const best = topK(Math.min(k, length))
    for (let s = 0; s * SEGMENT_ROWS < length; s++) {
      if (s > 0 && s % SEGMENTS_PER_TURN === 0) await turn(signal)
      const rows = Math.min(SEGMENT_ROWS, length - s * SEGMENT_ROWS)
      score(segments[s], 0, rows, step)
      const scores = new Float32Array(memory.buffer, scoresAt, rows)
      const { ids } = segments[s]
      for (let row = 0; row < rows; row++) {
        if (scores[row] >= best.floor()) best.offer(scores[row], ids[row])
      }
    }
    return best.result(k)
  }

  async function searchAllowed(
    query: Float32Array,
    k: number,
    allowed: BigUint64Array,
    signal?: AbortSignal
  ) {
    const step = setQuery(query)
    const found = new Uint32Array(allowed.length)
    let count = 0
    for (const id of allowed) {
      const slot = slots.get(id)
      if (slot !== undefined) found[count++] = slot
    }
    const rows = found.subarray(0, count).sort()
    const best = topK(Math.min(k, count))
    let turns = 0
    for (let at = 0; at < count;) {
      const first = rows[at]
      const { segment, row } = segmentOf(first)
      const segmentEnd = first - row + SEGMENT_ROWS
      let end = at + 1
      while (end < count && rows[end] < segmentEnd && rows[end] - rows[end - 1] <= RUN_GAP) end++
      score(segment, row, rows[end - 1] - first + 1, step)
      const scores = new Float32Array(memory.buffer, scoresAt, SEGMENT_ROWS)
      for (let previous = -1; at < end; at++) {
        if (rows[at] === previous) continue
        previous = rows[at]
        const local = previous - first + row
        if (scores[local] >= best.floor()) best.offer(scores[local], segment.ids[local])
      }
      if (++turns % (SEGMENTS_PER_TURN * SEGMENT_ROWS) === 0) await turn(signal)
    }
    return best.result(k)
  }

  async function write(file: FileHandle): Promise<void> {
    const header = new Uint8Array(HEADER_BYTES)
    const view = new DataView(header.buffer)
    view.setUint32(0, MAGIC, true)
    header.set([VERSION, 8, STORAGE_Q8, FLAG_CRC32C], 4)
    view.setUint32(8, dim, true)
    view.setUint32(12, length, true)
    view.setUint32(16, 1, true)
    view.setUint32(20, 4, true)
    view.setUint32(24, 1, true)
    let position = 0
    const put = async (bytes: Uint8Array) => {
      await file.write(bytes, 0, bytes.byteLength, position)
      position += bytes.byteLength
    }
    await put(header)
    const crcs = [crcOf(0xffffffff, header), 0xffffffff, 0xffffffff, 0xffffffff]
    await eachSegment(async ({ scales }, rows) => {
      crcs[1] = kernel.crc32c(crcs[1], scales, rows * 4)
      await put(new Uint8Array(memory.buffer, scales, rows * 4))
    })
    await eachSegment(async ({ codes }, rows) => {
      crcs[2] = kernel.crc32c(crcs[2], codes, rows * dim)
      await put(new Uint8Array(memory.buffer, codes, rows * dim))
    })
    await eachSegment(async ({ ids }, rows) => {
      const bytes = new Uint8Array(ids.buffer, 0, rows * 8)
      crcs[3] = crcOf(crcs[3], bytes)
      await put(bytes)
    })
    await put(new Uint8Array(Uint32Array.from(crcs, (crc) => ~crc).buffer))
    await file.sync()
  }

  async function read(file: FileHandle, header: Uint8Array, rows: number): Promise<void> {
    reserve(rows)
    length = rows
    let position = HEADER_BYTES
    const take = async (bytes: Uint8Array) => {
      await file.read(bytes, 0, bytes.byteLength, position)
      position += bytes.byteLength
    }
    const crcs = [crcOf(0xffffffff, header), 0xffffffff, 0xffffffff, 0xffffffff]
    await eachSegment(async ({ scales }, count) => {
      await take(new Uint8Array(memory.buffer, scales, count * 4))
      crcs[1] = kernel.crc32c(crcs[1], scales, count * 4)
    })
    await eachSegment(async ({ codes }, count) => {
      await take(new Uint8Array(memory.buffer, codes, count * dim))
      crcs[2] = kernel.crc32c(crcs[2], codes, count * dim)
    })
    await eachSegment(async ({ ids }, count, first) => {
      const bytes = new Uint8Array(ids.buffer, 0, count * 8)
      await take(bytes)
      crcs[3] = crcOf(crcs[3], bytes)
      for (let row = 0; row < count; row++) slots.set(ids[row], first + row)
    })
    const stored = new Uint8Array(16)
    await take(stored)
    const expected = new Uint32Array(stored.buffer)
    if (crcs.some((crc, i) => ~crc >>> 0 !== expected[i]) || slots.size !== rows) {
      throw new Error('the snapshot is damaged')
    }
  }

  async function eachSegment(
    visit: (segment: Segment, rows: number, first: number) => Promise<void>
  ): Promise<void> {
    for (let first = 0; first < length; first += SEGMENT_ROWS) {
      await visit(segments[first / SEGMENT_ROWS], Math.min(SEGMENT_ROWS, length - first), first)
    }
  }

  function crcOf(crc: number, bytes: Uint8Array): number {
    // The scores area is free between searches.
    new Uint8Array(memory.buffer).set(bytes, scoresAt)
    return kernel.crc32c(crc, scoresAt, bytes.byteLength)
  }

  return {
    get length() {
      return length
    },
    dim,
    addWithIds: (vectors, ids) => queued(() => add(vectors, ids)),
    remove: (id) => queued(() => remove(id)),
    contains: (id) => queued(() => slots.has(id)),
    search: (query, k, options) => queued(() => searchAll(query, k, options?.signal)),
    searchFiltered: (query, k, allowed, options) =>
      queued(() => searchAllowed(query, k, allowed, options?.signal)),
    ...(open && {
      write: (path: string) => queued(async () => await withFile(open, path, 'w', write))
    }),
    read,
    async dispose() {
      await tail
      disposed = true
      segments.length = 0
      slots.clear()
    }
  }
}

async function loadMemoryIndex(
  create: (dim: number) => MemoryIndex,
  open: OpenFile,
  path: string
): Promise<NativeIndex> {
  return await withFile(open, path, 'r', async (file) => {
    const header = new Uint8Array(HEADER_BYTES)
    await file.read(header, 0, HEADER_BYTES, 0)
    const view = new DataView(header.buffer)
    const known =
      view.getUint32(0, true) === MAGIC &&
      header[4] === VERSION &&
      header[5] === 8 &&
      header[6] === STORAGE_Q8 &&
      header[7] === FLAG_CRC32C
    const dim = view.getUint32(8, true)
    if (!known || dim === 0) throw new Error(`'${path}' is not a q8 index snapshot`)
    const index = create(dim)
    await index.read(file, header, view.getUint32(12, true))
    return index
  })
}

async function withFile<T>(
  open: OpenFile,
  path: string,
  flags: string,
  run: (file: FileHandle) => Promise<T>
): Promise<T> {
  const file = await open(path, flags)
  try {
    return await run(file)
  } finally {
    await file.close()
  }
}

async function turn(signal: AbortSignal | undefined): Promise<void> {
  throwIfAborted(signal)
  await yieldForAbort(signal)
}

// The best `size` rows by descending score, then ascending ID, as TurboVec orders them.
function topK(size: number) {
  const scores: number[] = []
  const ids: bigint[] = []
  return {
    floor: () => (scores.length < size ? -Infinity : (scores[size - 1] ?? Infinity)),
    offer(score: number, id: bigint): void {
      let low = 0
      let high = scores.length
      while (low < high) {
        const mid = (low + high) >>> 1
        if (scores[mid] > score || (scores[mid] === score && ids[mid] < id)) low = mid + 1
        else high = mid
      }
      if (low === size) return
      scores.splice(low, 0, score)
      ids.splice(low, 0, id)
      if (scores.length > size) {
        scores.pop()
        ids.pop()
      }
    },
    result(k: number) {
      const paddedIds = new BigUint64Array(k).fill(PADDING_ID)
      const paddedScores = new Float32Array(k)
      paddedIds.set(ids)
      paddedScores.set(scores)
      return { scores: paddedScores, ids: paddedIds, k }
    }
  }
}

function align(bytes: number): number {
  return Math.ceil(bytes / 64) * 64
}

function decodeBase64(text: string): Uint8Array {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  const bytes: number[] = []
  let bits = 0
  let held = 0
  for (const char of text.replace(/=+$/, '')) {
    held = (held << 6) | alphabet.indexOf(char)
    bits += 6
    if (bits >= 8) {
      bits -= 8
      bytes.push((held >>> bits) & 255)
    }
  }
  return Uint8Array.from(bytes)
}
