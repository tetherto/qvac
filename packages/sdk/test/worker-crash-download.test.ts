import test from 'brittle'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { waitForBareChildren } from './fixtures/bare-children'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-crash-download-'))
const cacheDir = path.join(dir, 'cache')
const configPath = path.join(dir, 'qvac.config.json')
fs.writeFileSync(configPath, JSON.stringify({ cacheDirectory: cacheDir }))
process.env['QVAC_CONFIG_PATH'] = configPath

const BODY = Buffer.alloc(4 * 1024 * 1024, 7)
const FIRST_PART = BODY.length / 2

function partialBytesOnDisk(): number {
  if (!fs.existsSync(cacheDir)) return 0
  const entries = fs.readdirSync(cacheDir, { recursive: true, encoding: 'utf8' })
  let bytes = 0
  for (const entry of entries) {
    if (entry.endsWith('.part')) bytes += fs.statSync(path.join(cacheDir, entry)).size
  }
  return bytes
}

async function waitFor(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 20_000
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

test('a download cut by a worker crash rejects with the crash, and the same call made again continues from the bytes on disk', async function (t) {
  t.timeout(90_000)
  delete process.env['QVAC_WORKER_PATH']

  const rangeStarts: number[] = []
  const server = http.createServer((req, res) => {
    if (req.method === 'HEAD') {
      res.writeHead(200, { 'content-length': BODY.length, 'accept-ranges': 'bytes' })
      res.end()
      return
    }
    const start = Number(/bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0)
    rangeStarts.push(start)
    if (rangeStarts.length === 1) {
      // The first transfer stays open after half of the file, so the worker is
      // killed with a download in flight.
      res.writeHead(200, { 'content-length': BODY.length, 'accept-ranges': 'bytes' })
      res.write(BODY.subarray(0, FIRST_PART))
      return
    }
    res.writeHead(start > 0 ? 206 : 200, {
      'content-length': BODY.length - start,
      ...(start > 0 && { 'content-range': `bytes ${start}-${BODY.length - 1}/${BODY.length}` })
    })
    res.end(BODY.subarray(start))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/model.bin`

  const { downloadAsset } = await import('@/client/api/download-asset')
  const { close } = await import('@/client/rpc/rpc-client')
  t.teardown(async () => {
    try {
      await close()
    } catch {}
    server.closeAllConnections()
    server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const cut = downloadAsset({ assetSrc: url }).then(
    () => undefined,
    (error: unknown) => error as { name?: string; recoverable?: boolean }
  )
  await waitFor(() => partialBytesOnDisk() > 0, 'bytes of the download on disk')
  for (const pid of await waitForBareChildren(process.pid)) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {}
  }

  const failure = await cut
  t.is(failure?.name, 'WORKER_CRASHED', 'the open download rejects with the crash')
  t.is(failure?.recoverable, true)

  const kept = partialBytesOnDisk()
  t.ok(kept > 0, 'the bytes received before the crash stay on disk')

  await downloadAsset({ assetSrc: url })
  t.is(rangeStarts.length, 2, 'the SDK sent the download again only when asked to')
  t.is(rangeStarts[1], kept, 'the second transfer starts where the first one stopped')
  t.is(partialBytesOnDisk(), 0, 'and the partial file became the cached file')
})
