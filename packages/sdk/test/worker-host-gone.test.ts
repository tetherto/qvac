import test from 'brittle'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures')

async function appears(file: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (!fs.existsSync(file) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return fs.existsSync(file)
}

for (const how of ['exit', 'kill'] as const) {
  test(`the worker unloads its models when the app is gone without close(): ${how}`, async (t) => {
    t.timeout(60_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-host-gone-'))
    const model = path.join(home, 'model.bin')
    fs.writeFileSync(model, 'slow')

    const host = spawn(process.execPath, [path.join(fixtures, 'leaving-host.mjs'), model, how], {
      stdio: ['ignore', 'pipe', 'inherit'],
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        SNAP_USER_COMMON: home,
        QVAC_WORKER_PATH: path.join(fixtures, 'recovery-worker.mjs')
      }
    })
    t.teardown(() => host.kill('SIGKILL'))
    const exited = once(host, 'exit')

    await once(host.stdout, 'data')
    if (how === 'kill') host.kill('SIGKILL')
    await exited

    t.ok(await appears(`${model}.unloaded`, 10_000))
  })
}
