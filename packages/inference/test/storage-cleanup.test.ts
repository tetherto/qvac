import test from 'brittle'
import fs from 'bare-fs'
import path from 'bare-path'
import os from 'bare-os'
import {
  claimAppForRemoval,
  getAppDir,
  getAppLinksDir,
  getAppName,
  getRunDir,
  tryLockFile,
  unlockAndClose
} from '@/runtime/app-storage'
import { getConfiguredCacheDir } from '@/runtime/state'
import { holdModelsWhileResolving, linkModelPath, sharedRelPath } from '@/utils/cache/model-links'
import {
  listAppStorage,
  listUnlinkedModels,
  removeAppStorage,
  removeIdlePartials,
  removeModelForAllApps
} from '@/utils/cache/storage-cleanup'
import { handleCleanupStorage } from '@/handlers/cleanup-storage'
import { sleep, startChild, useTempHome, waitUntil } from './fixtures/app-home'

let counter = 0

function sharedFile(name: string): string {
  const file = path.join(getConfiguredCacheDir(), `${Date.now()}-${counter++}-${name}`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, 'model bytes')
  return file
}

/** Give another app storage the way its engine would: a record of its last run and links. */
function addApp(app: string, linked: string[]): void {
  const appDir = getAppDir(app)
  fs.mkdirSync(path.join(appDir, 'run', '0', 'registry-corestore'), { recursive: true })
  fs.writeFileSync(
    path.join(appDir, 'app.json'),
    JSON.stringify({ name: app, lastRunAt: '2026-01-01T00:00:00.000Z' })
  )
  for (const shared of linked) {
    const link = path.join(getAppLinksDir(app), ...sharedRelPath(shared)!.split('/'))
    fs.mkdirSync(path.dirname(link), { recursive: true })
    fs.linkSync(shared, link)
  }
}

async function linkHere(shared: string): Promise<void> {
  const linked = await linkModelPath(shared)
  linked.hold.release()
}

test('list: every app with what it links and when it last ran', async (t) => {
  useTempHome(t)
  getRunDir()
  const shared = sharedFile('listed.gguf')
  await linkHere(shared)
  addApp('old-app', [shared])

  const apps = await listAppStorage()
  const current = apps.find((app) => app.current)!
  t.is(current.appName, getAppName())
  t.ok(current.running, 'this app is running')
  t.alike(
    current.models.find((model) => model.unit === sharedRelPath(shared)),
    { unit: sharedRelPath(shared)!, bytes: 11 },
    'its model is listed with its size'
  )

  const old = apps.find((app) => app.folder === 'old-app')!
  t.is(old.lastRunAt, '2026-01-01T00:00:00.000Z')
  t.absent(old.running)
  t.is(old.models.length, 1)
})

test('removeApp: drops its links and stores; models only it used leave the disk', async (t) => {
  useTempHome(t)
  const onlyOld = sharedFile('only-old.gguf')
  const both = sharedFile('both.gguf')
  await linkHere(both)
  addApp('old-app', [onlyOld, both])

  const outcome = await removeAppStorage('old-app')
  t.alike(outcome.skipped, [])
  t.alike(outcome.removed, [sharedRelPath(onlyOld)])
  t.absent(fs.existsSync(onlyOld))
  t.ok(fs.existsSync(both), 'a model this app still uses stays')
  t.absent(fs.existsSync(getAppDir('old-app')), 'its folder and stores are gone')
})

test('removeApp: a running app is skipped unless forced', async (t) => {
  const home = useTempHome(t)
  const shared = sharedFile('running.gguf')
  const child = startChild(t, 'registry', home, 'busy-app', 20_000)
  await waitUntil(() => fs.existsSync(child.resultFile))
  addApp('busy-app', [shared])

  const skipped = await removeAppStorage('busy-app')
  t.alike(skipped.skipped, [{ appName: 'busy-app', reason: 'running' }])
  t.ok(fs.existsSync(shared))

  const forced = await removeAppStorage('busy-app', true)
  t.alike(forced.removed, [sharedRelPath(shared)])
  t.ok(fs.existsSync(child.result().runDir!), 'the run folder its process holds stays')
})

test('removeModel: removes it for every app, skipping running apps unless forced', async (t) => {
  const home = useTempHome(t)
  const shared = sharedFile('everyone.gguf')
  await linkHere(shared)
  addApp('idle-app', [shared])
  const child = startChild(t, 'registry', home, 'busy-app', 20_000)
  await waitUntil(() => fs.existsSync(child.resultFile))
  addApp('busy-app', [shared])
  const unit = sharedRelPath(shared)!

  const first = await removeModelForAllApps(unit)
  t.alike(first.skipped, [{ appName: 'busy-app', model: unit, reason: 'running' }])
  t.ok(fs.existsSync(shared), 'the running app still links it')
  t.absent(fs.existsSync(path.join(getAppLinksDir('idle-app'), unit)))

  const forced = await removeModelForAllApps(unit, true)
  t.alike(forced.removed, [unit])
  t.absent(fs.existsSync(shared))
})

test('removeModel: an app that starts after the listing keeps its link', async (t) => {
  useTempHome(t)
  const shared = sharedFile('starting.gguf')
  await linkHere(shared)
  addApp('starting-app', [shared])
  const unit = sharedRelPath(shared)!
  // A starting app holds its app lock before it has a run folder.
  const lockDir = path.join(path.dirname(getAppDir('starting-app')), '.locks')
  fs.mkdirSync(lockDir, { recursive: true })
  const starting = tryLockFile(path.join(lockDir, 'starting-app.lock'), true)
  t.ok(typeof starting === 'number')
  t.teardown(() => unlockAndClose(starting as number))

  const outcome = await removeModelForAllApps(unit)
  t.alike(outcome.skipped, [{ appName: 'starting-app', model: unit, reason: 'running' }])
  t.ok(fs.existsSync(path.join(getAppLinksDir('starting-app'), unit)))
})

test('removeModel: a model this app has loaded stays', async (t) => {
  useTempHome(t)
  const shared = sharedFile('loaded.gguf')
  const linked = await linkModelPath(shared)
  t.teardown(() => linked.hold.release())
  const unit = sharedRelPath(shared)!

  const outcome = await removeModelForAllApps(unit, true)
  t.is(outcome.skipped[0]?.reason, 'in-use')
  t.ok(fs.existsSync(shared))
})

test('removePartials: removes partial downloads unless a download is running', async (t) => {
  useTempHome(t)
  const partial = `${sharedFile('paused.gguf')}.part`
  fs.writeFileSync(partial, 'half')
  const lockDir = path.join(getConfiguredCacheDir(), '.locks')
  fs.mkdirSync(lockDir, { recursive: true })
  const lock = tryLockFile(path.join(lockDir, `busy-${counter++}.lock`), false)
  t.ok(typeof lock === 'number')

  const busy = await removeIdlePartials()
  t.alike(busy.skipped, [{ reason: 'downloading' }])
  t.ok(fs.existsSync(partial))

  unlockAndClose(lock as number)
  const idle = await removeIdlePartials()
  t.ok(idle.partials >= 1)
  t.absent(fs.existsSync(partial))
})

test('cleanup: nothing leaves the models folder while a model is being resolved', async (t) => {
  useTempHome(t)
  const shared = sharedFile('arriving.gguf')
  const partial = `${sharedFile('arriving-next.gguf')}.part`
  fs.writeFileSync(partial, 'half')
  addApp('old-app', [shared])
  const unit = sharedRelPath(shared)!
  const release = await holdModelsWhileResolving()

  t.alike((await removeModelForAllApps(unit)).skipped, [{ model: unit, reason: 'downloading' }])
  t.alike((await removeIdlePartials()).skipped, [{ reason: 'downloading' }])
  t.alike((await removeAppStorage('old-app')).skipped, [
    { appName: 'old-app', reason: 'downloading' }
  ])
  t.ok(fs.existsSync(shared))
  t.ok(fs.existsSync(partial))
  t.ok(fs.existsSync(getAppDir('old-app')), 'the app keeps its folder until its links can go')

  release()
  t.alike((await removeAppStorage('old-app')).removed, [unit])
  t.absent(fs.existsSync(getAppDir('old-app')))
})

test('removeApp: the app cannot start while its storage is being removed', async (t) => {
  const home = useTempHome(t)
  const release = claimAppForRemoval(getAppDir('leaving-app'))
  t.ok(release)

  const blocked = startChild(t, 'registry', home, 'leaving-app', 0)
  await waitUntil(() => fs.existsSync(blocked.resultFile))
  t.absent(blocked.result().ok, 'refused while the removal holds the app')

  release!()
  const started = startChild(t, 'registry', home, 'leaving-app', 20_000)
  await waitUntil(() => fs.existsSync(started.resultFile))
  t.ok(started.result().ok)
  t.is(claimAppForRemoval(getAppDir('leaving-app')), null, 'and a running app cannot be claimed')
})

test('removeApp: links in a custom models folder the app used go too', async (t) => {
  useTempHome(t)
  const custom = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-custom-models-'))
  t.teardown(() => fs.rmSync(custom, { recursive: true, force: true }))
  const shared = path.join(custom, 'custom.gguf')
  fs.writeFileSync(shared, 'model bytes')
  const link = path.join(getAppLinksDir('old-app', custom), 'custom.gguf')
  fs.mkdirSync(path.dirname(link), { recursive: true })
  fs.linkSync(shared, link)
  fs.mkdirSync(getAppDir('old-app'), { recursive: true })
  fs.writeFileSync(
    path.join(getAppDir('old-app'), 'app.json'),
    JSON.stringify({ name: 'old-app', modelsDirs: [custom] })
  )

  const outcome = await removeAppStorage('old-app')
  t.alike(outcome.removed, ['custom.gguf'])
  t.absent(fs.existsSync(shared))
  t.absent(fs.existsSync(path.join(custom, '.apps', 'old-app')))
})

test('removeApp: takes an app the listing names by its folder, and refuses an unknown one', async (t) => {
  useTempHome(t)
  const folder = 'scope+unrecorded'
  fs.mkdirSync(path.join(getAppDir(folder), 'run', '0'), { recursive: true })
  t.ok((await listAppStorage()).some((app) => app.appName === folder))

  t.alike((await removeAppStorage(folder)).skipped, [])
  t.absent(fs.existsSync(getAppDir(folder)))
  await t.exception(
    () => removeAppStorage(`no-such-app-${Date.now()}`),
    /not an app with storage here/
  )
})

test('handler: replies with the apps, and rejects a path outside the models folder', async (t) => {
  useTempHome(t)
  const listed = await handleCleanupStorage({ type: 'cleanupStorage', action: 'list' })
  t.ok(listed.success)
  t.ok(Array.isArray(listed.apps))

  const refused = await handleCleanupStorage({
    type: 'cleanupStorage',
    action: 'removeModel',
    model: '../outside.gguf'
  })
  t.absent(refused.success)
  t.ok(refused.error?.includes('not a model'))
})

test('removeModel: refuses a folder of many models and a user folder', async (t) => {
  useTempHome(t)
  const modelsDir = getConfiguredCacheDir()
  const key = `many-${Date.now()}-${counter++}`
  const shard = path.join(modelsDir, 'sharded', key, 'm-00001-of-00001.gguf')
  fs.mkdirSync(path.dirname(shard), { recursive: true })
  fs.writeFileSync(shard, 'shard')
  const linked = await linkModelPath(shard)
  t.teardown(() => linked.hold.release())
  const userDir = path.join(modelsDir, `mine-${Date.now()}-${counter++}`)
  fs.mkdirSync(userDir, { recursive: true })
  fs.writeFileSync(path.join(userDir, 'model.gguf'), 'mine')
  t.teardown(() => fs.rmSync(userDir, { recursive: true, force: true }))

  for (const model of ['sharded', 'sets', 'onnx', path.basename(userDir), `sharded/${key}/x`]) {
    await t.exception(() => removeModelForAllApps(model, true), /not a model/, model)
  }
  t.ok(fs.existsSync(linked.path), "the loaded model's link stays")
  t.ok(fs.existsSync(path.join(userDir, 'model.gguf')))
})

test("list and removeModel: a model in another app's custom models folder", async (t) => {
  useTempHome(t)
  const custom = fs.mkdtempSync(path.join(os.tmpdir(), 'qvac-custom-models-'))
  t.teardown(() => fs.rmSync(custom, { recursive: true, force: true }))
  const shared = path.join(custom, 'custom.gguf')
  fs.writeFileSync(shared, 'model bytes')
  const link = path.join(getAppLinksDir('custom-app', custom), 'custom.gguf')
  fs.mkdirSync(path.dirname(link), { recursive: true })
  fs.linkSync(shared, link)
  fs.mkdirSync(getAppDir('custom-app'), { recursive: true })
  fs.writeFileSync(
    path.join(getAppDir('custom-app'), 'app.json'),
    JSON.stringify({ name: 'custom-app', modelsDirs: [custom] })
  )

  const app = (await listAppStorage()).find((entry) => entry.appName === 'custom-app')
  t.alike(app?.models, [{ unit: 'custom.gguf', bytes: 11, modelsDir: path.resolve(custom) }])

  await t.exception(
    () => removeModelForAllApps('custom.gguf', false, os.tmpdir()),
    /not a models folder/,
    'only a folder an app links into'
  )
  const outcome = await removeModelForAllApps('custom.gguf', false, custom)
  t.alike(outcome.removed, ['custom.gguf'])
  t.absent(fs.existsSync(shared) || fs.existsSync(link))
})

test('removeApp: an engine starting during the removal waits for it', async (t) => {
  const home = useTempHome(t)
  const release = claimAppForRemoval(getAppDir('leaving-engine'))
  t.ok(release)
  const engine = startChild(t, 'engine', home, 'leaving-engine', 20_000)
  await sleep(1_000)
  t.absent(fs.existsSync(engine.resultFile), 'not started while the removal holds the app')

  release!()
  await waitUntil(() => fs.existsSync(engine.resultFile))
  t.ok(engine.result().ok, engine.result().error)
  t.ok(engine.result().runDir?.startsWith(home), 'in the test home')
  t.is(claimAppForRemoval(getAppDir('leaving-engine')), null, 'and it holds its app once started')
})

test('list: models no app links get their own entry, and can be removed', async (t) => {
  useTempHome(t)
  const linked = sharedFile('linked.gguf')
  await linkHere(linked)
  const old = sharedFile('from-0-24.gguf')
  const oldUnit = sharedRelPath(old)!

  const apps = await listAppStorage()
  const unlinked = await listUnlinkedModels(apps)
  t.ok(
    unlinked.some((model) => model.unit === oldUnit && model.bytes === 11),
    'the model no app links'
  )
  t.absent(unlinked.some((model) => model.unit === sharedRelPath(linked)))

  const outcome = await removeModelForAllApps(oldUnit)
  t.alike(outcome.removed, [oldUnit])
  t.absent(fs.existsSync(old))
})

test("list: a user's unreadable folder in the models folder hides no model", async (t) => {
  useTempHome(t)
  const old = sharedFile('beside-locked.gguf')
  const locked = path.join(getConfiguredCacheDir(), `locked-${Date.now()}-${counter++}`)
  fs.mkdirSync(locked, { recursive: true })
  fs.chmodSync(locked, 0o000)
  let unlinked
  try {
    unlinked = await listUnlinkedModels(await listAppStorage())
  } finally {
    fs.chmodSync(locked, 0o755)
    fs.rmSync(locked, { recursive: true, force: true })
  }
  t.ok(unlinked.some((model) => model.unit === sharedRelPath(old)))
})

test('removeModel: refuses a model neither linked nor on disk', async (t) => {
  useTempHome(t)
  await t.exception(
    () => removeModelForAllApps(`no-such-${Date.now()}.gguf`),
    /not in the models folder/
  )
})

test("removePartials: leaves a user folder's .part files alone", async (t) => {
  useTempHome(t)
  const userDir = path.join(getConfiguredCacheDir(), `my-imports-${Date.now()}-${counter++}`)
  fs.mkdirSync(userDir, { recursive: true })
  t.teardown(() => fs.rmSync(userDir, { recursive: true, force: true }))
  const own = path.join(userDir, 'manual-download.part')
  fs.writeFileSync(own, 'mine')
  const sdk = `${sharedFile('sdk-download.gguf')}.part`
  fs.writeFileSync(sdk, 'half')

  await removeIdlePartials()
  t.ok(fs.existsSync(own), "the user's file stays")
  t.absent(fs.existsSync(sdk), "the SDK's partial download goes")
})

test('removeApp: an engine closed while it waits does not take a run folder later', async (t) => {
  const home = useTempHome(t)
  const release = claimAppForRemoval(getAppDir('closing-engine'))
  t.ok(release)
  const engine = startChild(t, 'close', home, 'closing-engine', 3_000)
  await waitUntil(() => fs.existsSync(engine.resultFile))
  t.ok(engine.result().ok, engine.result().error)
  t.is(engine.result().outcome, 'rejected', 'the request waiting on startup does not run')

  release!()
  await sleep(500)
  const claim = claimAppForRemoval(getAppDir('closing-engine'))
  t.ok(claim, 'the closed engine holds no run folder')
  claim?.()
  await engine.exited
})

test('cleanupStorage(): the in-process API returns the models no app links', async (t) => {
  const home = useTempHome(t)
  const old = sharedFile('api-unlinked.gguf')
  const child = startChild(t, 'cleanup', home, 'api-app', 0)
  await waitUntil(() => fs.existsSync(child.resultFile))
  t.ok(child.result().ok, child.result().error)
  t.ok(child.result().unlinked?.includes(sharedRelPath(old)!))
})

test('removeApp: a request whose engine closes before startup reaches the removal does not run', async (t) => {
  const home = useTempHome(t)
  const release = claimAppForRemoval(getAppDir('closing-at-once'))
  t.ok(release)
  t.teardown(() => release?.())
  const engine = startChild(t, 'close-now', home, 'closing-at-once', 0)
  await waitUntil(() => fs.existsSync(engine.resultFile))
  t.ok(engine.result().ok, engine.result().error)
  t.is(engine.result().outcome, 'rejected')
})

test('removeApp: a request whose engine closes just before a removal starts does not run', async (t) => {
  const home = useTempHome(t)
  const engine = startChild(t, 'close-claim', home, 'claimed-after-close', 0)
  await waitUntil(() => fs.existsSync(engine.resultFile))
  t.ok(engine.result().ok, engine.result().error)
  t.ok(engine.result().claimed, 'the removal took the app')
  t.is(engine.result().outcome, 'rejected')
})
