import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildServer } from '@/serve/index'
import { workerAppName, workerHomeDirectory } from '@/serve/lib/worker-app-name'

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

describe('serve: the home folder the SDK worker keeps .qvac in', () => {
  it("takes serve's config when QVAC_CONFIG_PATH is unset", async () => {
    assert.equal(await workerHomeDirectory({ homeDirectory: '/srv/qvac' }, {}), '/srv/qvac')
    assert.equal(await workerHomeDirectory({}, {}), undefined)
  })

  it('follows the config QVAC_CONFIG_PATH names, as the worker does', async (t) => {
    const other = tempConfig({ homeDirectory: '/srv/other' })
    const unset = tempConfig({})
    t.after(() => {
      for (const file of [other, unset]) {
        fs.rmSync(path.dirname(file), { recursive: true, force: true })
      }
    })
    assert.equal(await workerHomeDirectory({}, { QVAC_CONFIG_PATH: other }), '/srv/other')
    assert.equal(
      await workerHomeDirectory({ homeDirectory: '/srv/qvac' }, { QVAC_CONFIG_PATH: unset }),
      undefined,
      'the worker ignores serve config then'
    )
  })

  it('is exported as QVAC_HOME_DIR when serve starts, for the KV cache sweeper', async (t) => {
    const config = tempConfig({ homeDirectory: '/srv/served' })
    const previous = {
      QVAC_HOME_DIR: process.env['QVAC_HOME_DIR'],
      QVAC_CONFIG_PATH: process.env['QVAC_CONFIG_PATH']
    }
    delete process.env['QVAC_CONFIG_PATH']
    t.after(() => {
      for (const [name, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
      fs.rmSync(path.dirname(config), { recursive: true, force: true })
    })
    const app = await buildServer({
      projectRoot: path.dirname(config),
      port: 0,
      host: '127.0.0.1',
      quiet: true
    })
    await app.close()
    assert.equal(process.env['QVAC_HOME_DIR'], '/srv/served')
  })
})
