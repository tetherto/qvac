import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { route } from '@/route'
import { CLI_APP_NAME, SDK_TOOLS_ENTRY, runSdkTools, type SdkToolsEntry } from '@/sdk'

describe('route', () => {
  it('runs `qvac sdk <command>` as the tools, without the sdk argument', () => {
    assert.deepEqual(route(['sdk', 'bundle', 'sdk', '-q']), {
      kind: 'sdk',
      args: ['bundle', 'sdk', '-q']
    })
    assert.deepEqual(route(['sdk']), { kind: 'sdk', args: [] })
    assert.deepEqual(route(['sdk', '--version']), { kind: 'sdk', args: ['--version'] })
  })

  it('shows the help of qvac sdk without a deprecation', () => {
    assert.deepEqual(route([]), { kind: 'sdk', args: [] })
    assert.deepEqual(route(['--help']), { kind: 'sdk', args: ['--help'] })
    assert.deepEqual(route(['-h']), { kind: 'sdk', args: ['-h'] })
    assert.deepEqual(route(['help']), { kind: 'sdk', args: ['help'] })
  })

  it('answers --version itself', () => {
    assert.deepEqual(route(['--version']), { kind: 'version' })
    assert.deepEqual(route(['-V']), { kind: 'version' })
  })

  it('forwards the top-level commands with a deprecation', () => {
    assert.deepEqual(route(['serve', '--openai']), {
      kind: 'deprecated',
      args: ['serve', '--openai']
    })
    assert.deepEqual(route(['--help', 'serve']), {
      kind: 'deprecated',
      args: ['--help', 'serve']
    })
    assert.deepEqual(route(['serve', 'sdk']), { kind: 'deprecated', args: ['serve', 'sdk'] })
  })
})

describe('runSdkTools', () => {
  let saved: string | undefined

  beforeEach(() => {
    saved = process.env['QVAC_APP_NAME']
    delete process.env['QVAC_APP_NAME']
  })

  afterEach(() => {
    if (saved === undefined) delete process.env['QVAC_APP_NAME']
    else process.env['QVAC_APP_NAME'] = saved
  })

  function fakeTools(): { entry: SdkToolsEntry; calls: unknown[] } {
    const calls: unknown[] = []
    return {
      calls,
      entry: {
        runSdkTools(options) {
          calls.push({ ...options, appName: process.env['QVAC_APP_NAME'] })
        }
      }
    }
  }

  it('names the command qvac sdk and runs as the app @qvac/cli', async () => {
    const { entry, calls } = fakeTools()
    await runSdkTools(['fit', '--help'], () => Promise.resolve(entry))
    assert.deepEqual(calls, [{ name: 'qvac sdk', args: ['fit', '--help'], appName: CLI_APP_NAME }])
  })

  it('keeps an app name the user set', async () => {
    process.env['QVAC_APP_NAME'] = 'my-app'
    const { entry, calls } = fakeTools()
    await runSdkTools([], () => Promise.resolve(entry))
    assert.deepEqual(calls, [{ name: 'qvac sdk', args: [], appName: 'my-app' }])
  })

  it('treats a blank app name as unset', async () => {
    process.env['QVAC_APP_NAME'] = '  '
    const { entry, calls } = fakeTools()
    await runSdkTools([], () => Promise.resolve(entry))
    assert.deepEqual(calls, [{ name: 'qvac sdk', args: [], appName: CLI_APP_NAME }])
  })
})

describe('@qvac/sdk-tools', () => {
  it('exports the entry qvac sdk loads', async () => {
    const manifest = JSON.parse(
      await readFile(
        new URL('../../node_modules/@qvac/sdk-tools/package.json', import.meta.url),
        'utf8'
      )
    ) as { name: string; exports: Record<string, string> }
    const subpath = `.${SDK_TOOLS_ENTRY.slice(manifest.name.length)}`
    assert.equal(SDK_TOOLS_ENTRY.startsWith(`${manifest.name}/`), true)
    assert.equal(typeof manifest.exports[subpath], 'string')
  })
})
