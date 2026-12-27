import test from 'brittle'
import fs, { promises as fsPromises } from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import { QVACRegistryClient } from '@qvac/registry-client'
import { AbortController } from 'bare-abort-controller'
import {
  getAppLinksDir,
  getAppName,
  getLinksRoot,
  tryLockFile,
  unlockAndClose
} from '@/runtime/app-storage'
import { getConfiguredCacheDir } from '@/runtime/state'
import {
  isUnitInUse,
  linkModelPath,
  managedRelPath,
  removeUnitForApp,
  resetModelLinksForTest,
  sharedMarkPath,
  sharedRelPath,
  unitOf
} from '@/utils/cache/model-links'
import { resolveModelPath } from '@/handlers/load-model/resolve'
import { acquireRegistryClient } from '@/runtime/registry-client'
import {
  registerCorestore,
  resetLifecycleState,
  resumeRuntime,
  suspendRuntime,
  unregisterCorestore
} from '@/runtime/runtime-lifecycle'
import { sleep, startChild, stubRegistryOpen, useTempHome, waitUntil } from './fixtures/app-home'

// How apps sharing one models folder behave together, end to end on disk.

let counter = 0

function sharedFile(name: string, content = 'model bytes'): string {
  const file = path.join(getConfiguredCacheDir(), `${Date.now()}-${counter++}-${name}`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
  return file
}

function nlink(file: string): number {
  return fs.statSync(file).nlink
}

test('two apps load one model in separate processes: each keeps it until it lets go', async (t) => {
  const home = useTempHome(t)
  const shared = sharedFile('two-apps.gguf')
  const unit = sharedRelPath(shared)!
  const other = startChild(t, 'hold', home, 'app-b', 1_000, [shared])
  await waitUntil(() => fs.existsSync(other.resultFile))
  t.ok(other.result().ok, other.result().error)

  const linked = await linkModelPath(shared)
  linked.hold.release()
  t.is(nlink(shared), 3, 'the shared name and one link per app')

  t.absent(isUnitInUse(unit), "another app's load does not count as this app's")
  t.is(await removeUnitForApp(unit), 'kept', 'this app lets go; app-b still has it')
  t.ok(fs.existsSync(shared))

  await other.exited
  t.ok(fs.existsSync(path.join(getAppLinksDir('app-b'), unit)), "app-b's link outlives its process")
  t.is(await removeUnitForApp(unit, { appFolder: 'app-b' }), 'removed')
  t.absent(fs.existsSync(shared), 'gone once no app links it')
})

test('two processes of one app link the same model at once', async (t) => {
  const home = useTempHome(t)
  const shared = sharedFile('same-app.gguf')
  const first = startChild(t, 'hold', home, getAppName(), 1_000, [shared])
  const second = startChild(t, 'hold', home, getAppName(), 1_000, [shared])
  await waitUntil(() => fs.existsSync(first.resultFile) && fs.existsSync(second.resultFile))

  t.ok(first.result().ok, first.result().error)
  t.ok(second.result().ok, second.result().error)
  t.is(first.result().path, second.result().path, 'both load through the same link')
  t.is(nlink(shared), 2, 'one link for the app, not one per process')
  const leftovers = fs
    .readdirSync(getAppLinksDir())
    .filter((name) => String(name).endsWith('.qvac-link'))
  t.alike(leftovers, [], 'no temporary link is left behind')

  t.is(await removeUnitForApp(sharedRelPath(shared)!), 'in-use', 'both still hold it')
  await Promise.all([first.exited, second.exited])
  t.is(await removeUnitForApp(sharedRelPath(shared)!), 'removed')
})

test('a model downloaded again under the same name is linked afresh', async (t) => {
  useTempHome(t)
  const shared = sharedFile('redownloaded.gguf', 'old bytes')
  const first = await linkModelPath(shared)
  first.hold.release()

  // An older SDK deletes the file and a later download writes it anew.
  fs.rmSync(shared)
  fs.writeFileSync(shared, 'new bytes!')
  const second = await linkModelPath(shared)
  second.hold.release()

  t.is(second.path, first.path)
  t.is(fs.readFileSync(second.path, 'utf8'), 'new bytes!', 'the link follows the new file')
  t.is(fs.statSync(second.path).ino, fs.statSync(shared).ino)
})

test('a shard that finishes downloading after the first link is linked on the next load', async (t) => {
  useTempHome(t)
  const dir = path.join(getConfiguredCacheDir(), 'sharded', `late-${Date.now()}-${counter++}`)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'm-00001-of-00002.gguf'), 'one')
  fs.writeFileSync(path.join(dir, 'm-00002-of-00002.gguf.part'), 'tw')
  const first = await linkModelPath(path.join(dir, 'm-00001-of-00002.gguf'))
  first.hold.release()
  const linkDir = path.dirname(first.path)
  t.absent(fs.existsSync(path.join(linkDir, 'm-00002-of-00002.gguf')))

  fs.renameSync(
    path.join(dir, 'm-00002-of-00002.gguf.part'),
    path.join(dir, 'm-00002-of-00002.gguf')
  )
  const second = await linkModelPath(path.join(dir, 'm-00001-of-00002.gguf'))
  second.hold.release()
  t.ok(fs.existsSync(path.join(linkDir, 'm-00002-of-00002.gguf')), 'the finished shard is linked')
})

test("a user's own model kept in the models folder loads where it is", async (t) => {
  useTempHome(t)
  const modelsDir = getConfiguredCacheDir()
  const folder = `my-model-${Date.now()}-${counter++}`
  const shards = ['m-00001-of-00002.gguf', 'm-00002-of-00002.gguf'].map((name) =>
    path.join(modelsDir, folder, name)
  )
  fs.mkdirSync(path.dirname(shards[0]!), { recursive: true })
  for (const shard of shards) fs.writeFileSync(shard, 'shard')
  t.teardown(() => fs.rmSync(path.join(modelsDir, folder), { recursive: true, force: true }))

  const resolved = await resolveModelPath(shards[0])
  t.is(resolved, shards[0], 'the sharded model loads beside its other shards')
  t.is(nlink(shards[0]!), 1, 'nothing is linked')

  const topShard = path.join(modelsDir, `${Date.now()}-${counter++}-x-00001-of-00002.gguf`)
  fs.writeFileSync(topShard, 'shard')
  t.teardown(() => fs.rmSync(topShard, { force: true }))
  const linked = await linkModelPath(topShard)
  t.is(linked.path, topShard, 'nor is a shard left at the top of the folder')
  t.alike(linked.hold.units, [])
})

test('managedRelPath: only what the engine keeps in the models folder is linked', (t) => {
  const modelsDir = getConfiguredCacheDir()
  const at = (rel: string) => managedRelPath(path.join(modelsDir, ...rel.split('/')), modelsDir)
  t.is(at('abc_model.gguf'), 'abc_model.gguf', 'a single cached file')
  t.is(at('sharded/key/m-00001-of-00002.gguf'), 'sharded/key/m-00001-of-00002.gguf')
  t.is(at('sets/key/a/b.bin'), 'sets/key/a/b.bin')
  t.is(at('onnx/key/model.onnx'), 'onnx/key/model.onnx')
  t.is(unitOf(at('sets/key/a/b.bin')!), 'sets/key')
  t.is(at('my-model/model.gguf'), null, "a user's folder")
  t.is(at('sharded/loose.gguf'), null, 'a file loose in a unit root')
  t.is(at('m-00001-of-00002.gguf'), null, 'a shard at the top level')
  t.is(at('.locks/x.lock'), null)
  t.is(managedRelPath('/elsewhere/model.gguf', modelsDir), null)
})

type Op = 'suspend' | 'resume'

function recordClientOps(
  t: { teardown(fn: () => void): void },
  suspendDelayMs = 0
): Op[] & { suspending?: boolean } {
  const proto = QVACRegistryClient.prototype as unknown as Record<string, unknown>
  const original = { suspend: proto['suspend'], resume: proto['resume'] }
  const ops: Op[] & { suspending?: boolean } = []
  proto['suspend'] = async function () {
    ops.suspending = true
    if (suspendDelayMs > 0) await sleep(suspendDelayMs)
    ops.push('suspend')
  }
  proto['resume'] = async function () {
    ops.push('resume')
  }
  t.teardown(() => {
    proto['suspend'] = original.suspend
    proto['resume'] = original.resume
  })
  return ops
}

test('registry store: opened while active, it is left running', async (t) => {
  useTempHome(t)
  stubRegistryOpen(t)
  t.teardown(() => resetLifecycleState())
  const ops = recordClientOps(t)
  await acquireRegistryClient()
  t.alike([...ops], [])
})

test('registry store: opened while suspended, it waits for the resume', async (t) => {
  useTempHome(t)
  stubRegistryOpen(t)
  t.teardown(() => resetLifecycleState())
  const ops = recordClientOps(t)
  await suspendRuntime()
  await acquireRegistryClient()
  t.alike([...ops], ['suspend'], 'it does not sync in the background')
  await resumeRuntime()
  t.is(ops.at(-1), 'resume', 'and runs again once the app is back')
})

test('registry store: a resume during its suspend still leaves it running', async (t) => {
  useTempHome(t)
  stubRegistryOpen(t)
  t.teardown(() => resetLifecycleState())
  const ops = recordClientOps(t, 200)
  await suspendRuntime()
  const opened = acquireRegistryClient()
  await waitUntil(() => ops.suspending === true, 5_000)
  await resumeRuntime()
  await opened
  await waitUntil(() => ops.length >= 2, 2_000)
  t.is(ops.at(-1), 'resume', 'the last word is a resume')
})

test('registry store: opened while a suspend is in progress, it suspends too', async (t) => {
  useTempHome(t)
  stubRegistryOpen(t)
  t.teardown(() => resetLifecycleState())
  const ops = recordClientOps(t)
  const slow = { suspend: () => sleep(200), resume: async () => {} }
  registerCorestore(slow, { label: 'slow', createdAt: Date.now() })
  t.teardown(() => unregisterCorestore(slow))

  const suspending = suspendRuntime()
  await acquireRegistryClient()
  await suspending
  t.is(ops.at(-1), 'suspend', 'the store that missed the snapshot is suspended')
})

test("a filesystem without hard links: removing one app's copy keeps the model for another", async (t) => {
  useTempHome(t)
  const shared = sharedFile('copied-twice.gguf', 'copied bytes')
  const unit = sharedRelPath(shared)!
  const original = fsPromises.link
  fsPromises.link = (async () => {
    throw Object.assign(new Error('operation not supported'), { code: 'ENOTSUP' })
  }) as typeof fsPromises.link
  t.teardown(() => {
    fsPromises.link = original
    resetModelLinksForTest()
  })
  const linked = await linkModelPath(shared)
  linked.hold.release()
  const otherCopy = path.join(getAppLinksDir('other-app'), ...unit.split('/'))
  fs.mkdirSync(path.dirname(otherCopy), { recursive: true })
  fs.copyFileSync(shared, otherCopy)

  t.is(await removeUnitForApp(unit), 'kept')
  t.ok(fs.existsSync(shared), 'the shared file stays for the other app')
  t.is(await removeUnitForApp(unit, { appFolder: 'other-app' }), 'removed')
  t.absent(fs.existsSync(shared))
})

test("an app's model folder that cannot be read keeps the shared model", async (t) => {
  useTempHome(t)
  const dir = path.join(getConfiguredCacheDir(), 'sharded', `unreadable-${Date.now()}`)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'm-00001-of-00002.gguf'), 'one')
  fs.writeFileSync(path.join(dir, 'm-00002-of-00002.gguf'), 'two')
  const unit = unitOf(sharedRelPath(path.join(dir, 'm-00001-of-00002.gguf'))!)
  const copy = path.join(getAppLinksDir('other-app'), ...unit.split('/'))
  fs.mkdirSync(copy, { recursive: true })
  fs.writeFileSync(path.join(copy, 'm-00001-of-00002.gguf'), 'one')
  fs.chmodSync(copy, 0o000)
  let outcome: string
  try {
    outcome = await removeUnitForApp(unit)
  } finally {
    fs.chmodSync(copy, 0o755)
  }
  t.is(outcome, 'kept')
  t.ok(fs.existsSync(dir))
})

test('a folder of an app with no model file left does not keep the shared model', async (t) => {
  useTempHome(t)
  const dir = path.join(getConfiguredCacheDir(), 'sharded', `left-${Date.now()}`)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'm-00001-of-00002.gguf'), 'one')
  fs.writeFileSync(path.join(dir, 'm-00002-of-00002.gguf'), 'two')
  const unit = unitOf(sharedRelPath(path.join(dir, 'm-00001-of-00002.gguf'))!)
  // What a first copy that failed leaves behind.
  const leftover = path.join(getAppLinksDir('other-app'), ...unit.split('/'))
  fs.mkdirSync(leftover, { recursive: true })
  fs.writeFileSync(path.join(leftover, 'm-00001-of-00002.gguf.qvac-copy-lock'), '')

  t.is(await removeUnitForApp(unit), 'removed')
  t.absent(fs.existsSync(dir))
})

test('a filesystem without hard links: each app keeps its own copy', async (t) => {
  useTempHome(t)
  const shared = sharedFile('no-links.gguf', 'copied bytes')
  const original = fsPromises.link
  fsPromises.link = (async () => {
    throw Object.assign(new Error('operation not supported'), { code: 'ENOTSUP' })
  }) as typeof fsPromises.link
  t.teardown(() => {
    fsPromises.link = original
    resetModelLinksForTest()
  })

  const linked = await linkModelPath(shared)
  linked.hold.release()
  t.not(fs.statSync(linked.path).ino, fs.statSync(shared).ino, 'a copy, not a link')
  t.is(fs.readFileSync(linked.path, 'utf8'), 'copied bytes')

  const again = await linkModelPath(shared)
  again.hold.release()
  t.is(fs.statSync(again.path).ino, fs.statSync(linked.path).ino, 'a current copy is reused')

  // Same size and modification time, different bytes.
  const { mtime } = fs.statSync(shared)
  fs.writeFileSync(shared, 'other bytes!')
  fs.utimesSync(shared, mtime, mtime)
  const rewritten = await linkModelPath(shared)
  rewritten.hold.release()
  t.is(fs.readFileSync(rewritten.path, 'utf8'), 'other bytes!', 'a rewritten model is copied again')

  // Another process checking or replacing the copy holds its lock: this one waits its turn.
  fs.writeFileSync(shared, 'third bytes!')
  const busy = tryLockFile(`${linked.path}.qvac-copy-lock`, false)
  t.ok(typeof busy === 'number')
  let settled = false
  const waiting = linkModelPath(shared).then((result) => {
    settled = true
    return result
  })
  await sleep(300)
  t.absent(settled, 'waits for the other copy')
  unlockAndClose(busy as number)
  const third = await waiting
  third.hold.release()
  t.is(fs.readFileSync(third.path, 'utf8'), 'third bytes!')

  // A cancelled load stops waiting for the other copy and lets go of its marks.
  fs.writeFileSync(shared, 'fourth byte!')
  const stillBusy = tryLockFile(`${linked.path}.qvac-copy-lock`, false)
  const controller = new AbortController()
  const cancelled = linkModelPath(shared, [], controller.signal)
  await sleep(200)
  controller.abort(undefined)
  await t.exception(() => cancelled, /cancel/i)
  t.absent(isUnitInUse(sharedRelPath(shared)!), 'its in-use mark is released')
  unlockAndClose(stillBusy as number)

  t.is(await removeUnitForApp(sharedRelPath(shared)!), 'removed')
  t.absent(fs.existsSync(linked.path) || fs.existsSync(shared))
})

test('links that cannot be written: the model loads from the shared folder', async (t) => {
  useTempHome(t)
  const readOnly = path.join(os.tmpdir(), `qvac-read-only-${Date.now()}-${counter++}`)
  fs.mkdirSync(readOnly, { recursive: true })
  fs.chmodSync(readOnly, 0o555)
  // The links root depends on the models folder; set it aside and put a read-only one in its place.
  const linksRoot = getLinksRoot()
  const aside = `${linksRoot}.aside-${counter++}`
  const hadRoot = fs.existsSync(linksRoot)
  if (hadRoot) fs.renameSync(linksRoot, aside)
  fs.mkdirSync(path.dirname(linksRoot), { recursive: true })
  fs.symlinkSync(readOnly, linksRoot)
  t.teardown(() => {
    fs.rmSync(linksRoot, { force: true })
    if (hadRoot) fs.renameSync(aside, linksRoot)
    fs.chmodSync(readOnly, 0o755)
    fs.rmSync(readOnly, { recursive: true, force: true })
    resetModelLinksForTest()
  })
  if (isWritable(readOnly)) {
    t.comment('skipped: this user can write a read-only folder')
    return
  }
  const shared = sharedFile('read-only.gguf')

  const linked = await linkModelPath(shared)
  t.is(linked.path, shared)
  t.is(nlink(shared), 1)

  const unit = sharedRelPath(shared)!
  t.is(await removeUnitForApp(unit, { appFolder: 'other-app' }), 'kept', "another app's removal")
  t.ok(fs.existsSync(shared), 'stays while loaded from the shared path')
  linked.hold.release()
  t.is(await removeUnitForApp(unit, { appFolder: 'other-app' }), 'removed')
})

function isWritable(dir: string): boolean {
  const probe = path.join(dir, '.probe')
  try {
    fs.writeFileSync(probe, '')
    fs.rmSync(probe)
    return true
  } catch {
    return false
  }
}

test('a removal holds the shared mark until the files are gone, so a reader waits', async (t) => {
  useTempHome(t)
  const shared = sharedFile('removing.gguf')
  const unit = sharedRelPath(shared)!
  const original = fsPromises.rm
  let markWhileRemoving: ReturnType<typeof tryLockFile> | undefined
  fsPromises.rm = ((target: string, options?: unknown) => {
    if (target === shared) {
      markWhileRemoving = tryLockFile(sharedMarkPath(getConfiguredCacheDir(), unit), true)
      if (typeof markWhileRemoving === 'number') unlockAndClose(markWhileRemoving)
    }
    return original(target, options as Parameters<typeof original>[1])
  }) as typeof fsPromises.rm
  t.teardown(() => {
    fsPromises.rm = original
  })

  t.is(await removeUnitForApp(unit), 'removed')
  t.is(markWhileRemoving, 'held', 'a reader cannot take the mark mid-removal')
})

test('a model that is a symbolic link loads where it is', async (t) => {
  useTempHome(t)
  const modelsDir = getConfiguredCacheDir()
  fs.mkdirSync(modelsDir, { recursive: true })
  const downloads = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-downloads-'))
  t.teardown(() => fs.rmSync(downloads, { recursive: true, force: true }))
  fs.writeFileSync(path.join(downloads, 'real.gguf'), 'real bytes')

  const top = path.join(modelsDir, `${Date.now()}-${counter++}-linked.gguf`)
  fs.symlinkSync(path.relative(modelsDir, path.join(downloads, 'real.gguf')), top)
  t.teardown(() => fs.rmSync(top, { force: true }))
  const linked = await linkModelPath(top)
  t.is(linked.path, top)
  t.is(fs.readFileSync(linked.path, 'utf8'), 'real bytes')
  t.absent(fs.existsSync(path.join(getAppLinksDir(), path.basename(top))), 'no link for the app')
  t.is(await removeUnitForApp(sharedRelPath(top)!, { appFolder: 'other-app' }), 'kept')
  linked.hold.release()

  const shardDir = path.join(modelsDir, 'sharded', `symlinked-${Date.now()}-${counter++}`)
  fs.mkdirSync(shardDir, { recursive: true })
  t.teardown(() => fs.rmSync(shardDir, { recursive: true, force: true }))
  const shard = path.join(shardDir, 'm-00001-of-00001.gguf')
  fs.symlinkSync(path.relative(shardDir, path.join(downloads, 'real.gguf')), shard)
  const sharded = await linkModelPath(shard)
  sharded.hold.release()
  t.is(sharded.path, shard, 'nor for a folder holding one')
  t.is(fs.readFileSync(sharded.path, 'utf8'), 'real bytes')
})
