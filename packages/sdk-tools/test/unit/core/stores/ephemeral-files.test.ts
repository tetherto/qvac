import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createEphemeralFilesStore } from '@/serve/core/stores/ephemeral-files'

describe('createEphemeralFilesStore', () => {
  it('put returns a file- prefixed id and get returns the same bytes', () => {
    const clock = () => 1_700_000_000_000
    const store = createEphemeralFilesStore(clock)
    const id = store.put({
      data: Buffer.from('hello', 'utf8'),
      fileName: 'a.txt',
      purpose: 'assistants'
    })
    assert.match(id, /^file-[0-9a-f]{24}$/)
    const got = store.get(id)
    assert.notEqual(got, null)
    if (got === null) return
    assert.equal(got.data.toString('utf8'), 'hello')
    assert.equal(got.fileName, 'a.txt')
    assert.equal(got.purpose, 'assistants')
    assert.equal(got.contentType, 'application/octet-stream')
    assert.equal(got.createdAtMs, 1_700_000_000_000)
    assert.equal(got.expiresAtMs, 1_700_000_000_000 + 60 * 60 * 1000)
  })

  it('expiresAtMs is null when ttl is disabled', () => {
    const clock = () => 1_000
    const store = createEphemeralFilesStore(clock, { ttlMs: 0 })
    const id = store.put({ data: Buffer.from('x'), fileName: 'x', purpose: 'p' })
    const got = store.get(id)
    assert.notEqual(got, null)
    if (got !== null) assert.equal(got.expiresAtMs, null)
  })

  it('put honors an explicit contentType', () => {
    const store = createEphemeralFilesStore()
    const id = store.put({
      data: Buffer.from([0]),
      fileName: 'img.png',
      purpose: 'image_generation',
      contentType: 'image/png'
    })
    const got = store.get(id)
    assert.notEqual(got, null)
    if (got !== null) assert.equal(got.contentType, 'image/png')
  })

  it('remove drops the entry', () => {
    const store = createEphemeralFilesStore()
    const id = store.put({
      data: Buffer.from('x'),
      fileName: 'b.txt',
      purpose: 'assistants'
    })
    store.remove(id)
    assert.equal(store.get(id), null)
  })

  it('list returns entries newest-first', () => {
    let t = 1_000
    const store = createEphemeralFilesStore(() => t)
    t = 1_000
    const idOld = store.put({ data: Buffer.from('a'), fileName: 'a.txt', purpose: 'assistants' })
    t = 2_000
    const idNew = store.put({ data: Buffer.from('b'), fileName: 'b.txt', purpose: 'assistants' })
    const listed = store.list().map((e) => e.id)
    assert.deepEqual(listed, [idNew, idOld])
  })

  it('evicts oldest entries when maxFiles is exceeded', () => {
    let t = 1_000
    const store = createEphemeralFilesStore(() => t, { maxFiles: 2, ttlMs: 0 })
    t = 1_000
    const a = store.put({ data: Buffer.from('a'), fileName: 'a', purpose: 'p' })
    t = 2_000
    const b = store.put({ data: Buffer.from('b'), fileName: 'b', purpose: 'p' })
    t = 3_000
    const c = store.put({ data: Buffer.from('c'), fileName: 'c', purpose: 'p' })
    assert.equal(store.get(a), null)
    assert.notEqual(store.get(b), null)
    assert.notEqual(store.get(c), null)
  })

  it('evicts oldest entries when maxBytes is exceeded', () => {
    let t = 1_000
    const store = createEphemeralFilesStore(() => t, { maxBytes: 8, ttlMs: 0 })
    t = 1_000
    const a = store.put({ data: Buffer.alloc(5), fileName: 'a', purpose: 'p' })
    t = 2_000
    const b = store.put({ data: Buffer.alloc(5), fileName: 'b', purpose: 'p' })
    assert.equal(store.get(a), null)
    assert.notEqual(store.get(b), null)
  })

  it('evicts entries past their TTL on get', () => {
    let t = 1_000
    const store = createEphemeralFilesStore(() => t, { ttlMs: 1_000 })
    t = 1_000
    const id = store.put({ data: Buffer.from('x'), fileName: 'x', purpose: 'p' })
    t = 1_500
    assert.notEqual(store.get(id), null)
    t = 5_000
    assert.equal(store.get(id), null)
  })

  it('fires onEvict with reason="ttl" when an expired record is read', () => {
    let t = 1_000
    const evictions: Array<{ id: string; reason: string }> = []
    const store = createEphemeralFilesStore(() => t, {
      ttlMs: 1_000,
      onEvict: (id, reason) => evictions.push({ id, reason })
    })
    t = 1_000
    const a = store.put({ data: Buffer.from('a'), fileName: 'a', purpose: 'p' })
    t = 5_000
    assert.equal(store.get(a), null)
    assert.deepEqual(evictions, [{ id: a, reason: 'ttl' }])
  })

  it('fires onEvict with reason="max_files" when the file count cap is hit', () => {
    let t = 1_000
    const evictions: Array<{ id: string; reason: string }> = []
    const store = createEphemeralFilesStore(() => t, {
      ttlMs: 0,
      maxFiles: 2,
      onEvict: (id, reason) => evictions.push({ id, reason })
    })
    t = 1_000
    const a = store.put({ data: Buffer.from('a'), fileName: 'a', purpose: 'p' })
    t = 2_000
    store.put({ data: Buffer.from('b'), fileName: 'b', purpose: 'p' })
    t = 3_000
    store.put({ data: Buffer.from('c'), fileName: 'c', purpose: 'p' })
    assert.deepEqual(evictions, [{ id: a, reason: 'max_files' }])
  })

  it('fires onEvict with reason="max_bytes" when the byte cap is hit', () => {
    let t = 1_000
    const evictions: Array<{ id: string; reason: string }> = []
    const store = createEphemeralFilesStore(() => t, {
      ttlMs: 0,
      maxBytes: 8,
      onEvict: (id, reason) => evictions.push({ id, reason })
    })
    t = 1_000
    const a = store.put({ data: Buffer.alloc(5), fileName: 'a', purpose: 'p' })
    t = 2_000
    store.put({ data: Buffer.alloc(5), fileName: 'b', purpose: 'p' })
    assert.deepEqual(evictions, [{ id: a, reason: 'max_bytes' }])
  })

  describe('disk files', () => {
    async function adapterFile(): Promise<string> {
      const path = join(await mkdtemp(join(tmpdir(), 'qvac-files-')), 'a.gguf')
      await writeFile(path, 'GGUF')
      return path
    }

    it('link registers a disk file that entry and list return but get does not', async () => {
      const store = createEphemeralFilesStore(() => 1_000)
      const path = await adapterFile()
      const id = store.link({ path, bytes: 4, fileName: 'a.gguf', purpose: 'fine-tune-results' })
      assert.match(id, /^file-[0-9a-f]{24}$/)
      assert.equal(store.get(id), null)
      const entry = store.entry(id)
      assert.equal(entry?.kind, 'disk')
      assert.equal(entry?.bytes, 4)
      assert.equal(entry?.expiresAtMs, null)
      assert.equal(entry?.contentType, 'application/octet-stream')
      assert.deepEqual(
        store.list().map((e) => e.id),
        [id]
      )
    })

    it('keeps disk files out of the TTL and caps', async () => {
      let t = 1_000
      const store = createEphemeralFilesStore(() => t, { ttlMs: 1_000, maxFiles: 1, maxBytes: 8 })
      const path = await adapterFile()
      const disk = store.link({ path, bytes: 1_000, fileName: 'a', purpose: 'fine-tune-results' })
      store.put({ data: Buffer.alloc(5), fileName: 'b', purpose: 'p' })
      const mem = store.put({ data: Buffer.alloc(5), fileName: 'c', purpose: 'p' })
      t = 10_000
      assert.notEqual(store.entry(disk), null)
      assert.equal(store.entry(mem), null)
    })

    it('remove deletes the file on disk', async () => {
      const store = createEphemeralFilesStore()
      const path = await adapterFile()
      const id = store.link({ path, bytes: 4, fileName: 'a', purpose: 'fine-tune-results' })
      assert.equal(store.remove(id), true)
      assert.equal(store.entry(id), null)
      for (let i = 0; i < 100 && existsSync(path); i++) await new Promise((r) => setTimeout(r, 5))
      assert.equal(existsSync(path), false)
      assert.equal(store.remove(id), false)
    })
  })
})
