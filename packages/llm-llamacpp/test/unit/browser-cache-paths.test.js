'use strict'

const test = require('brittle')
const binding = require('../../binding.browser.js')
const { persistenceOrderingEngine } = require('./helpers/browser-engine-fixtures.js')
const {
  eventually,
  installOpfsRoot,
  opfsDirectory,
  opfsHasName,
  opfsWrite,
  snapshotStoreName
} = require('./helpers/browser-files-fixtures.js')

test('unsafe cache paths never dispatch, mutate MEMFS, or poison unload 20x', async (t) => {
  binding._setEngineFactoryForTest(persistenceOrderingEngine)
  for (let iteration = 0; iteration < 20; iteration++) {
    const events = []
    const handle = binding.createInstance(
      {},
      { path: '', projectionPath: '', config: {} },
      (_owner, event, _data, error) => events.push({ event, error })
    )
    await binding.activate(handle)
    const module = handle.engine.module
    const callsBefore = module.runCalls
    module.FS.set('/sentinel.bin', Uint8Array.of(9, iteration))
    for (const unsafe of [
      `/unsafe-cache-${iteration}/../sentinel.bin`,
      `/unsafe-cache-${iteration}/..\0suffix/sentinel.bin`
    ]) {
      await t.exception.all(
        () =>
          binding.runJob(
            handle,
            [{ type: 'text', input: 'unsafe', cacheKey: unsafe, generationParams: {} }],
            false
          ),
        /Invalid OPFS path/,
        `unsafe cache rejected ${iteration + 1}`
      )
      t.is(binding.activeJobs(handle), 0, `unsafe cache not admitted ${iteration + 1}`)
      t.is(module.runCalls, callsBefore, `native call not dispatched ${iteration + 1}`)
      t.alike(
        module.FS.bytes('/sentinel.bin'),
        Uint8Array.of(9, iteration),
        `sentinel untouched ${iteration + 1}`
      )
    }
    t.is(events.length, 0, `no callback emitted ${iteration + 1}`)
    await binding.destroyInstance(handle)
    t.pass(`unload succeeds ${iteration + 1}`)
  }
})

test('cache keys and finetune paths inside a snapshot folder are refused 20x', async (t) => {
  const opfs = installOpfsRoot()
  try {
    for (let run = 0; run < 40; run++) {
      const iteration = run >> 1
      const cooperative = run % 2 === 1
      binding._setEngineFactoryForTest((options) => persistenceOrderingEngine(options, cooperative))
      const directory = `/refused-snapshots-${cooperative}-${iteration}`
      const store = `${directory}/${snapshotStoreName(iteration)}`
      const errors = []
      const handle = binding.createInstance(
        {},
        {
          path: '',
          projectionPath: '',
          config: {
            cache_checkpoint_storage: 'disk',
            cache_checkpoint_dir: directory,
            parallel: cooperative ? 2 : 1
          }
        },
        (_owner, event, _data, error) => {
          if (event === 'Error') errors.push(error)
        }
      )
      await binding.activate(handle)
      const module = handle.engine.module
      module.FS.set(`${store}/seq-0.bin`, Uint8Array.of(1))
      for (const key of ['cacheKey', 'baseCacheKey']) {
        errors.length = 0
        await binding
          .runJob(handle, [
            { type: 'text', input: 'hi', [key]: `${store}/conv.bin`, generationParams: {} }
          ])
          .catch((error) => errors.push(error))
        await eventually(() => binding.activeJobs(handle) === 0)
        t.ok(
          /is inside a model's snapshot folder/.test(errors[0]?.message),
          `${key} ${cooperative} ${iteration + 1}`
        )
      }
      for (const operation of ['saveCache', 'discardCache']) {
        await t.exception.all(
          () => binding[operation](handle, `${store}/conv.bin`),
          /is inside a model's snapshot folder/,
          `${operation} ${cooperative} ${iteration + 1}`
        )
      }
      for (const key of [
        'trainDatasetDir',
        'evalDatasetPath',
        'chatTemplatePath',
        'outputParametersDir',
        'checkpointSaveDir'
      ]) {
        await t.exception.all(
          () =>
            binding.finetune(handle, {
              trainDatasetDir: `/refused-train-${iteration}.jsonl`,
              outputParametersDir: `/refused-output-${iteration}`,
              [key]: `${store}/${key}`
            }),
          /is inside a model's snapshot folder/,
          `${key} ${cooperative} ${iteration + 1}`
        )
      }
      t.ok(
        module.FS.exists(`${store}/seq-0.bin`),
        `snapshot untouched ${cooperative} ${iteration + 1}`
      )

      // Only the folder mkdtemp makes is private: a user file beside it with a
      // similar name is an ordinary cache key.
      const userKey = `${directory}/qvac_llamacpp_user.bin`
      errors.length = 0
      await binding.runJob(handle, [
        { type: 'text', input: 'hi', cacheKey: userKey, generationParams: {} }
      ])
      await eventually(() => binding.activeJobs(handle) === 0)
      t.is(errors.length, 0, `similar name runs ${cooperative} ${iteration + 1}`)
      const opfsDirectoryHandle = await opfsDirectory(opfs.root, directory, false)
      t.ok(
        opfsDirectoryHandle.children.has('qvac_llamacpp_user.bin'),
        `similar name persisted ${cooperative} ${iteration + 1}`
      )
      await binding.destroyInstance(handle)
    }
  } finally {
    opfs.restore()
  }
})

test('a directory cache key is refused and nothing in it is copied or freed 20x', async (t) => {
  const opfs = installOpfsRoot()
  try {
    for (const cooperative of [false, true]) {
      binding._setEngineFactoryForTest((options) => {
        const module = persistenceOrderingEngine(options, cooperative)
        // As natively, the engine cannot write a conversation over a directory.
        const set = module.FS.set
        module.FS.set = function (path, bytes) {
          if (module.FS.exists(path) && !module.FS.isFile(module.FS.stat(path).mode)) return
          return set.call(this, path, bytes)
        }
        return module
      })
      for (let iteration = 0; iteration < 20; iteration++) {
        for (const around of ['base', 'parent']) {
          const label = `${cooperative} ${around} ${iteration + 1}`
          const parent = `/directory-key-${cooperative}-${around}-${iteration}`
          const directory = `${parent}/snapshots`
          const cacheKey = around === 'base' ? directory : parent
          const userFile = `${cacheKey}/user.bin`
          const snapshot = `${directory}/${snapshotStoreName(iteration)}/seq-0.bin`
          const owner = binding.createInstance(
            {},
            {
              path: '',
              projectionPath: '',
              config: { cache_checkpoint_storage: 'disk', cache_checkpoint_dir: directory }
            },
            () => {}
          )
          const errors = []
          const other = binding.createInstance(
            {},
            { path: '', projectionPath: '', config: { parallel: cooperative ? 2 : 1 } },
            (_owner, event, _data, error) => {
              if (event === 'Error') errors.push(error)
            }
          )
          await binding.activate(owner)
          await binding.activate(other)
          const module = owner.engine.module
          module.FS.set(snapshot, Uint8Array.of(1))
          module.FS.set(userFile, Uint8Array.of(2))
          for (const key of ['cacheKey', 'baseCacheKey']) {
            errors.length = 0
            await binding
              .runJob(other, [{ type: 'text', input: 'hi', [key]: cacheKey, generationParams: {} }])
              .catch((error) => errors.push(error))
            await eventually(() => binding.activeJobs(other) === 0)
            t.ok(/Cannot keep a cache file/.test(errors[0]?.message), `${key} refused ${label}`)
          }
          await t.exception.all(
            () => binding.saveCache(other, cacheKey),
            /Cannot keep a cache file/,
            `saveCache refused ${label}`
          )
          t.is(other.files.cachePaths.size, 0, `not tracked ${label}`)
          await binding.destroyInstance(other)
          t.absent(opfsHasName(opfs.root, 'user.bin'), `user file not copied ${label}`)
          t.absent(opfsHasName(opfs.root, 'qvac_llamacpp_'), `snapshots not copied ${label}`)
          t.alike(module.FS.bytes(userFile), Uint8Array.of(2), `user file kept ${label}`)
          t.alike(module.FS.bytes(snapshot), Uint8Array.of(1), `snapshot kept ${label}`)
          await binding.destroyInstance(owner)
        }
      }
    }
  } finally {
    opfs.restore()
  }
})

test('a cache key that is a directory only in OPFS is refused and unload completes 20x', async (t) => {
  const opfs = installOpfsRoot()
  try {
    for (const cooperative of [false, true]) {
      binding._setEngineFactoryForTest((options) => persistenceOrderingEngine(options, cooperative))
      for (let iteration = 0; iteration < 20; iteration++) {
        const label = `${cooperative} ${iteration + 1}`
        const cacheKey = `/opfs-directory-${cooperative}-${iteration}`
        await opfsWrite(opfs.root, `${cacheKey}/inside.bin`, Uint8Array.of(iteration))
        const errors = []
        const handle = binding.createInstance(
          {},
          { path: '', projectionPath: '', config: { parallel: cooperative ? 2 : 1 } },
          (_owner, event, _data, error) => {
            if (event === 'Error') errors.push(error)
          }
        )
        await binding.activate(handle)
        for (const key of ['cacheKey', 'baseCacheKey']) {
          errors.length = 0
          await binding
            .runJob(handle, [{ type: 'text', input: 'hi', [key]: cacheKey, generationParams: {} }])
            .catch((error) => errors.push(error))
          await eventually(() => binding.activeJobs(handle) === 0)
          t.ok(/Cannot keep a cache file/.test(errors[0]?.message), `${key} refused ${label}`)
        }
        await t.exception.all(
          () => binding.saveCache(handle, cacheKey),
          /Cannot keep a cache file/,
          `saveCache refused ${label}`
        )
        t.is(handle.files.cachePaths.size, 0, `not tracked ${label}`)
        await binding.destroyInstance(handle)
        t.is(handle.engine, null, `unload completes ${label}`)
        const directory = await opfsDirectory(opfs.root, cacheKey, false)
        t.alike(directory.children.get('inside.bin').bytes, Uint8Array.of(iteration), label)
      }
    }
  } finally {
    opfs.restore()
  }
})

test('a cache key under a file, in memory or in OPFS, is refused and unload completes 20x', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(persistenceOrderingEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      for (const where of ['opfs', 'memory']) {
        const label = `${where} ${iteration + 1}`
        const file = `/blocking-${where}-${iteration}`
        const cacheKey = `${file}/conv.bin`
        const errors = []
        const handle = binding.createInstance(
          {},
          { path: '', config: {} },
          (_owner, event, _data, error) => {
            if (event === 'Error') errors.push(error)
          }
        )
        await binding.activate(handle)
        if (where === 'opfs') await opfsWrite(opfs.root, file, Uint8Array.of(iteration))
        else handle.engine.module.FS.set(file, Uint8Array.of(iteration))
        await binding.runJob(handle, [
          { type: 'text', input: 'hi', cacheKey, generationParams: {} }
        ])
        await eventually(() => binding.activeJobs(handle) === 0)
        t.ok(/Cannot keep a cache file/.test(errors[0]?.message), `run refused ${label}`)
        await t.exception.all(
          () => binding.saveCache(handle, cacheKey),
          /Cannot keep a cache file/,
          `saveCache refused ${label}`
        )
        t.is(handle.files.cachePaths.size, 0, `not tracked ${label}`)
        await binding.destroyInstance(handle)
        t.is(handle.engine, null, `unload completes ${label}`)
      }
    }
  } finally {
    opfs.restore()
  }
})

test('cache persistence copies only the cache file, never a directory at its path 20x', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest((options) => persistenceOrderingEngine(options))
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const cacheKey = `/replaced-key-${iteration}`
      const handle = binding.createInstance({}, { path: '', config: {} }, () => {})
      await binding.activate(handle)
      const module = handle.engine.module
      await binding.runJob(handle, [{ type: 'text', input: 'hi', cacheKey, generationParams: {} }])
      await eventually(() => binding.activeJobs(handle) === 0)
      t.is(handle.files.cachePaths.size, 1, `tracked ${iteration + 1}`)
      module.FS.unlink(cacheKey)
      module.FS.set(`${cacheKey}/inside.bin`, Uint8Array.of(iteration))
      await binding.runJob(handle, [{ type: 'text', input: 'hi', generationParams: {} }])
      await eventually(() => binding.activeJobs(handle) === 0)
      t.absent(opfsHasName(opfs.root, 'inside.bin'), `run terminal ${iteration + 1}`)
      await binding.destroyInstance(handle)
      t.absent(opfsHasName(opfs.root, 'inside.bin'), `unload ${iteration + 1}`)
    }
  } finally {
    opfs.restore()
  }
})
