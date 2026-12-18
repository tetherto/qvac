import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { Command, CommanderError } from 'commander'
import { registerBundleCommand } from '@/bundle-sdk/command'
import {
  BundleOptionsError,
  backendSelectionFor,
  iosEngineFor,
  otherWorkersFor
} from '@/bundle-sdk/options'

function refuses(option: string, run: () => unknown) {
  assert.throws(
    run,
    (error: unknown) => error instanceof BundleOptionsError && error.option === option
  )
}

describe('bundle sdk --backends', () => {
  it('reads the backends to keep for each host', () => {
    assert.deepEqual(backendSelectionFor(['android-arm64=cpu,vulkan', 'linux-x64= cpu ']), {
      'android-arm64': ['cpu', 'vulkan'],
      'linux-x64': ['cpu']
    })
  })

  it('leaves every backend in place without the flag', () => {
    assert.equal(backendSelectionFor([]), undefined)
  })

  it('refuses a value that names no host or no backend', () => {
    for (const value of ['cpu,vulkan', '=cpu', 'android-arm64=', 'android-arm64=,']) {
      refuses('--backends', () => backendSelectionFor([value]))
    }
  })

  it('refuses a host named twice, whose selections would replace each other', () => {
    refuses('--backends', () => backendSelectionFor(['android-arm64=cpu', 'android-arm64=vulkan']))
  })
})

describe('bundle sdk --other-worker', () => {
  it('reads the name and the bundle path of each worker', () => {
    assert.deepEqual(otherWorkersFor(['sync=workers/sync/index.bundle', 'b=out/a=b.bundle']), [
      { name: 'sync', bundlePath: 'workers/sync/index.bundle' },
      { name: 'b', bundlePath: 'out/a=b.bundle' }
    ])
    assert.equal(otherWorkersFor([]), undefined)
  })

  it('refuses a value that names no worker or no bundle', () => {
    for (const value of ['workers/sync/index.bundle', '=index.bundle', 'sync=']) {
      refuses('--other-worker', () => otherWorkersFor([value]))
    }
  })

  it('gives a worker the folder --other-worker-root names for it', () => {
    assert.deepEqual(
      otherWorkersFor(['sync=workers/sync/index.bundle', 'b=b.bundle'], ['sync=../sync-app']),
      [
        { name: 'sync', bundlePath: 'workers/sync/index.bundle', root: '../sync-app' },
        { name: 'b', bundlePath: 'b.bundle' }
      ]
    )
  })

  it('refuses a root for a worker no --other-worker names', () => {
    refuses('--other-worker-root', () => otherWorkersFor(['sync=index.bundle'], ['other=../x']))
  })
})

describe('bundle sdk --ios-engine', () => {
  it('passes the engine to a react-native bundle', () => {
    assert.equal(iosEngineFor('react-native', 'v8'), 'v8')
    assert.equal(iosEngineFor('react-native', 'javascriptcore'), 'javascriptcore')
  })

  it('leaves the engine to the SDK default without the flag', () => {
    assert.equal(iosEngineFor('react-native', undefined), undefined)
    assert.equal(iosEngineFor('bare-sidecar', undefined), undefined)
  })

  it('refuses the flag for a target that has no iOS worker', () => {
    for (const target of ['bare-sidecar', 'pear-runtime']) {
      assert.throws(
        () => iosEngineFor(target, 'v8'),
        (error: unknown) =>
          error instanceof BundleOptionsError &&
          error.option === '--ios-engine' &&
          error.message.includes(target)
      )
    }
  })

  it('rejects an engine Bare Kit cannot run', async () => {
    const program = new Command().exitOverride().configureOutput({ writeErr: () => {} })
    registerBundleCommand(program)

    await assert.rejects(
      program.parseAsync(['bundle', 'sdk', '--ios-engine', 'hermes'], { from: 'user' }),
      (error: unknown) =>
        error instanceof CommanderError && error.code === 'commander.invalidArgument'
    )
  })

  it('bundles the SDK from `bundle` alone', async () => {
    const program = new Command().exitOverride().configureOutput({ writeErr: () => {} })
    registerBundleCommand(program)

    // The sdk command's own option check proves `bundle` routed to it.
    await assert.rejects(
      program.parseAsync(['bundle', '--ios-engine', 'hermes'], { from: 'user' }),
      (error: unknown) =>
        error instanceof CommanderError && error.code === 'commander.invalidArgument'
    )
  })
})
