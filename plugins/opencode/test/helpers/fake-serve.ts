import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// A stand-in for `qvac-sdk serve` launched by the real managed provider: reports
// its port on the ready pipe, proves its identity, and answers chat requests.
// It relies on a shebang, so callers skip on Windows, and exits by itself so a
// failed test cannot leave one behind.
const FAKE_SERVE = `#!/usr/bin/env node
const { createHmac } = require('node:crypto')
const fs = require('node:fs')
const http = require('node:http')
const args = process.argv.slice(2)
const arg = (name) => args[args.indexOf(name) + 1]
const apiKey = arg('--api-key')
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x')
  if (url.pathname === '/qvac/identity') {
    const proof = createHmac('sha256', apiKey)
      .update(['qvac-serve-identity-v1', server.address().port, url.searchParams.get('nonce')].join(String.fromCharCode(10)))
      .digest('base64url')
    res.end(JSON.stringify({ proof }))
    return
  }
  if (req.headers.authorization !== 'Bearer ' + apiKey) { res.statusCode = 401; res.end(); return }
  req.resume()
  req.on('end', () => {
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ reply: 'from-serve', pid: process.pid }))
  })
})
server.listen(Number(arg('--port')), arg('--host'), () => {
  const fd = Number(arg('--ready-fd'))
  fs.writeSync(fd, 'QVAC_SERVE_READY ' + JSON.stringify({ port: server.address().port, pid: process.pid }) + String.fromCharCode(10))
  fs.closeSync(fd)
})
process.on('SIGTERM', () => process.exit(0))
setTimeout(() => process.exit(0), 60000)
`

export async function makeFakeServe(): Promise<{ binPath: string; cleanup: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), 'qvac-opencode-fakeserve-'))
  const binPath = join(dir, 'fake-serve.cjs')
  await writeFile(binPath, FAKE_SERVE, 'utf8')
  await chmod(binPath, 0o755)
  return { binPath, cleanup: () => rm(dir, { recursive: true, force: true }) }
}
