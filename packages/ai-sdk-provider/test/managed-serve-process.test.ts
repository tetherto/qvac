import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  CliNotFoundError,
  ServeExitedError,
  ServeStartTimeoutError
} from '../src/managed/errors.js'
import { isProcessAlive } from '../src/managed/registry.js'
import {
  MANAGED_SERVE_APP_NAME,
  resolveServeCommand,
  serveAppName,
  serveEnv,
  spawnServe,
  stopServe,
  writeApiKeyFile
} from '../src/managed/serve-process.js'
import {
  fakeServeSkip as skip,
  makeFakeServe,
  setAppNameFile,
  setArgvFile,
  setBehavior
} from './helpers/fake-serve.js'

const API_KEY = 'managed-test-key'

test(
  'spawnServe brings up a healthy serve, reports coordinates, then stopServe terminates it',
  { skip },
  async () => {
    const fake = await makeFakeServe()
    setBehavior('healthy')
    try {
      const serve = await spawnServe({
        apiKey: API_KEY,
        configPath: 'unused.json',
        serveBinPath: fake.binPath,
        startTimeoutMs: 10_000
      })

      assert.ok(serve.port > 0)
      assert.ok(serve.pid > 0)
      assert.equal(serve.baseURL, `http://127.0.0.1:${serve.port}/v1`)
      assert.equal(isProcessAlive(serve.pid), true)

      const res = await fetch(`${serve.baseURL}/models`, {
        headers: { authorization: `Bearer ${API_KEY}` }
      })
      assert.equal(res.status, 200)

      await stopServe(serve.child)
      await new Promise((r) => setTimeout(r, 200))
      assert.equal(isProcessAlive(serve.pid), false)

      // stopServe is idempotent.
      await stopServe(serve.child)
    } finally {
      setBehavior(undefined)
      await fake.cleanup()
    }
  }
)

test('spawnServe launches the serve with --openai --no-default', { skip }, async () => {
  const fake = await makeFakeServe()
  const dir = await mkdtemp(join(tmpdir(), 'qvac-argv-'))
  const argvFile = join(dir, 'argv.json')
  setBehavior('healthy')
  setArgvFile(argvFile)
  try {
    const serve = await spawnServe({
      apiKey: API_KEY,
      configPath: 'unused.json',
      serveBinPath: fake.binPath,
      startTimeoutMs: 10_000
    })

    const argv = JSON.parse(await readFile(argvFile, 'utf8')) as string[]

    // Bare `--openai` would also mount the QVAC surface; this provider only
    // speaks /v1/*, so the pair has to stay together.
    assert.equal(argv[0], 'serve')
    assert.equal(argv[1], '--openai')
    assert.equal(argv[2], '--no-default')
    assert.equal(argv.includes('openai'), false)
    // The serve picks its own port and reports it on the pipe we own.
    assert.equal(argv[argv.indexOf('--port') + 1], '0')
    assert.equal(argv[argv.indexOf('--ready-fd') + 1], '3')

    await stopServe(serve.child)
  } finally {
    setArgvFile(undefined)
    setBehavior(undefined)
    await fake.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})

test(
  'spawnServe throws ServeStartTimeoutError when the serve never gets healthy',
  { skip },
  async () => {
    const fake = await makeFakeServe()
    setBehavior('never-listen')
    try {
      await assert.rejects(
        spawnServe({
          apiKey: API_KEY,
          configPath: 'unused.json',
          serveBinPath: fake.binPath,
          startTimeoutMs: 600
        }),
        (err: unknown) => {
          assert.ok(err instanceof ServeStartTimeoutError)
          assert.equal(err.code, 'SERVE_START_TIMEOUT')
          return true
        }
      )
    } finally {
      setBehavior(undefined)
      await fake.cleanup()
    }
  }
)

test(
  'spawnServe throws ServeExitedError when the serve exits before health',
  { skip },
  async () => {
    const fake = await makeFakeServe()
    setBehavior('exit-immediately')
    try {
      await assert.rejects(
        spawnServe({
          apiKey: API_KEY,
          configPath: 'unused.json',
          serveBinPath: fake.binPath,
          startTimeoutMs: 5_000
        }),
        (err: unknown) => {
          assert.ok(err instanceof ServeExitedError)
          assert.equal(err.code, 'SERVE_EXITED')
          assert.equal(err.exitCode, 3)
          return true
        }
      )
    } finally {
      setBehavior(undefined)
      await fake.cleanup()
    }
  }
)

test('stopServe escalates to SIGKILL when SIGTERM is ignored', { skip }, async () => {
  const fake = await makeFakeServe()
  setBehavior('ignore-sigterm')
  try {
    const serve = await spawnServe({
      apiKey: API_KEY,
      configPath: 'unused.json',
      serveBinPath: fake.binPath,
      startTimeoutMs: 10_000
    })
    assert.equal(isProcessAlive(serve.pid), true)

    await stopServe(serve.child, 300)
    await new Promise((r) => setTimeout(r, 200))
    assert.equal(isProcessAlive(serve.pid), false)
  } finally {
    setBehavior(undefined)
    await fake.cleanup()
  }
})

test(
  "stopServe reaps the serve's whole process group, not just the serve pid",
  { skip },
  async () => {
    const fake = await makeFakeServe()
    setBehavior('spawn-stubborn-worker')
    const dir = await mkdtemp(join(tmpdir(), 'qvac-worker-'))
    const pidFile = join(dir, 'worker.pid')
    process.env['FAKE_WORKER_PIDFILE'] = pidFile
    let workerPid = 0
    try {
      const serve = await spawnServe({
        apiKey: API_KEY,
        configPath: 'unused.json',
        serveBinPath: fake.binPath,
        startTimeoutMs: 10_000
      })

      // The fake serve spawned a stubborn grandchild (the bare-worker analogue)
      // and recorded its pid before it began listening.
      workerPid = Number((await readFile(pidFile, 'utf8')).trim())
      assert.ok(workerPid > 0)
      assert.equal(isProcessAlive(serve.pid), true)
      assert.equal(isProcessAlive(workerPid), true)

      // Serve and worker both ignore SIGTERM, so teardown escalates to a SIGKILL
      // of the whole process GROUP. Without group signalling the worker (a
      // grandchild) would survive the serve and orphan.
      await stopServe(serve.child, 300)
      await new Promise((r) => setTimeout(r, 300))
      assert.equal(isProcessAlive(serve.pid), false)
      assert.equal(
        isProcessAlive(workerPid),
        false,
        'bare-worker analogue must die with the serve group'
      )
    } finally {
      // Safety net so a regression (group-kill not reaching the worker) can't leak.
      if (workerPid > 0 && isProcessAlive(workerPid)) {
        try {
          process.kill(workerPid, 'SIGKILL')
        } catch {
          // already gone
        }
      }
      delete process.env['FAKE_WORKER_PIDFILE']
      setBehavior(undefined)
      await rm(dir, { recursive: true, force: true })
      await fake.cleanup()
    }
  }
)

test('the serve credential is kept out of argv when the CLI can read it from a file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'qvac-serve-key-'))
  try {
    const configPath = join(dir, 'qvac.config.json')
    const keyPath = writeApiKeyFile(configPath, API_KEY)

    assert.equal(await readFile(keyPath, 'utf8'), API_KEY)
    assert.equal((await stat(keyPath)).mode & 0o777, 0o600)

    // A recovery respawn reuses the same path, where `mode` on write is ignored.
    await writeFile(keyPath, 'stale', { mode: 0o644 })
    writeApiKeyFile(configPath, API_KEY)
    assert.equal((await stat(keyPath)).mode & 0o777, 0o600)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a serve binary we cannot version keeps the argv credential form', () => {
  // An older binary rejects `--api-key-file` outright and would never start, so
  // an unversionable binary must not be handed the newer flag.
  for (const bin of ['/opt/custom/qvac-sdk', '/opt/custom/qvac-serve']) {
    assert.deepEqual(resolveServeCommand(bin), { command: bin, baseArgs: [], apiKeyFile: false })
  }
})

test('the resolved serve runs the @qvac/sdk-tools bin through the current runtime', () => {
  // The optional peer is absent from an npm install of this package alone.
  let resolved: ReturnType<typeof resolveServeCommand>
  try {
    resolved = resolveServeCommand()
  } catch (err) {
    assert.ok(err instanceof CliNotFoundError)
    assert.match(err.message, /@qvac\/sdk-tools/)
    return
  }
  const { command, baseArgs } = resolved
  assert.equal(command, process.execPath)
  assert.equal(baseArgs.length, 1)
  assert.match(String(baseArgs[0]), /sdk-tools[/\\]dist[/\\]index\.js$/)
})

test('the @qvac/sdk-tools peer stands in for a serveBinPath naming the @qvac/cli bin', async () => {
  // Resolution follows symlinks, and tmpdir() is one on macOS.
  const root = await realpath(await mkdtemp(join(tmpdir(), 'qvac-cli-bin-')))
  try {
    const tools = join(root, 'provider', 'node_modules', '@qvac', 'sdk-tools')
    await mkdir(join(tools, 'dist'), { recursive: true })
    await writeFile(join(tools, 'dist', 'index.js'), '')
    await writeFile(
      join(tools, 'package.json'),
      JSON.stringify({ name: '@qvac/sdk-tools', bin: { 'qvac-sdk': './dist/index.js' } })
    )
    const withPeer = join(root, 'provider', 'index.js')
    for (const bin of ['qvac', '/usr/local/bin/qvac', 'C:\\npm\\qvac.cmd']) {
      assert.deepEqual(resolveServeCommand(bin, withPeer), {
        command: process.execPath,
        baseArgs: [join(tools, 'dist', 'index.js')],
        apiKeyFile: true
      })
    }

    // Without the peer, the `qvac` bin runs as given.
    const withoutPeer = join(root, 'empty', 'index.js')
    assert.deepEqual(resolveServeCommand('/usr/local/bin/qvac', withoutPeer), {
      command: '/usr/local/bin/qvac',
      baseArgs: [],
      apiKeyFile: false
    })
    assert.throws(() => resolveServeCommand(undefined, withoutPeer), CliNotFoundError)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('the serve keeps the @qvac/cli app name unless the caller sets one', () => {
  assert.equal(serveEnv({})['QVAC_APP_NAME'], MANAGED_SERVE_APP_NAME)
  assert.equal(serveEnv({ QVAC_APP_NAME: '  ' })['QVAC_APP_NAME'], MANAGED_SERVE_APP_NAME)
  assert.equal(serveEnv({ QVAC_APP_NAME: 'my-app' })['QVAC_APP_NAME'], 'my-app')
  assert.equal(serveAppName({}), MANAGED_SERVE_APP_NAME)
  assert.equal(serveAppName({ QVAC_APP_NAME: '  ' }), MANAGED_SERVE_APP_NAME)
  assert.equal(serveAppName({ QVAC_APP_NAME: 'my-app' }), 'my-app')
})

test('spawnServe uses the pinned app name over a later QVAC_APP_NAME', { skip }, async () => {
  const fake = await makeFakeServe()
  const dir = await mkdtemp(join(tmpdir(), 'qvac-app-name-'))
  const appNameFile = join(dir, 'app-name')
  const previous = process.env['QVAC_APP_NAME']
  process.env['QVAC_APP_NAME'] = 'later-app'
  setBehavior('healthy')
  setAppNameFile(appNameFile)
  try {
    const serve = await spawnServe({
      apiKey: API_KEY,
      configPath: 'unused.json',
      serveBinPath: fake.binPath,
      startTimeoutMs: 10_000,
      appName: MANAGED_SERVE_APP_NAME
    })
    assert.equal(await readFile(appNameFile, 'utf8'), MANAGED_SERVE_APP_NAME)
    await stopServe(serve.child)
  } finally {
    if (previous === undefined) delete process.env['QVAC_APP_NAME']
    else process.env['QVAC_APP_NAME'] = previous
    setAppNameFile(undefined)
    setBehavior(undefined)
    await fake.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})

test('spawnServe starts the serve under the @qvac/cli app name', { skip }, async () => {
  const fake = await makeFakeServe()
  const dir = await mkdtemp(join(tmpdir(), 'qvac-app-name-'))
  const appNameFile = join(dir, 'app-name')
  const previous = process.env['QVAC_APP_NAME']
  delete process.env['QVAC_APP_NAME']
  setBehavior('healthy')
  setAppNameFile(appNameFile)
  try {
    const serve = await spawnServe({
      apiKey: API_KEY,
      configPath: 'unused.json',
      serveBinPath: fake.binPath,
      startTimeoutMs: 10_000
    })
    assert.equal(await readFile(appNameFile, 'utf8'), '@qvac/cli')
    await stopServe(serve.child)
  } finally {
    if (previous === undefined) delete process.env['QVAC_APP_NAME']
    else process.env['QVAC_APP_NAME'] = previous
    setAppNameFile(undefined)
    setBehavior(undefined)
    await fake.cleanup()
    await rm(dir, { recursive: true, force: true })
  }
})
