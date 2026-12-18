import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  SERVE_APP_NAME,
  buildQvacLaunch,
  createLocalServiceServeConfig,
  ensureQvacServe,
  formatSpawnError,
  loadApiKey,
  prepareLocalServiceLaunch,
  resolveQvacServe,
  serveEnv,
  stopQvacServe,
  type LocalServiceOptions
} from '../src/local-service.ts'
import {
  fakeQvacSkip as skip,
  makeFakeQvac,
  setFakeQvacEnv,
  startSquatter
} from './helpers/fake-qvac.ts'

const VALID_KEY = 'abcdefghijklmnopqrstuvwxyzABCDE_'

function serviceOptions(overrides: Partial<LocalServiceOptions> = {}): LocalServiceOptions {
  return {
    qvacCommand: '/usr/local/bin/qvac-sdk',
    apiKeyFile: '/tmp/qvac-openclaw/api-key',
    model: 'qwen3.5-9b',
    host: '127.0.0.1',
    port: 0,
    ctxSize: 32768,
    reasoningBudget: -1,
    tools: true,
    readyTimeoutMs: 10_000,
    ...overrides
  }
}

function withKeyFile(fn: (keyFile: string, dir: string) => void | Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'qvac-openclaw-key-'))
  const keyFile = join(dir, 'api-key')
  writeFileSync(keyFile, VALID_KEY, { mode: 0o600 })
  return Promise.resolve(fn(keyFile, dir)).finally(() =>
    rmSync(dir, { recursive: true, force: true })
  )
}

// `os.tmpdir()` re-reads TMPDIR on every call, so pointing it at an empty
// directory makes the launcher's temp-config bookkeeping directly observable.
// `scratch` stays outside it so test fixtures don't count as launcher leftovers.
async function withIsolatedTmpdir(
  fn: (paths: { tmpRoot: string; scratch: string }) => Promise<void> | void
): Promise<void> {
  const previous = process.env['TMPDIR']
  const tmpRoot = mkdtempSync(join(tmpdir(), 'qvac-openclaw-tmproot-'))
  const scratch = mkdtempSync(join(tmpdir(), 'qvac-openclaw-scratch-'))
  process.env['TMPDIR'] = tmpRoot
  try {
    await fn({ tmpRoot, scratch })
  } finally {
    if (previous === undefined) delete process.env['TMPDIR']
    else process.env['TMPDIR'] = previous
    rmSync(tmpRoot, { recursive: true, force: true })
    rmSync(scratch, { recursive: true, force: true })
  }
}

test('serve config and launch args come from the OpenClaw options', async () => {
  await withKeyFile((apiKeyFile) => {
    const options = serviceOptions({
      apiKeyFile,
      port: 11500,
      ctxSize: 65536,
      reasoningBudget: 0,
      tools: false
    })

    assert.deepEqual(createLocalServiceServeConfig(options).serve.models['qwen3.5-9b'], {
      model: 'QWEN3_5_9B_MULTIMODAL_Q4_K_M',
      preload: true,
      default: true,
      config: { ctxSize: 65536, reasoningBudget: 0, tools: false }
    })

    assert.deepEqual(buildQvacLaunch(options, '/tmp/qvac-openclaw/qvac.config.json').args, [
      'serve',
      '--openai',
      '--no-default',
      '--config',
      '/tmp/qvac-openclaw/qvac.config.json',
      '--host',
      '127.0.0.1',
      '--port',
      '11500',
      '--ready-fd',
      '3',
      '--model',
      'qwen3.5-9b',
      '--api-key',
      VALID_KEY
    ])
  })
})

test('serve config resolves the GPT-OSS friendly id to its SDK constant', () => {
  const config = createLocalServiceServeConfig(serviceOptions({ model: 'gpt-oss-20b' }))
  assert.deepEqual(config.serve.models['gpt-oss-20b'], {
    model: 'GPT_OSS_20B_INST_Q4_K_M',
    preload: true,
    default: true,
    config: { ctxSize: 32768, reasoningBudget: -1, tools: true }
  })
})

test('unsafe key-file contents are rejected', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qvac-openclaw-local-service-test-'))
  const keyFile = join(dir, 'api-key')

  for (const value of [
    'short',
    'abcdefghijklmnopqrstuvwxyzABCDE!',
    'abcdefghijklmnopqrstuvwxyzABCD🙂',
    'abcdefghijklmnopqrstuvwxyzABCD\u0000',
    '--modelabcdefghijklmnopqrstuvwxyz'
  ]) {
    writeFileSync(keyFile, value, { mode: 0o600 })
    assert.throws(() => loadApiKey(keyFile), /must be 32-128 base64url characters/)
  }

  rmSync(dir, { recursive: true })
})

test('the key file is re-validated on every read', async () => {
  await withKeyFile((keyFile, dir) => {
    assert.equal(loadApiKey(keyFile), VALID_KEY)

    // Onboarding wrote a private regular file, but the path is long-lived and
    // whatever sits there at launch time is what gets trusted.
    const link = join(dir, 'linked-key')
    symlinkSync(keyFile, link)
    assert.throws(() => loadApiKey(link), /must be a regular file/)

    const loose = join(dir, 'loose-key')
    writeFileSync(loose, VALID_KEY, { mode: 0o644 })
    assert.throws(() => loadApiKey(loose), /readable beyond its owner/)
  })
})

test('launch preparation leaves no temp config directory when the key file is unusable', async () => {
  await withIsolatedTmpdir(({ tmpRoot, scratch }) => {
    const keyFile = join(scratch, 'api-key')
    const options = serviceOptions({ apiKeyFile: keyFile })

    assert.throws(() => prepareLocalServiceLaunch(options))
    assert.deepEqual(readdirSync(tmpRoot), [], 'no temp config dir after a missing key file')

    writeFileSync(keyFile, 'short', { mode: 0o600 })
    assert.throws(() => prepareLocalServiceLaunch(options), /must be 32-128 base64url characters/)
    assert.deepEqual(readdirSync(tmpRoot), [], 'no temp config dir after an invalid key file')
  })
})

test('launch preparation cleans up its temp config directory', async () => {
  await withIsolatedTmpdir(({ tmpRoot, scratch }) => {
    const keyFile = join(scratch, 'api-key')
    writeFileSync(keyFile, VALID_KEY, { mode: 0o600 })
    const options = serviceOptions({ apiKeyFile: keyFile })

    const launch = prepareLocalServiceLaunch(options)
    assert.equal(readdirSync(tmpRoot).length, 1)
    const expected = buildQvacLaunch(options, launch.configPath)
    assert.equal(launch.command, expected.command)
    assert.deepEqual(launch.args, expected.args)

    launch.cleanup()
    assert.deepEqual(readdirSync(tmpRoot), [], 'cleanup removes the temp config dir')
    // Stop and child exit can both run cleanup.
    launch.cleanup()
  })
})

test('spawn errors are formatted without args or secret-bearing properties', () => {
  const error = Object.assign(new Error('spawn qvac ENOENT'), {
    code: 'ENOENT',
    syscall: 'spawn qvac',
    spawnargs: ['serve', '--openai', '--no-default', '--api-key', VALID_KEY]
  })

  const formatted = formatSpawnError(error, '/usr/local/bin/qvac')
  assert.equal(
    formatted,
    'Failed to start QVAC service: code=ENOENT syscall=spawn qvac command=/usr/local/bin/qvac'
  )
  assert.doesNotMatch(formatted, /abcdefghijklmnopqrstuvwxyzABCDE_|spawnargs/)
})

test('a custom command keeps the key on argv, since its version is unknowable', async () => {
  const custom = resolveQvacServe('/opt/custom/qvac-sdk')
  assert.equal(custom.supportsApiKeyFile, false)
  assert.equal(custom.command, '/opt/custom/qvac-sdk')
  assert.deepEqual(custom.baseArgs, [])

  await withKeyFile((apiKeyFile, dir) => {
    const launch = buildQvacLaunch(
      serviceOptions({ qvacCommand: '/opt/custom/qvac-sdk', apiKeyFile }),
      join(dir, 'qvac.config.json')
    )
    assert.equal(launch.command, '/opt/custom/qvac-sdk')
    assert.ok(launch.args.includes('--api-key'), 'the fallback still authenticates the serve')
    assert.equal(launch.args.includes('--api-key-file'), false)
  })
})

test('the default command runs the @qvac/sdk-tools installed beside the plugin', async () => {
  // A bare `qvac-sdk` off PATH can be an unrelated older global install.
  const resolved = resolveQvacServe('qvac-sdk')
  assert.equal(resolved.command, process.execPath)
  assert.equal(resolved.baseArgs.length, 1)
  assert.match(String(resolved.baseArgs[0]), /sdk-tools[/\\]dist[/\\]index\.js$/)
  assert.equal(resolved.supportsApiKeyFile, true)

  await withKeyFile((apiKeyFile, dir) => {
    const options = serviceOptions({ qvacCommand: 'qvac-sdk', apiKeyFile })
    const launch = buildQvacLaunch(options, join(dir, 'qvac.config.json'))
    assert.equal(launch.command, resolved.command)
    assert.equal(launch.args[1], 'serve')
    assert.ok(launch.args.includes('--ready-fd'))
    assert.equal(launch.args[launch.args.indexOf('--api-key-file') + 1], apiKeyFile)
    assert.equal(launch.args.includes('--api-key'), false)
  })
})

test('a qvac command, bare or as a path, still runs the bundled serve', () => {
  const bundled = resolveQvacServe('qvac-sdk')
  assert.deepEqual(resolveQvacServe('qvac'), bundled)
  assert.deepEqual(resolveQvacServe('/usr/local/bin/qvac'), bundled)
  assert.deepEqual(resolveQvacServe('C:\\Users\\me\\AppData\\Roaming\\npm\\qvac.cmd'), bundled)
  assert.equal(resolveQvacServe('/opt/custom/qvac-dev').command, '/opt/custom/qvac-dev')
})

test('the serve keeps the @qvac/cli app name unless the caller sets one', () => {
  assert.equal(SERVE_APP_NAME, '@qvac/cli')
  assert.equal(serveEnv({})['QVAC_APP_NAME'], '@qvac/cli')
  assert.equal(serveEnv({ QVAC_APP_NAME: ' ' })['QVAC_APP_NAME'], '@qvac/cli')
  assert.equal(serveEnv({ QVAC_APP_NAME: 'my-app' })['QVAC_APP_NAME'], 'my-app')
})

test('ensureQvacServe returns the port its own serve reported', { skip }, async () => {
  const fake = makeFakeQvac()
  try {
    await withKeyFile(async (apiKeyFile) => {
      const options = serviceOptions({ qvacCommand: fake.command, apiKeyFile })
      const serve = await ensureQvacServe(options)
      assert.match(serve.baseUrl, /^http:\/\/127\.0\.0\.1:\d+\/v1$/)
      assert.ok(!serve.baseUrl.endsWith(':0/v1'))

      const res = await fetch(`${serve.baseUrl}/models`, {
        headers: { authorization: `Bearer ${VALID_KEY}` }
      })
      assert.equal(res.status, 200)

      assert.equal((await ensureQvacServe(options)).pid, serve.pid, 'reuses the running serve')
      const restarted = await ensureQvacServe({ ...options, model: 'qwen3.5-4b' })
      assert.notEqual(restarted.pid, serve.pid, 'restarts when the launch options change')
    })
  } finally {
    stopQvacServe()
    fake.cleanup()
  }
})

test('ensureQvacServe starts the serve under the @qvac/cli app name', { skip }, async () => {
  const fake = makeFakeQvac()
  const dir = mkdtempSync(join(tmpdir(), 'qvac-openclaw-app-name-'))
  const appNameFile = join(dir, 'app-name')
  const previous = process.env['QVAC_APP_NAME']
  delete process.env['QVAC_APP_NAME']
  setFakeQvacEnv('APP_NAME_FILE', appNameFile)
  try {
    await withKeyFile(async (apiKeyFile) => {
      await ensureQvacServe(serviceOptions({ qvacCommand: fake.command, apiKeyFile }))
    })
    assert.equal(readFileSync(appNameFile, 'utf8'), '@qvac/cli')
  } finally {
    if (previous === undefined) delete process.env['QVAC_APP_NAME']
    else process.env['QVAC_APP_NAME'] = previous
    setFakeQvacEnv('APP_NAME_FILE', undefined)
    stopQvacServe()
    fake.cleanup()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a squatter on a pinned port receives nothing and the start fails', { skip }, async () => {
  const fake = makeFakeQvac()
  const squatter = await startSquatter()
  try {
    await withKeyFile(async (apiKeyFile) => {
      await assert.rejects(
        ensureQvacServe(
          serviceOptions({ qvacCommand: fake.command, apiKeyFile, port: squatter.port })
        ),
        /exited before it was ready/
      )
    })
    assert.deepEqual(squatter.requests, [])
  } finally {
    stopQvacServe()
    await squatter.close()
    fake.cleanup()
  }
})

test('a ready line naming another process is not trusted', { skip }, async () => {
  const fake = makeFakeQvac()
  setFakeQvacEnv('BEHAVIOR', 'wrong-pid')
  try {
    await withKeyFile(async (apiKeyFile) => {
      await assert.rejects(
        ensureQvacServe(
          serviceOptions({ qvacCommand: fake.command, apiKeyFile, readyTimeoutMs: 1500 })
        ),
        /did not report its port/
      )
    })
  } finally {
    setFakeQvacEnv('BEHAVIOR', undefined)
    stopQvacServe()
    fake.cleanup()
  }
})

test('a serve without --ready-fd fails closed with an upgrade hint', { skip }, async () => {
  const fake = makeFakeQvac()
  const dir = mkdtempSync(join(tmpdir(), 'qvac-openclaw-argv-'))
  const argvFile = join(dir, 'argv.json')
  setFakeQvacEnv('BEHAVIOR', 'no-ready-fd')
  setFakeQvacEnv('ARGV_FILE', argvFile)
  try {
    await withKeyFile(async (apiKeyFile) => {
      await assert.rejects(
        ensureQvacServe(serviceOptions({ qvacCommand: fake.command, apiKeyFile })),
        (error: unknown) =>
          error instanceof Error &&
          error.message.includes('cannot report the port it bound') &&
          error.message.includes('Install @qvac/sdk-tools')
      )
    })
    assert.ok((JSON.parse(readFileSync(argvFile, 'utf8')) as string[]).includes('--ready-fd'))
  } finally {
    setFakeQvacEnv('BEHAVIOR', undefined)
    setFakeQvacEnv('ARGV_FILE', undefined)
    stopQvacServe()
    fake.cleanup()
    rmSync(dir, { recursive: true, force: true })
  }
})
