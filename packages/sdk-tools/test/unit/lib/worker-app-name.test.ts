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

  it('fails serve at startup when it is not absolute, before QVAC_HOME_DIR is set', async (t) => {
    const previous = {
      QVAC_HOME_DIR: process.env['QVAC_HOME_DIR'],
      QVAC_APP_NAME: process.env['QVAC_APP_NAME'],
      QVAC_CONFIG_PATH: process.env['QVAC_CONFIG_PATH']
    }
    delete process.env['QVAC_CONFIG_PATH']
    const configs: string[] = []
    t.after(() => {
      for (const [name, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
      for (const file of configs) fs.rmSync(path.dirname(file), { recursive: true, force: true })
    })
    for (const homeDirectory of ['qvac-home', './qvac-home', '~/qvac-home', '~']) {
      const config = tempConfig({ appName: 'refused', homeDirectory })
      configs.push(config)
      process.env['QVAC_HOME_DIR'] = '/srv/before'
      process.env['QVAC_APP_NAME'] = 'before'
      await assert.rejects(
        buildServer({ projectRoot: path.dirname(config), port: 0, host: '127.0.0.1', quiet: true }),
        (error: Error & { option?: string }) =>
          error.name === 'ServeOptionsError' &&
          error.option === 'homeDirectory' &&
          error.message.includes('homeDirectory must be an absolute path'),
        homeDirectory
      )
      assert.equal(process.env['QVAC_HOME_DIR'], '/srv/before', homeDirectory)
      assert.equal(process.env['QVAC_APP_NAME'], 'before', homeDirectory)
    }
  })
})
