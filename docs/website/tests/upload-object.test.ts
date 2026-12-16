import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3'
import { IMMUTABLE, MANIFEST_FILE, REVALIDATE, type ObjectManifest } from '../scripts/lib/objects'
import { uploadObject, type ObjectStore } from '../scripts/upload-object'

const MANIFEST: ObjectManifest = {
  id: '0123456789abcdef',
  path: '/sdk',
  version: 'v0.26',
  latest: false,
  files: ['sdk/v0.26/index.html', 'sdk/v0.26/_next/static/app.js'],
}
const PREFIX = 'sdk/v0.26/0123456789abcdef'

/** An in-memory bucket that honours `If-None-Match: *` the way S3 does. */
class FakeStore implements ObjectStore {
  keys = new Map<string, Record<string, unknown>>()
  puts: Array<Record<string, unknown>> = []

  async send(command: HeadObjectCommand | PutObjectCommand): Promise<unknown> {
    const input = command.input as unknown as Record<string, unknown> & { Key: string }
    if (command.constructor.name === 'HeadObjectCommand') {
      if (this.keys.has(input.Key)) return {}
      throw Object.assign(new Error('NotFound'), { $metadata: { httpStatusCode: 404 } })
    }
    this.puts.push(input)
    if (input.IfNoneMatch === '*' && this.keys.has(input.Key)) {
      throw Object.assign(new Error('PreconditionFailed'), { $metadata: { httpStatusCode: 412 } })
    }
    this.keys.set(input.Key, input)
    return {}
  }
}

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'upload-object-'))
  await mkdir(path.join(dir, 'sdk/v0.26/_next/static'), { recursive: true })
  await writeFile(path.join(dir, 'sdk/v0.26/index.html'), '<html></html>')
  await writeFile(path.join(dir, 'sdk/v0.26/_next/static/app.js'), 'app')
  await writeFile(path.join(dir, MANIFEST_FILE), JSON.stringify(MANIFEST))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('uploading an object', () => {
  it('stores every key with its Content-Type and Cache-Control, and never overwrites one', async () => {
    const store = new FakeStore()
    const result = await uploadObject(store, 'bucket', dir)

    expect(result).toMatchObject({ written: 4, kept: 0, skipped: false })
    expect(store.keys.get(`${PREFIX}/sdk/v0.26/index.html`)).toMatchObject({
      ContentType: 'text/html; charset=utf-8',
      CacheControl: REVALIDATE,
    })
    expect(store.keys.get(`${PREFIX}/sdk/v0.26/_next/static/app.js`)).toMatchObject({ CacheControl: IMMUTABLE })
    expect(store.puts.every((put) => put.IfNoneMatch === '*')).toBe(true)
    expect(store.puts.at(-1)?.Key).toBe(`${PREFIX}/${MANIFEST_FILE}`)
  })

  it('skips an object that is already complete', async () => {
    const store = new FakeStore()
    await uploadObject(store, 'bucket', dir)
    store.puts = []

    expect(await uploadObject(store, 'bucket', dir)).toMatchObject({ skipped: true, written: 0 })
    expect(store.puts).toEqual([])
  })

  it('finishes an interrupted upload, keeping the keys already there', async () => {
    const store = new FakeStore()
    store.keys.set(`${PREFIX}/sdk/v0.26/index.html`, { Body: 'earlier' })

    expect(await uploadObject(store, 'bucket', dir)).toMatchObject({ written: 3, kept: 1, skipped: false })
    expect(store.keys.get(`${PREFIX}/sdk/v0.26/index.html`)).toEqual({ Body: 'earlier' })
    expect(store.keys.has(`${PREFIX}/${MANIFEST_FILE}`)).toBe(true)
  })

  it('rewrites every key, without the condition, when asked to overwrite', async () => {
    const store = new FakeStore()
    await uploadObject(store, 'bucket', dir)
    store.puts = []

    expect(await uploadObject(store, 'bucket', dir, { overwrite: true })).toMatchObject({ written: 4, kept: 0 })
    expect(store.puts.some((put) => 'IfNoneMatch' in put)).toBe(false)
  })
})
