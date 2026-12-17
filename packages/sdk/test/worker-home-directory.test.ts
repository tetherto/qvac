import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'brittle'
import { heartbeat } from '@/client/api/heartbeat'
import { close } from '@/client/rpc/rpc-client'

const ENV_KEYS = [
  'QVAC_HOME_DIR',
  'QVAC_CONFIG_PATH',
  'SNAP_USER_COMMON',
  'HOME',
  'USERPROFILE',
  'QVAC_WORKER_PATH',
  'QVAC_TEST_SPAWN_MARKER'
] as const

// Points every candidate home at its own folder under a fresh root, so the
// folder that gets `.qvac/.cache.lock` shows which one the worker was given.
function setup(t: { teardown: (fn: () => Promise<void>) => void }) {
  const root = mkdtempSync(join(tmpdir(), 'qvac-home-dir-'))
  const saved = ENV_KEYS.map((key) => [key, process.env[key]] as const)
  t.teardown(async function () {
    try {
      await close()
    } catch {}
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(root, { recursive: true, force: true })
  })
  for (const key of ENV_KEYS) delete process.env[key]

  const dirs = {
    config: join(root, 'config-home'),
    env: join(root, 'env-home'),
    snap: join(root, 'snap-common'),
    home: join(root, 'user-home')
  }
  process.env['QVAC_HOME_DIR'] = dirs.env
  process.env['SNAP_USER_COMMON'] = dirs.snap
  // os.homedir() reads HOME on POSIX and USERPROFILE on Windows.
  process.env['HOME'] = dirs.home
  process.env['USERPROFILE'] = dirs.home

  const writeConfig = (config: object) => {
    const configPath = join(root, 'qvac.config.json')
    writeFileSync(configPath, JSON.stringify(config))
    process.env['QVAC_CONFIG_PATH'] = configPath
  }
  const hasLock = (dir: string) => existsSync(join(dir, '.qvac', '.cache.lock'))
  // A worker that records that it ran, then fails. Which error a start that
  // spawns it reports first, WORKER_STARTUP_FAILED or CONFIG_VALIDATION_FAILED,
  // depends on timing, so only the marker file shows whether a worker started.
  const marker = join(root, 'worker-spawned')
  const useMarkerWorker = () => {
    process.env['QVAC_WORKER_PATH'] = fileURLToPath(
      new URL('./fixtures/spawn-marker-worker.mjs', import.meta.url)
    )
    process.env['QVAC_TEST_SPAWN_MARKER'] = marker
  }
  const wasSpawned = () => existsSync(marker)
  return { dirs, writeConfig, hasLock, useMarkerWorker, wasSpawned }
}

void test('the worker keeps .qvac under QVAC_HOME_DIR over SNAP_USER_COMMON and HOME', async function (t) {
  t.timeout(30_000)
  const { dirs, hasLock } = setup(t)

  await heartbeat()
  t.ok(hasLock(dirs.env), 'lock is under QVAC_HOME_DIR')
  t.absent(existsSync(join(dirs.snap, '.qvac')), 'SNAP_USER_COMMON stays unused')
  t.absent(existsSync(join(dirs.home, '.qvac')), 'HOME stays unused')
})

void test('a relative QVAC_HOME_DIR is resolved against the working folder', async function (t) {
  t.timeout(30_000)
  const { dirs, hasLock } = setup(t)
  process.env['QVAC_HOME_DIR'] = basename(dirs.env)
  const cwd = process.cwd()
  process.chdir(dirname(dirs.env))
  try {
    await heartbeat()
  } finally {
    process.chdir(cwd)
  }
  t.ok(hasLock(dirs.env), 'lock is under the working folder joined with QVAC_HOME_DIR')
  t.absent(existsSync(join(dirs.snap, '.qvac')), 'SNAP_USER_COMMON stays unused')
  t.absent(existsSync(join(dirs.home, '.qvac')), 'HOME stays unused')
})

void test('the worker keeps .qvac under the config homeDirectory over QVAC_HOME_DIR', async function (t) {
  t.timeout(30_000)
  const { dirs, writeConfig, hasLock } = setup(t)
  writeConfig({ homeDirectory: dirs.config })

  await heartbeat()
  t.ok(hasLock(dirs.config), 'lock is under homeDirectory')
  t.absent(existsSync(join(dirs.env, '.qvac')), 'QVAC_HOME_DIR stays unused')
})

void test('a relative homeDirectory is refused with CONFIG_VALIDATION_FAILED before a worker starts', async function (t) {
  t.timeout(30_000)
  const { dirs, writeConfig, useMarkerWorker, wasSpawned } = setup(t)
  writeConfig({ homeDirectory: '~/qvac-home' })
  useMarkerWorker()

  const error = (await heartbeat().then(
    () => null,
    (e: unknown) => e
  )) as { name?: string } | null
  t.is(error?.name, 'CONFIG_VALIDATION_FAILED')
  t.absent(wasSpawned(), 'no worker was started')
  for (const dir of Object.values(dirs)) {
    t.absent(existsSync(join(dir, '.qvac')), `${dir} stays unused`)
  }
})
