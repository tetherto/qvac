import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { workerAppName } from '@/serve/lib/worker-app-name'

function tempConfig(content: Record<string, unknown>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-worker-config-'))
  const file = path.join(dir, 'qvac.config.json')
  fs.writeFileSync(file, JSON.stringify(content))
  return file
}

describe('serve: the app name the SDK worker runs under', () => {
  it("takes serve's config when QVAC_CONFIG_PATH is unset", async () => {
    assert.equal(await workerAppName({ appName: 'mine' }, {}), 'mine')
    assert.equal(await workerAppName({}, {}), undefined)
  })

  it('follows the config QVAC_CONFIG_PATH names, as the worker does', async () => {
    const other = tempConfig({ appName: 'other' })
    assert.equal(await workerAppName({}, { QVAC_CONFIG_PATH: other }), 'other')
    const unnamed = tempConfig({})
    assert.equal(
      await workerAppName({ appName: 'mine' }, { QVAC_CONFIG_PATH: unnamed }),
      undefined,
      'the worker ignores serve config then'
    )
  })

  it('keeps serve config when QVAC_CONFIG_PATH names no file', async () => {
    assert.equal(
      await workerAppName({ appName: 'mine' }, { QVAC_CONFIG_PATH: '/nowhere/qvac.config.json' }),
      'mine'
    )
  })
})
