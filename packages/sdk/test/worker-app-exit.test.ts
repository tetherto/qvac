import test from 'brittle'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures')

test(
  'a worker finishes its stop() when the app exits without close()',
  // Windows ends a worker together with the app.
  { skip: process.platform === 'win32' },
  async function (t) {
    t.timeout(30_000)

    const app = spawn(
      process.execPath,
      ['--import', 'tsx', path.join(fixtures, 'exiting-app.ts')],
      {
        env: { ...process.env, QVAC_WORKER_PATH: path.join(fixtures, 'slow-stop-worker.mjs') },
        stdio: ['ignore', 'pipe', 'inherit']
      }
    )
    // The worker inherits stdout, so it ends only once the worker is gone too.
    let output = ''
    for await (const chunk of app.stdout) output += String(chunk)

    t.ok(output.includes('stopped'), 'stop() ran to its end')
  }
)
