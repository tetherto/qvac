import test from 'brittle'
import fs from 'bare-fs'
import { AbortController } from 'bare-abort-controller'
import { InferenceCancelledError, ModelFileNotFoundError } from '@/errors/index'
import path from 'bare-path'
import { getAppDir, getAppLinksDir, getAppName } from '@/runtime/app-storage'
import { getConfiguredCacheDir } from '@/runtime/state'
import {
  claimModelsForCleanup,
  holdModelsWhileResolving,
  isUnitInUse,
  linkModelPath,
  removeUnitForApp,
  restoreSharedNames,
  SharedFileGoneError,
  sharedRelPath,
  unitOf
} from '@/utils/cache/model-links'
import type { ModelFilesHold } from '@/utils/cache/model-links'
import { resolveModelPath } from '@/handlers/load-model/resolve'
import { handleDeleteCache } from '@/handlers/delete-cache'
import { handleGetModelInfo } from '@/handlers/get-model-info'
import { registerModel, unregisterModel, type AnyModel } from '@/runtime/model-registry'
import { getSingleFileCachePath } from '@/utils/cache/paths'
import { QWEN3_600M_INST_Q4 } from '@/models/registry/index'
import { stubClient } from './fixtures/registry-client-stub'
import { startChild, useTempHome, waitUntil } from './fixtures/app-home'

// Model files are shared by every app; each app links what it uses, and a file
// leaves the disk only when no app links it.

let counter = 0

function sharedFile(name: string, content = 'model bytes'): string {
  const file = path.join(getConfiguredCacheDir(), `${Date.now()}-${counter++}-${name}`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
  return file
}

function sharedFolder(root: 'sharded' | 'sets', files: Record<string, string>): string {
  const dir = path.join(getConfiguredCacheDir(), root, `unit-${Date.now()}-${counter++}`)
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
    fs.writeFileSync(path.join(dir, name), content)
  }
  return dir
}

/** Link a shared file into another app the way that app's engine would. */
function linkForApp(app: string, shared: string): string {
  const rel = sharedRelPath(shared)!
  const link = path.join(getAppLinksDir(app), ...rel.split('/'))
  fs.mkdirSync(path.dirname(link), { recursive: true })
  fs.linkSync(shared, link)
  return link
}

function nlink(file: string): number {
  return fs.statSync(file).nlink
}

test('link: a shared file is hard linked into the app and loaded through the link', async (t) => {
  useTempHome(t)
  const shared = sharedFile('single.gguf')
  const linked = await linkModelPath(shared)
  t.teardown(() => linked.hold.release())

  t.is(linked.path, path.join(getAppLinksDir(), sharedRelPath(shared)!))
  t.is(fs.statSync(linked.path).ino, fs.statSync(shared).ino, 'the link is the same file')
  t.is(nlink(shared), 2)
  t.alike(linked.hold.units, [sharedRelPath(shared)])

  const again = await linkModelPath(shared)
  again.hold.release()
  t.is(nlink(shared), 2, 'linking again reuses the link')
})

test('link: a path outside the shared folder is loaded as it is', async (t) => {
  const home = useTempHome(t)
  const local = path.join(home, 'my-model.gguf')
  fs.writeFileSync(local, 'x')
  const linked = await linkModelPath(local)
  t.is(linked.path, local)
  t.alike(linked.hold.units, [])
})

test('link: a shard folder is linked file by file at the same paths', async (t) => {
  useTempHome(t)
  const dir = sharedFolder('sharded', {
    'm-00001-of-00002.gguf': 'one',
    'm-00002-of-00002.gguf': 'two',
    'm-00002-of-00002.gguf.part': 'partial',
    'nested/companion.bin': 'three'
  })
  const linked = await linkModelPath(path.join(dir, 'm-00001-of-00002.gguf'))
  t.teardown(() => linked.hold.release())

  const linkDir = path.dirname(linked.path)
  t.is(path.basename(linked.path), 'm-00001-of-00002.gguf')
  t.ok(fs.existsSync(path.join(linkDir, 'm-00002-of-00002.gguf')), 'siblings sit side by side')
  t.ok(fs.existsSync(path.join(linkDir, 'nested', 'companion.bin')), 'subfolders are kept')
  t.absent(
    fs.existsSync(path.join(linkDir, 'm-00002-of-00002.gguf.part')),
    'partials are not linked'
  )
  t.alike(linked.hold.units, [unitOf(sharedRelPath(dir + '/x')!)])
})

test('link: a shared file removed before it is linked is reported', async (t) => {
  useTempHome(t)
  const shared = sharedFile('gone.gguf')
  fs.rmSync(shared)
  try {
    await linkModelPath(shared)
    t.fail('linking a missing file should throw')
  } catch (error) {
    t.ok(error instanceof SharedFileGoneError)
  }
})

test('remove: the file stays while another app links it, and goes with the last link', async (t) => {
  useTempHome(t)
  const shared = sharedFile('two-apps.gguf')
  fs.writeFileSync(`${shared}.complete`, '11')
  const linked = await linkModelPath(shared)
  linked.hold.release()
  linkForApp('other-app', shared)
  const unit = sharedRelPath(shared)!

  t.is(await removeUnitForApp(unit), 'kept')
  t.absent(fs.existsSync(linked.path), "this app's link is gone")
  t.ok(fs.existsSync(shared), 'the other app still has the model')

  t.is(await removeUnitForApp(unit, { appFolder: 'other-app' }), 'removed')
  t.absent(fs.existsSync(shared), 'no app links it, so it leaves the disk')
  t.absent(fs.existsSync(`${shared}.complete`), 'with its marker')
})

test('remove: a temporary link a dead process left does not keep the file', async (t) => {
  useTempHome(t)
  const shared = sharedFile('half-linked.gguf')
  const linked = await linkModelPath(shared)
  linked.hold.release()
  fs.linkSync(shared, `${linked.path}.4242-0.qvac-link`)

  t.is(await removeUnitForApp(sharedRelPath(shared)!), 'removed')
  t.absent(fs.existsSync(shared))
  t.absent(fs.existsSync(`${linked.path}.4242-0.qvac-link`))
})

test('remove: a file that only older SDKs used, with no links, is removed', async (t) => {
  useTempHome(t)
  const shared = sharedFile('legacy-only.gguf')
  t.is(await removeUnitForApp(sharedRelPath(shared)!), 'removed')
  t.absent(fs.existsSync(shared))
})

test('remove: a folder keeps the files another app links', async (t) => {
  useTempHome(t)
  const dir = sharedFolder('sets', { 'a.gguf': 'a', 'b.gguf': 'b' })
  const linked = await linkModelPath(path.join(dir, 'a.gguf'))
  linked.hold.release()
  linkForApp('other-app', path.join(dir, 'a.gguf'))
  linkForApp('other-app', path.join(dir, 'b.gguf'))

  const unit = unitOf(sharedRelPath(path.join(dir, 'a.gguf'))!)
  t.is(await removeUnitForApp(unit), 'kept')
  t.ok(fs.existsSync(path.join(dir, 'a.gguf')) && fs.existsSync(path.join(dir, 'b.gguf')))
  t.is(await removeUnitForApp(unit, { appFolder: 'other-app' }), 'removed')
  t.absent(fs.existsSync(dir), 'the folder goes with its last file')
})

test('remove: partial downloads go only when the caller says nobody writes them', async (t) => {
  useTempHome(t)
  const dir = sharedFolder('sharded', { 'm.gguf': 'm', 'n.gguf.part': 'partial' })
  const unit = unitOf(sharedRelPath(path.join(dir, 'm.gguf'))!)
  t.is(await removeUnitForApp(unit), 'kept', 'a partial download is left alone')
  t.ok(fs.existsSync(path.join(dir, 'n.gguf.part')))
  t.is(await removeUnitForApp(unit, { removePartials: true }), 'removed')
  t.absent(fs.existsSync(dir))
})

test('in use: a loaded model is not removed, in this process', async (t) => {
  useTempHome(t)
  const shared = sharedFile('loaded.gguf')
  const linked = await linkModelPath(shared)
  const unit = sharedRelPath(shared)!

  t.ok(isUnitInUse(unit))
  t.is(await removeUnitForApp(unit), 'in-use')
  t.ok(fs.existsSync(linked.path), 'the link stays')

  linked.hold.release()
  t.absent(isUnitInUse(unit))
  t.is(await removeUnitForApp(unit), 'removed')
})

test('in use: a model another process of the app has loaded is not removed', async (t) => {
  const home = useTempHome(t)
  const shared = sharedFile('loaded-elsewhere.gguf')
  const unit = sharedRelPath(shared)!
  const child = startChild(t, 'hold', home, getAppName(), 1_000, [shared])
  await waitUntil(() => fs.existsSync(child.resultFile))
  t.ok(child.result().ok, child.result().error)

  t.ok(isUnitInUse(unit), "the other process's mark counts")
  t.is(await removeUnitForApp(unit), 'in-use')
  t.ok(fs.existsSync(shared))

  await child.exited
  t.is(await removeUnitForApp(unit), 'removed', 'the mark goes when the process exits')
})

test('restore: a shared name an older SDK removed comes back from the link', async (t) => {
  useTempHome(t)
  const shared = sharedFile('restored.gguf')
  const linked = await linkModelPath(shared)
  linked.hold.release()
  const ino = fs.statSync(linked.path).ino
  fs.rmSync(shared)

  await restoreSharedNames()
  t.ok(fs.existsSync(shared))
  t.is(fs.statSync(shared).ino, ino, 'the same file, not a copy')
})

test('resolve: a model an older SDK left in the shared folder is linked, not moved', async (t) => {
  useTempHome(t)
  const shared = sharedFile('from-0.24.gguf')
  const resolved = await resolveModelPath(path.basename(shared))
  t.is(resolved, path.join(getAppLinksDir(), path.basename(shared)))
  t.ok(fs.existsSync(shared), 'the shared file stays where it was')
  t.is(nlink(shared), 2)
  t.absent(isUnitInUse(sharedRelPath(shared)!), 'a resolve without a load holds nothing')
})

test('resolve: a local path in the models folder loads in place, beside its companion files', async (t) => {
  useTempHome(t)
  const model = sharedFile('voice-llm.gguf')
  const companion = path.join(path.dirname(model), `${path.basename(model, '.gguf')}-flow.gguf`)
  fs.writeFileSync(companion, 'flow')
  t.teardown(() => fs.rmSync(companion, { force: true }))
  let held: ModelFilesHold | undefined
  const resolved = await resolveModelPath(model, undefined, undefined, undefined, {
    onModelFilesHeld: (hold) => {
      held = hold
    }
  })
  t.teardown(() => held?.release())

  t.is(resolved, model)
  t.absent(fs.existsSync(path.join(getAppLinksDir(), path.basename(model))), 'nothing is linked')
  t.ok(isUnitInUse(sharedRelPath(model)!), 'it is held while loaded')
  t.is(await removeUnitForApp(sharedRelPath(companion)!), 'kept', 'a file beside it stays')
  t.ok(fs.existsSync(companion))

  held?.release()
  t.is(await removeUnitForApp(sharedRelPath(companion)!), 'removed', 'and goes once it is unloaded')
})

test('resolve: a missing local path in the models folder is reported as not found', async (t) => {
  useTempHome(t)
  const missing = path.join(getConfiguredCacheDir(), `missing-${Date.now()}.gguf`)
  let error: unknown
  try {
    await resolveModelPath(missing)
  } catch (caught) {
    error = caught
  }
  t.ok(error instanceof ModelFileNotFoundError, String(error))
})

test('resolve: cancelled while a cleanup holds the models folder, it rejects as cancelled', async (t) => {
  useTempHome(t)
  const shared = sharedFile('waiting.gguf')
  const release = claimModelsForCleanup()
  t.ok(release)
  t.teardown(() => release?.())
  const controller = new AbortController()
  const pending = resolveModelPath(path.basename(shared), undefined, undefined, controller.signal)
  setTimeout(() => controller.abort('cancelled'), 100)
  const error = await pending.then(
    () => null,
    (rejected: unknown) => rejected
  )
  t.ok(error instanceof InferenceCancelledError, String(error))
})

test('in use: a models folder reached through a symlink shares the marks of its real path', async (t) => {
  useTempHome(t)
  const shared = sharedFile('through-symlink.gguf')
  const unit = sharedRelPath(shared)!
  const linked = await linkModelPath(shared)
  t.teardown(() => linked.hold.release())
  const alias = path.join(path.dirname(getAppDir()), `models-alias-${counter++}`)
  fs.symlinkSync(getConfiguredCacheDir(), alias)
  t.teardown(() => fs.rmSync(alias, { force: true }))

  t.ok(isUnitInUse(unit, undefined, alias))
})

test('remove: an in-use mark that cannot be opened still counts as held', async (t) => {
  useTempHome(t)
  const shared = sharedFile('held-unreadable.gguf')
  const unit = sharedRelPath(shared)!
  const linked = await linkModelPath(shared)
  t.teardown(() => linked.hold.release())
  const marks = path.join(getAppDir(), 'in-use')
  const mark = path.join(marks, fs.readdirSync(marks)[0]!)
  fs.chmodSync(mark, 0o000)
  let result
  try {
    result = await removeUnitForApp(unit)
  } finally {
    fs.chmodSync(mark, 0o644)
  }
  t.is(result, 'in-use')
  t.ok(fs.existsSync(linked.path), 'the loaded model keeps its link')
})

test('cleanup: a lock file that cannot be opened stops it', (t) => {
  useTempHome(t)
  const release = claimModelsForCleanup()
  t.ok(release, 'taken while nothing resolves')
  release?.()
  const lockFile = path.join(getConfiguredCacheDir(), '.locks', 'cleanup.lock')
  t.ok(fs.existsSync(lockFile))
  fs.chmodSync(lockFile, 0o000)
  let claimed
  try {
    claimed = claimModelsForCleanup()
  } finally {
    fs.chmodSync(lockFile, 0o644)
  }
  t.is(claimed, null)
})

test('deleteCache: a model another app links stays on disk', async (t) => {
  useTempHome(t)
  stubClient(t, { clearBlob: async () => {} })
  const shared = getSingleFileCachePath(QWEN3_600M_INST_Q4.registryPath)
  fs.mkdirSync(path.dirname(shared), { recursive: true })
  fs.writeFileSync(shared, 'qwen')
  t.teardown(() => fs.rmSync(shared, { force: true }))
  const linked = await linkModelPath(shared)
  linked.hold.release()
  const otherLink = linkForApp('other-app', shared)

  const kept = await handleDeleteCache({ type: 'deleteCache', modelSrc: QWEN3_600M_INST_Q4.src })
  t.ok(kept.success, kept.error)
  t.ok(fs.existsSync(shared), 'the other app keeps its model')
  t.absent(fs.existsSync(linked.path), "this app's link is gone")

  fs.rmSync(otherLink)
  const removed = await handleDeleteCache({
    type: 'deleteCache',
    modelSrc: QWEN3_600M_INST_Q4.src
  })
  t.ok(removed.success, removed.error)
  t.absent(fs.existsSync(shared), 'with no links left, the file is removed')
})

test('deleteCache: while a model is being resolved, only the link goes', async (t) => {
  useTempHome(t)
  stubClient(t, { clearBlob: async () => {} })
  const shared = getSingleFileCachePath(QWEN3_600M_INST_Q4.registryPath)
  fs.mkdirSync(path.dirname(shared), { recursive: true })
  fs.writeFileSync(shared, 'qwen')
  t.teardown(() => fs.rmSync(shared, { force: true }))
  const linked = await linkModelPath(shared)
  linked.hold.release()

  const releaseResolve = await holdModelsWhileResolving()
  let deleted
  try {
    deleted = await handleDeleteCache({ type: 'deleteCache', modelSrc: QWEN3_600M_INST_Q4.src })
  } finally {
    releaseResolve()
  }
  t.ok(deleted.success, deleted.error)
  t.absent(fs.existsSync(linked.path), "this app's link is gone")
  t.ok(fs.existsSync(shared), 'the shared file stays for the resolve in progress')
})

test('deleteCache: while a model is being resolved, a paused download is still discarded', async (t) => {
  useTempHome(t)
  stubClient(t, { clearBlob: async () => {} })
  const shared = getSingleFileCachePath(QWEN3_600M_INST_Q4.registryPath)
  const partial = `${shared}.part`
  fs.mkdirSync(path.dirname(shared), { recursive: true })
  fs.writeFileSync(partial, 'half')
  t.teardown(() => fs.rmSync(partial, { force: true }))

  const releaseResolve = await holdModelsWhileResolving()
  let deleted
  try {
    deleted = await handleDeleteCache({ type: 'deleteCache', modelSrc: QWEN3_600M_INST_Q4.src })
  } finally {
    releaseResolve()
  }
  t.ok(deleted.success, deleted.error)
  t.absent(fs.existsSync(partial))
})

test('getModelInfo: a model loaded through its link counts as loaded', async (t) => {
  useTempHome(t)
  const shared = getSingleFileCachePath(QWEN3_600M_INST_Q4.registryPath)
  fs.mkdirSync(path.dirname(shared), { recursive: true })
  fs.writeFileSync(shared, 'qwen')
  t.teardown(() => fs.rmSync(shared, { force: true }))
  const linked = await linkModelPath(shared)
  t.teardown(() => linked.hold.release())
  registerModel('linked-model', {
    model: { load: async () => {}, unload: async () => {} } as unknown as AnyModel,
    path: linked.path,
    config: {},
    modelType: 'llamacpp-completion' as never
  })
  t.teardown(() => unregisterModel('linked-model'))

  const info = await handleGetModelInfo({ type: 'getModelInfo', name: QWEN3_600M_INST_Q4.name })
  t.ok(info.modelInfo.isLoaded)
  t.alike(
    info.modelInfo.loadedInstances?.map((instance) => instance.registryId),
    ['linked-model']
  )
})

test('deleteCache: a model this app has loaded is refused', async (t) => {
  useTempHome(t)
  stubClient(t, { clearBlob: async () => {} })
  const shared = getSingleFileCachePath(QWEN3_600M_INST_Q4.registryPath)
  fs.mkdirSync(path.dirname(shared), { recursive: true })
  fs.writeFileSync(shared, 'qwen')
  t.teardown(() => fs.rmSync(shared, { force: true }))
  const linked = await linkModelPath(shared)
  t.teardown(() => linked.hold.release())

  const response = await handleDeleteCache({
    type: 'deleteCache',
    modelSrc: QWEN3_600M_INST_Q4.src
  })
  t.absent(response.success)
  t.ok(response.error?.includes('is loaded'))
  t.ok(fs.existsSync(linked.path) && fs.existsSync(shared), 'nothing was removed')
})
