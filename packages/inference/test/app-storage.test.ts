import test from 'brittle'
import fs from 'bare-fs'
import path from 'bare-path'
import { AbortController } from 'bare-abort-controller'
import { QVACRegistryClient } from '@qvac/registry-client'
import {
  appFolderName,
  getAppDir,
  getAppName,
  getRunDir,
  isAppRunning,
  isRunDirHeld,
  listRunDirs,
  readAppInfo,
  releaseRunSlot,
  removeRunDir,
  tryLockFile,
  unlockAndClose
} from '@/runtime/app-storage'
import { sleep, startChild, stubRegistryOpen, useTempHome, waitUntil } from './fixtures/app-home'
import { acquireRegistryClient, hasActiveRegistryClient } from '@/runtime/registry-client'
import { close as closeEngine } from '@/runtime/lifecycle'
import { getKVCacheDir } from '@/utils/cache/paths'
import { DEFAULT_REGISTRY_CORE_KEY } from '@/constants/index'

test('appFolderName: maps an app name to a safe folder', (t) => {
  t.is(appFolderName('my-app'), 'my-app', 'a package name is its own folder')
  t.is(appFolderName('@qvac/cli'), 'qvac+cli', 'a scoped package keeps its scope')
  t.is(appFolderName('my_script.py'), 'my_script.py')

  const hashed = /^[A-Za-z0-9._+-]+-[0-9a-f]{16}$/
  for (const name of ['my app/../x', '..', '.hidden', 'CON', 'con.txt', 'App.', 'MyApp', '']) {
    const folder = appFolderName(name)
    t.ok(hashed.test(folder), `${JSON.stringify(name)} -> ${folder}`)
    t.absent(folder.startsWith('.'), 'never a dot folder')
  }
  t.is(appFolderName('a'.repeat(300)).length, 100, 'a long name is shortened')
  t.is(appFolderName('MyApp'), appFolderName(' MyApp '), 'surrounding spaces are ignored')
  for (const name of ['aux.py', 'nul.txt', 'COM1.js', 'con.']) {
    const folder = appFolderName(name)
    t.absent(/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(folder), `${name} -> ${folder}`)
  }
})

test('appFolderName: distinct names never share a folder', (t) => {
  const names = [
    'my app.py',
    'my_app.py',
    'MyApp',
    'myapp',
    'qvac+cli',
    '@qvac/cli',
    '.hidden',
    '_.hidden',
    'a'.repeat(300),
    'a'.repeat(299) + 'b',
    'com.example.Main',
    'com.example.main',
    'app.',
    'app'
  ]
  const folders = new Map<string, string>()
  for (const name of names) {
    const folder = appFolderName(name)
    // Compared without case: macOS and Windows folders ignore it.
    const key = folder.toLowerCase()
    t.absent(folders.has(key), `${name} and ${folders.get(key)} share ${folder}`)
    folders.set(key, name)
  }
})

test('run folder: a process takes the lowest free one and records when the app ran', async (t) => {
  useTempHome(t)
  const runDir = getRunDir()
  t.is(path.basename(runDir), '0')
  t.is(path.dirname(path.dirname(runDir)), getAppDir())
  t.ok(isRunDirHeld(runDir), 'this process holds it')
  t.ok(isAppRunning(getAppDir()), 'the app counts as running')

  const info = readAppInfo(getAppDir())
  t.is(info?.name, getAppName())
  t.ok(info?.lastRunAt && Date.now() - Date.parse(info.lastRunAt) < 60_000, 'last run is recorded')

  releaseRunSlot()
  t.absent(isRunDirHeld(runDir), 'released')
  t.absent(isAppRunning(getAppDir()))
  t.is(getRunDir(), runDir, 'the same process returns to the same folder')
})

test('run folder: scene packs a crashed process left are cleared when the folder is taken', async (t) => {
  useTempHome(t)
  const leftover = path.join(getAppDir(), 'run', '0', 'world-scenes', 'orphan.safetensors')
  fs.mkdirSync(path.dirname(leftover), { recursive: true })
  fs.writeFileSync(leftover, 'x')
  getRunDir()
  t.absent(fs.existsSync(leftover))
})

test('KV caches sit under the app', async (t) => {
  useTempHome(t)
  t.is(getKVCacheDir(), path.join(getAppDir(), 'kv-cache'))
})

test('registry store: processes of one app each open their own store without waiting', async (t) => {
  const home = useTempHome(t)
  stubRegistryOpen(t)
  const app = getAppName()

  await acquireRegistryClient()
  const ownRunDir = getRunDir()
  t.ok(
    fs.existsSync(path.join(ownRunDir, 'registry-corestore', DEFAULT_REGISTRY_CORE_KEY)),
    'the store sits in the run folder'
  )

  const started = Date.now()
  const first = startChild(t, 'registry', home, app, 20_000)
  const second = startChild(t, 'registry', home, app, 20_000)
  await waitUntil(() => fs.existsSync(first.resultFile) && fs.existsSync(second.resultFile))
  t.ok(Date.now() - started < 15_000, 'neither waited for the other')

  const a = first.result()
  const b = second.result()
  t.ok(a.ok && b.ok, `both opened their store (${a.error ?? ''}${b.error ?? ''})`)
  const runDirs = new Set([ownRunDir, a.runDir, b.runDir])
  t.is(runDirs.size, 3, 'each process has its own run folder')
  for (const runDir of [a.runDir!, b.runDir!]) {
    t.is(path.dirname(path.dirname(runDir)), getAppDir(), 'under the same app')
    t.ok(isRunDirHeld(runDir), 'held while the process runs')
  }
})

test('registry store: a cancelled caller stops waiting for the store to open', async (t) => {
  useTempHome(t)
  let finishOpen!: () => void
  const opened = new Promise<void>((resolve) => {
    finishOpen = resolve
  })
  const proto = QVACRegistryClient.prototype as unknown as Record<string, unknown>
  const original = proto['_open']
  proto['_open'] = async function (this: { corestore: { ready(): Promise<void> } }) {
    await this.corestore.ready()
    await opened
  }
  t.teardown(() => {
    proto['_open'] = original
  })

  const controller = new AbortController()
  const cancelled = acquireRegistryClient({ signal: controller.signal })
  const other = acquireRegistryClient()
  controller.abort(undefined)
  await t.exception(cancelled, 'rejects while the store is still opening')

  finishOpen()
  t.ok(await other, 'the open carries on for the other caller')
})

test('registry store: a call that arrives while the engine closes opens no store', async (t) => {
  useTempHome(t)
  stubRegistryOpen(t)
  await acquireRegistryClient()

  const closed = closeEngine()
  const late = acquireRegistryClient().then(
    () => 'opened',
    () => 'rejected'
  )
  await closed
  t.is(await late, 'rejected')
  t.absent(hasActiveRegistryClient(), 'no store outlives the run folder')
  t.ok(await acquireRegistryClient(), 'a later start opens it again')
})

test('registry store: another app opens its own store beside this one', async (t) => {
  const home = useTempHome(t)
  stubRegistryOpen(t)
  await acquireRegistryClient()

  const other = startChild(t, 'registry', home, 'other-app', 20_000)
  await waitUntil(() => fs.existsSync(other.resultFile))
  const result = other.result()
  t.ok(result.ok, result.error)
  t.is(result.runDir, path.join(getAppDir('other-app'), 'run', '0'))
  t.ok(isAppRunning(getAppDir('other-app')))
})

test('run folder: a second process of the app takes the next one, freed when it exits', async (t) => {
  const home = useTempHome(t)
  getRunDir()
  const child = startChild(t, 'registry', home, getAppName(), 300)
  stubRegistryOpen(t)
  await waitUntil(() => fs.existsSync(child.resultFile))
  const runDir = child.result().runDir!
  t.is(path.basename(runDir), '1')
  await child.exited
  t.absent(isRunDirHeld(runDir), 'the OS freed it when the process exited')
  t.ok(
    fs.existsSync(path.join(runDir, 'registry-corestore')),
    'its store stays for the next process'
  )
})

test('run folder: a failed setup lets go of the folder it took', (t) => {
  useTempHome(t)
  // Scene packs that cannot be cleared make the setup after the lock fail.
  const stuck = path.join(getAppDir(), 'run', '0', 'world-scenes', 'stuck')
  fs.mkdirSync(stuck, { recursive: true })
  fs.writeFileSync(path.join(stuck, 'pack'), 'x')
  fs.chmodSync(stuck, 0o555)

  t.exception(() => getRunDir())
  t.absent(isRunDirHeld(path.join(getAppDir(), 'run', '0')), 'the run lock is released')
  t.absent(isAppRunning(getAppDir()))
  fs.chmodSync(stuck, 0o755)
})

test('run folder: a removed one is gone before its lock is let go', (t) => {
  useTempHome(t)
  const runDir = getRunDir()
  releaseRunSlot()
  t.ok(removeRunDir(runDir))
  t.absent(fs.existsSync(runDir))
  t.alike(listRunDirs(getAppDir()), [])
  t.alike(fs.readdirSync(path.dirname(runDir)), [], 'nothing left aside')
})

test('app record: a process starting while it is being written waits its turn', async (t) => {
  const home = useTempHome(t)
  const infoLock = path.join(getAppDir('busy-record'), '..', '.locks', 'busy-record.info.lock')
  fs.mkdirSync(path.dirname(infoLock), { recursive: true })
  const lock = tryLockFile(infoLock, false)
  t.ok(typeof lock === 'number')
  const child = startChild(t, 'registry', home, 'busy-record', 5_000)
  await sleep(1_000)
  t.absent(fs.existsSync(child.resultFile), 'waits for the record')
  unlockAndClose(lock as number)
  await waitUntil(() => fs.existsSync(child.resultFile))
  t.ok(child.result().ok, child.result().error)
  t.is(readAppInfo(getAppDir('busy-record'))?.name, 'busy-record')
})
