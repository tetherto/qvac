import test from 'brittle'
import fs from 'bare-fs'
import path from 'bare-path'
import { getConfiguredCacheDir } from '@/runtime/state'
import { getQvacPath } from '@/utils/qvac-paths'
import * as appStorage from '@/browser/app-storage'
import * as links from '@/browser/model-links'
import * as cleanup from '@/browser/storage-cleanup'
import { endRunRecord, getLastExit } from '@/runtime/run-record'
import { useTempHome } from './fixtures/app-home'

// The browser build has one storage namespace per origin and no hard links:
// a model loads from its resolved path, and a removal removes the files.

let counter = 0

function file(rel: string, content = 'model bytes'): string {
  const target = path.join(getConfiguredCacheDir(), ...rel.split('/'))
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, content)
  return target
}

function unique(name: string): string {
  return `${Date.now()}-${counter++}-${name}`
}

test('the browser build swaps in the storage modules without the native lock addon', async (t) => {
  const { readFile } = await import('bare-fs/promises')
  const pkg = JSON.parse(await readFile(new URL('../../../package.json', import.meta.url), 'utf8'))
  t.is(pkg.browser['./dist/runtime/app-storage.js'], './dist/browser/app-storage.js')
  t.is(pkg.browser['./dist/utils/cache/model-links.js'], './dist/browser/model-links.js')
  t.is(pkg.browser['./dist/utils/cache/storage-cleanup.js'], './dist/browser/storage-cleanup.js')
  t.is(pkg.browser['./dist/runtime/run-record-file.js'], './dist/browser/run-record-file.js')
  t.absent(pkg.browser['fs-native-extensions'])
})

test('browser app storage keeps the KV cache where the browser build kept it', (t) => {
  useTempHome(t)
  t.is(appStorage.getKvCacheRoot(), getQvacPath('kv-cache'))
  t.is(appStorage.getKvCacheDirIdsRoot(), getQvacPath('kv-cache-dir-ids'))
  t.is(appStorage.getRunDir(), getQvacPath('run'))
  t.absent(appStorage.isAppStorageBeingRemoved())
  const dir = appStorage.getRunPath('scratch')
  t.ok(fs.statSync(dir).isDirectory(), 'a run subfolder is created')
})

test('browser cleanupStorage rejects every action, the default listing included', async (t) => {
  const calls: Array<[string, () => Promise<unknown>]> = [
    ['listAppStorage', () => cleanup.listAppStorage()],
    ['listUnlinkedModels', () => cleanup.listUnlinkedModels([])],
    ['removeAppStorage', () => cleanup.removeAppStorage('app')],
    ['removeModelForAllApps', () => cleanup.removeModelForAllApps('model.gguf')],
    ['removeIdlePartials', () => cleanup.removeIdlePartials()]
  ]
  for (const [name, call] of calls) {
    await t.exception(
      call().then(() => undefined),
      /not available in the browser/,
      `${name} rejects`
    )
  }
})

test('browser model links: a model loads from its own path and holds its unit', async (t) => {
  useTempHome(t)
  const shared = file(unique('single.gguf'))
  const linked = await links.linkModelPath(shared)
  t.is(linked.path, shared, 'no link is made')
  t.alike(linked.hold.units, [links.sharedRelPath(shared)])
  t.ok(links.isUnitInUse(links.sharedRelPath(shared)!))
  t.is(links.sharedPathForLink(), null)
  linked.hold.release()
  linked.hold.release()
  t.absent(links.isUnitInUse(links.sharedRelPath(shared)!), 'released once, however often called')
})

test('browser model links: a path outside the models folder holds nothing', async (t) => {
  const home = useTempHome(t)
  const outside = path.join(home, 'mine', 'model.gguf')
  const linked = await links.linkModelPath(outside, [file(unique('beside.gguf'))])
  t.is(linked.path, outside)
  t.alike(linked.hold.units, [])
})

test('browser removal: a loaded model is kept, then removed once unloaded', async (t) => {
  useTempHome(t)
  const shared = file(unique('single.gguf'))
  fs.writeFileSync(`${shared}.complete`, '')
  const unit = links.sharedRelPath(shared)!
  const first = await links.linkModelPath(shared)
  const second = await links.linkModelPath(shared)

  t.is(await links.removeUnitForApp(unit), 'in-use')
  first.hold.release()
  t.is(await links.removeUnitForApp(unit), 'in-use', 'a second load still holds it')
  t.ok(fs.existsSync(shared), 'nothing is removed while in use')
  second.hold.release()

  t.is(await links.removeUnitForApp(unit), 'removed')
  t.absent(fs.existsSync(shared), 'the model file is gone')
  t.absent(fs.existsSync(`${shared}.complete`), 'and its completion marker')
})

test('browser removal: a folder unit keeps partial downloads unless asked', async (t) => {
  useTempHome(t)
  const folder = `sharded/${unique('unit')}`
  file(`${folder}/m-00001-of-00002.gguf`)
  file(`${folder}/m-00002-of-00002.gguf.part`)
  const unit = links.unitOf(`${folder}/m-00001-of-00002.gguf`)
  t.is(unit, folder)

  t.is(await links.removeUnitForApp(unit), 'kept', 'a partial download is left')
  const dir = path.join(getConfiguredCacheDir(), ...folder.split('/'))
  t.absent(fs.existsSync(path.join(dir, 'm-00001-of-00002.gguf')), 'the complete shard is removed')
  t.ok(fs.existsSync(path.join(dir, 'm-00002-of-00002.gguf.part')))

  t.is(await links.removeUnitForApp(unit, { removePartials: true }), 'removed')
  t.absent(fs.existsSync(dir), 'the folder is gone')
})

test('browser removal: a missing unit, and a link-only removal, change nothing', async (t) => {
  useTempHome(t)
  t.is(await links.removeUnitForApp(unique('missing.gguf')), 'removed')
  const shared = file(unique('single.gguf'))
  t.is(await links.removeUnitForApp(links.sharedRelPath(shared)!, { linkOnly: true }), 'kept')
  t.ok(fs.existsSync(shared))
  t.is(typeof links.claimModelsForCleanup(), 'function', 'a cleanup is never deferred to a resolve')
})

test('browser removal: 20 concurrent loads and removals of one unit never remove a held model', async (t) => {
  useTempHome(t)
  const shared = file(unique('single.gguf'))
  const unit = links.sharedRelPath(shared)!
  for (let round = 0; round < 20; round++) {
    const held = await Promise.all(Array.from({ length: 5 }, () => links.linkModelPath(shared)))
    const results = await Promise.all(Array.from({ length: 5 }, () => links.removeUnitForApp(unit)))
    t.ok(
      results.every((result) => result === 'in-use'),
      `round ${round}: held`
    )
    t.ok(fs.existsSync(shared))
    held.forEach((linked) => linked.hold.release())
    t.absent(links.isUnitInUse(unit))
  }
  t.is(await links.removeUnitForApp(unit), 'removed')
})

test('browser removal started first: a load arriving meanwhile finds the files gone, 20x', async (t) => {
  useTempHome(t)
  const name = unique('single.gguf')
  for (let round = 0; round < 20; round++) {
    const shared = file(name)
    const unit = links.sharedRelPath(shared)!
    const removal = links.removeUnitForApp(unit)
    const load = links.linkModelPath(shared).then(
      (linked) => linked,
      (error: unknown) => error
    )
    t.is(await removal, 'removed', `round ${round}: the removal runs`)
    t.ok((await load) instanceof links.SharedFileGoneError, `round ${round}: the load is told`)
    t.absent(links.isUnitInUse(unit), `round ${round}: and holds nothing`)
    t.absent(fs.existsSync(shared))
  }
})

test('browser load started first: a removal arriving meanwhile leaves the model, 20x', async (t) => {
  useTempHome(t)
  const shared = file(unique('single.gguf'))
  const unit = links.sharedRelPath(shared)!
  for (let round = 0; round < 20; round++) {
    const load = links.linkModelPath(shared)
    const removal = links.removeUnitForApp(unit)
    const linked = await load
    t.is(await removal, 'in-use', `round ${round}: the removal waits for the hold and keeps it`)
    t.ok(fs.existsSync(shared))
    linked.hold.release()
  }
  t.is(await links.removeUnitForApp(unit), 'removed')
})

test('browser load after a removal during its resolve: a removed shard is resolved again, 20x', async (t) => {
  useTempHome(t)
  for (let round = 0; round < 20; round++) {
    const folder = `sharded/${unique('unit')}`
    const first = file(`${folder}/m-00001-of-00002.gguf`)
    const second = `${first.slice(0, -'00001-of-00002.gguf'.length)}00002-of-00002.gguf`
    file(`${folder}/m-00002-of-00002.gguf.part`)
    // The resolve has checked shard 1 and is still downloading shard 2.
    t.is(await links.removeUnitForApp(links.unitOf(links.sharedRelPath(first)!)), 'kept')
    fs.renameSync(`${second}.part`, second)
    const load = await links.linkModelPath(first).then(
      (linked) => linked,
      (error: unknown) => error
    )
    t.ok(load instanceof links.SharedFileGoneError, `round ${round}: the load is told`)
    t.is((load as InstanceType<typeof links.SharedFileGoneError>).sharedPath, first)
    t.absent(links.isUnitInUse(links.unitOf(links.sharedRelPath(first)!)), 'and holds nothing')
  }
})

test('browser load: every shard and file beside the model must be present', async (t) => {
  useTempHome(t)
  const folder = `sharded/${unique('unit')}`
  const first = file(`${folder}/m-00001-of-00002.gguf`)
  file(`${folder}/m-00002-of-00002.gguf`)
  const beside = path.join(getConfiguredCacheDir(), unique('mmproj.gguf'))
  const linked = await links.linkModelPath(first)
  t.is(linked.path, first)
  linked.hold.release()
  await t.exception(links.linkModelPath(first, [beside]), /was removed before it could be linked/)
})

test('browser load: a name that only looks like a shard is passed on for the addon to validate and leaves no hold, 20x', async (t) => {
  useTempHome(t)
  for (let round = 0; round < 20; round++) {
    const model = file(`sharded/${unique('unit')}/model-00001-of-00000.gguf`)
    const unit = links.unitOf(links.sharedRelPath(model)!)
    const linked = await links.linkModelPath(model)
    t.is(linked.path, model, `round ${round}: its path is passed on unchanged`)
    linked.hold.release()
    t.absent(links.isUnitInUse(unit), `round ${round}: and its hold is gone once released`)
    t.is(await links.removeUnitForApp(unit), 'removed')
  }
})

test('browser load: a shard outside its stated count is still checked itself', async (t) => {
  useTempHome(t)
  const folder = `sharded/${unique('unit')}`
  file(`${folder}/m-00001-of-00002.gguf`)
  file(`${folder}/m-00002-of-00002.gguf`)
  const stray = path.join(getConfiguredCacheDir(), ...folder.split('/'), 'm-00003-of-00002.gguf')
  await t.exception(links.linkModelPath(stray), /was removed before it could be linked/)
  t.absent(links.isUnitInUse(folder), 'and holds nothing')
})

// Web Locks as every worker of an origin shares them: shared locks coexist,
// an exclusive one excludes all, and `ifAvailable` answers null at once.
class ModeLockManager {
  private readonly held = new Map<string, { mode: string; count: number }>()
  private readonly waiting: Array<() => boolean> = []

  request(
    name: string,
    options: { mode?: string; ifAvailable?: boolean },
    callback: (lock: { name: string } | null) => Promise<void> | undefined
  ): Promise<void> {
    const mode = options.mode ?? 'exclusive'
    const free = () => {
      const current = this.held.get(name)
      return !current || (mode === 'shared' && current.mode === 'shared')
    }
    const run = () => {
      const current = this.held.get(name)
      this.held.set(name, { mode, count: (current?.count ?? 0) + 1 })
      return Promise.resolve(callback({ name })).finally(() => {
        const after = this.held.get(name)!
        if (--after.count === 0) this.held.delete(name)
        for (let index = 0; index < this.waiting.length;) {
          if (this.waiting[index]!()) this.waiting.splice(index, 1)
          else index++
        }
      })
    }
    if (free()) return run()
    if (options.ifAvailable) return Promise.resolve(callback(null)).then(() => {})
    return new Promise<void>((resolve, reject) => {
      this.waiting.push(() => {
        if (!free()) return false
        run().then(resolve, reject)
        return true
      })
    })
  }
}

function useModeLocks(t: { teardown(fn: () => void): void }) {
  const scope = globalThis as { navigator?: { locks?: unknown } }
  const navigator = (scope.navigator ??= {})
  const saved = navigator.locks
  const locks = new ModeLockManager()
  navigator.locks = locks
  t.teardown(() => {
    navigator.locks = saved
  })
  return locks
}

// Another worker of the origin, holding a unit the way a load there does.
function holdElsewhere(locks: ModeLockManager, unit: string, mode: 'shared' | 'exclusive') {
  let release = () => {}
  let granted = () => {}
  const grant = new Promise<void>((resolve) => {
    granted = resolve
  })
  const done = locks.request(`qvac-model-unit:${unit}`, { mode }, () => {
    granted()
    return new Promise<void>((resolve) => {
      release = resolve
    })
  })
  return { granted: grant, release: () => release(), done }
}

test('browser removal: a model another worker holds is kept, then removed once released, 20x', async (t) => {
  useTempHome(t)
  const locks = useModeLocks(t)
  for (let round = 0; round < 20; round++) {
    const shared = file(unique('single.gguf'))
    const unit = links.sharedRelPath(shared)!
    const other = holdElsewhere(locks, unit, 'shared')
    await other.granted

    t.is(
      await links.removeUnitForApp(unit),
      'in-use',
      `round ${round}: the other worker's model stays`
    )
    t.ok(fs.existsSync(shared), `round ${round}: its file is still there`)

    const here = await links.linkModelPath(shared)
    t.ok(links.isUnitInUse(unit), `round ${round}: both workers may hold it at once`)
    here.hold.release()

    other.release()
    await other.done
    t.is(await links.removeUnitForApp(unit), 'removed', `round ${round}: removed once released`)
    t.absent(fs.existsSync(shared))
  }
})

test('browser load: a load waits for a removal running in another worker, then finds the files gone, 20x', async (t) => {
  useTempHome(t)
  const locks = useModeLocks(t)
  for (let round = 0; round < 20; round++) {
    const shared = file(unique('single.gguf'))
    const unit = links.sharedRelPath(shared)!
    const removal = holdElsewhere(locks, unit, 'exclusive')
    await removal.granted

    const load = links.linkModelPath(shared).then(
      (linked) => linked,
      (error: unknown) => error
    )
    await new Promise<void>((resolve) => setImmediate(resolve))
    fs.unlinkSync(shared)
    removal.release()

    t.ok((await load) instanceof links.SharedFileGoneError, `round ${round}: the load is told`)
    t.absent(links.isUnitInUse(unit), `round ${round}: and holds nothing`)
  }
})

test('browser run record: a tab reads the record no live tab holds', async (t) => {
  useTempHome(t)
  const held = new Set<string>()
  const scope = (globalThis as unknown as { navigator: { locks?: unknown } }).navigator
  const saved = scope.locks
  scope.locks = {
    async request(
      name: string,
      _options: object,
      callback: (lock: object | null) => Promise<void> | undefined
    ) {
      if (held.has(name)) return callback(null)
      held.add(name)
      await callback({ name })
      held.delete(name)
    }
  }
  t.teardown(async () => {
    appStorage.releaseRunSlot()
    await endRunRecord()
    scope.locks = saved
  })

  await appStorage.takeRunDir()
  t.is(getLastExit(), undefined, 'first run')
  appStorage.releaseRunSlot()
  held.add('qvac-run-0')
  await appStorage.takeRunDir()
  t.is(getLastExit(), undefined, 'the record of a live tab is not read as an ended run')
  appStorage.releaseRunSlot()
  held.delete('qvac-run-0')
  await appStorage.takeRunDir()
  t.is(getLastExit()?.reason, 'unknown', 'the ended run is found once its lock is free')
})
