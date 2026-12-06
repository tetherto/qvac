'use strict'

const test = require('brittle')
const binding = require('../../binding.browser.js')
const {
  CHECKPOINT_COMPLETE_BYTES,
  CHECKPOINT_COMPLETE_FILE,
  hydrateCheckpointTree,
  persistCompletedTree
} = require('../../browser/checkpoint-files.js')
const { persistTree, removeMatchingDirectories } = require('../../browser/persistent-files.js')
const { completedFinetuneEngine } = require('./helpers/browser-engine-fixtures.js')
const {
  eventually,
  fsError,
  installNavigator,
  installOpfsRoot,
  memoryFs,
  opfsDirectory,
  opfsHasName,
  opfsWrite,
  snapshotStoreName
} = require('./helpers/browser-files-fixtures.js')

function generationMarkerBytes(name) {
  const encoded = Uint8Array.from(name, (character) => character.charCodeAt(0))
  const bytes = new Uint8Array(5 + encoded.byteLength)
  bytes.set([81, 86, 65, 67, 2])
  bytes.set(encoded, 5)
  return bytes
}

test('browser directory persistence and pause-checkpoint cleanup hold 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const base = `/round-${iteration}`
      const source = Uint8Array.of(iteration, 1, 2, 3, 4, 5, 6)
      const checkpoint = Uint8Array.of(9, 8, 7, iteration)
      const first = { FS: memoryFs() }
      first.FS.set(`${base}/input.bin`, source)
      first.FS.set(`${base}/checkpoints/pause_checkpoint_step_1/state.bin`, source)
      first.FS.set(`${base}/checkpoints/checkpoint_step_2/state.bin`, checkpoint)
      first.FS.set(`${base}/output.bin`, checkpoint)
      t.ok(await persistTree(first, base), `persist tree ${iteration + 1}`)
      const persisted = await opfsDirectory(root, base, false)
      t.alike(
        persisted.children.get('output.bin').bytes,
        checkpoint,
        `persisted bytes ${iteration + 1}`
      )

      await removeMatchingDirectories(first, `${base}/checkpoints`, 'pause_checkpoint_step_')
      t.is(
        first.FS.exists(`${base}/checkpoints/pause_checkpoint_step_1`),
        false,
        `pause removed from memory ${iteration + 1}`
      )
      const checkpoints = await opfsDirectory(root, `${base}/checkpoints`, false)
      t.absent(
        checkpoints.children.get('pause_checkpoint_step_1'),
        `pause removed ${iteration + 1}`
      )
      t.ok(
        checkpoints.children.get('checkpoint_step_2'),
        `periodic checkpoint kept ${iteration + 1}`
      )
    }
  } finally {
    opfs.restore()
  }
})

test('browser checkpoint hydration ignores incomplete directories 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const base = `/checkpoint-recovery-${iteration}`
      const complete = `${base}/pause_checkpoint_step_00000001`
      const partial = `${base}/pause_checkpoint_step_00000002`
      await opfsWrite(root, `${complete}/model.gguf`, Uint8Array.of(1, iteration))
      await opfsWrite(root, `${complete}/${CHECKPOINT_COMPLETE_FILE}`, CHECKPOINT_COMPLETE_BYTES)
      await opfsWrite(root, `${partial}/model.gguf`, Uint8Array.of(2, iteration))

      const module = { FS: memoryFs() }
      module.FS.set(`${partial}/model.gguf`, Uint8Array.of(9, iteration))
      t.ok(await hydrateCheckpointTree(module, base), `checkpoint root ${iteration + 1}`)
      t.ok(module.FS.exists(`${complete}/model.gguf`), `complete restored ${iteration + 1}`)
      t.is(module.FS.exists(`${partial}/model.gguf`), false, `partial skipped ${iteration + 1}`)
      t.is(
        module.FS.exists(`${complete}/${CHECKPOINT_COMPLETE_FILE}`),
        false,
        `marker stays outside MEMFS ${iteration + 1}`
      )

      module.FS.set(`${partial}/model.gguf`, Uint8Array.of(3, iteration))
      await persistCompletedTree(module, partial)
      const restarted = { FS: memoryFs() }
      await hydrateCheckpointTree(restarted, base)
      t.alike(
        restarted.FS.bytes(`${partial}/model.gguf`),
        Uint8Array.of(3, iteration),
        `completed tree restored ${iteration + 1}`
      )
    }
  } finally {
    opfs.restore()
  }
})

test('invalid and orphan checkpoint generations preserve pending MEMFS state 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const checkpointRoot = `/invalid-generations-${iteration}`
      await opfsWrite(
        root,
        `${checkpointRoot}/pause_checkpoint_step_malformed/${CHECKPOINT_COMPLETE_FILE}`,
        generationMarkerBytes('../escape')
      )
      await opfsWrite(
        root,
        `${checkpointRoot}/pause_checkpoint_step_missing/${CHECKPOINT_COMPLETE_FILE}`,
        generationMarkerBytes('.qvac-data-missing')
      )
      await opfsWrite(
        root,
        `${checkpointRoot}/pause_checkpoint_step_orphan/.qvac-data-orphan/state.bin`,
        Uint8Array.of(7, iteration)
      )
      const module = { FS: memoryFs() }
      const sentinel = `${checkpointRoot}/pause_checkpoint_step_pending/state.bin`
      module.FS.set(sentinel, Uint8Array.of(9, iteration))

      t.ok(await hydrateCheckpointTree(module, checkpointRoot), `root scanned ${iteration + 1}`)
      t.alike(
        module.FS.bytes(sentinel),
        Uint8Array.of(9, iteration),
        `pending state preserved ${iteration + 1}`
      )
    }
  } finally {
    opfs.restore()
  }
})

test('browser checkpoint replacement preserves the prior generation on failure 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const checkpointRoot = `/atomic-checkpoints-${iteration}`
      const checkpoint = `${checkpointRoot}/pause_checkpoint_step_1`
      const modelPath = `${checkpoint}/model.gguf`
      const markerPath = `${checkpoint}/${CHECKPOINT_COMPLETE_FILE}`
      const oldBytes = Uint8Array.of(1, iteration)
      const newBytes = Uint8Array.of(2, iteration)
      await opfsWrite(root, modelPath, oldBytes)
      await opfsWrite(root, markerPath, CHECKPOINT_COMPLETE_BYTES)
      await opfsWrite(
        root,
        `${checkpoint}/.qvac-data-orphan/model.gguf`,
        Uint8Array.of(99, iteration)
      )
      const directory = await opfsDirectory(root, checkpoint, false)
      directory.failDescendantFile = { enabled: true, error: fsError('QuotaExceededError') }

      const module = { FS: memoryFs() }
      module.FS.set(modelPath, newBytes)
      await t.exception.all(
        () => persistCompletedTree(module, checkpoint),
        /QuotaExceededError/,
        `checkpoint write failed ${iteration + 1}`
      )
      t.alike(
        directory.children.get(CHECKPOINT_COMPLETE_FILE).bytes,
        CHECKPOINT_COMPLETE_BYTES,
        `old marker preserved ${iteration + 1}`
      )

      t.ok(
        await hydrateCheckpointTree(module, checkpointRoot),
        `same-module recovery scanned ${iteration + 1}`
      )
      t.alike(
        module.FS.bytes(modelPath),
        oldBytes,
        `same-module old bytes restored ${iteration + 1}`
      )
      const restarted = { FS: memoryFs() }
      t.ok(
        await hydrateCheckpointTree(restarted, checkpointRoot),
        `restart recovery scanned ${iteration + 1}`
      )
      t.alike(
        restarted.FS.bytes(modelPath),
        oldBytes,
        `restart old bytes restored ${iteration + 1}`
      )

      module.FS.set(modelPath, newBytes)
      await persistCompletedTree(module, checkpoint)
      t.ok(directory.children.get(CHECKPOINT_COMPLETE_FILE), `retry marked ${iteration + 1}`)
      t.absent(directory.children.get('.qvac-data-orphan'), `orphan removed ${iteration + 1}`)
      const recovered = { FS: memoryFs() }
      await hydrateCheckpointTree(recovered, checkpointRoot)
      t.alike(recovered.FS.bytes(modelPath), newBytes, `retry bytes ${iteration + 1}`)
    }
  } finally {
    opfs.restore()
  }
})

test('browser checkpoint markers cannot survive incomplete commits 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const checkpointRoot = `/marker-checkpoints-${iteration}`
      const checkpoint = `${checkpointRoot}/pause_checkpoint_step_1`
      const modelPath = `${checkpoint}/model.gguf`
      const module = { FS: memoryFs() }
      module.FS.set(modelPath, Uint8Array.of(7, iteration))
      const directory = await opfsDirectory(root, checkpoint)
      const getFileHandle = directory.getFileHandle.bind(directory)
      let markerFailure = null
      directory.getFileHandle = async (name, options) => {
        const handle = await getFileHandle(name, options)
        if (name === CHECKPOINT_COMPLETE_FILE && markerFailure) {
          handle[markerFailure] = fsError('QuotaExceededError')
          markerFailure = null
        }
        return handle
      }

      for (const failure of ['failCreateWritable', 'failClose']) {
        markerFailure = failure
        await t.exception.all(
          () => persistCompletedTree(module, checkpoint),
          /QuotaExceededError/,
          `${failure} surfaced ${iteration + 1}`
        )
        t.absent(
          directory.children.get(CHECKPOINT_COMPLETE_FILE),
          `${failure} marker removed ${iteration + 1}`
        )
        const restarted = { FS: memoryFs() }
        await hydrateCheckpointTree(restarted, checkpointRoot)
        t.is(
          restarted.FS.exists(modelPath),
          false,
          `${failure} checkpoint refused ${iteration + 1}`
        )
      }

      await persistCompletedTree(module, checkpoint)
      const marker = directory.children.get(CHECKPOINT_COMPLETE_FILE)
      t.ok(marker.bytes.byteLength > 5, `valid marker committed ${iteration + 1}`)
      const recovered = { FS: memoryFs() }
      await hydrateCheckpointTree(recovered, checkpointRoot)
      t.alike(
        recovered.FS.bytes(modelPath),
        Uint8Array.of(7, iteration),
        `checkpoint recovered ${iteration + 1}`
      )
    }
  } finally {
    opfs.restore()
  }
})

test('browser checkpoint persistence is optional without OPFS 20x', async (t) => {
  const environment = installNavigator(undefined)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      t.is(
        await persistCompletedTree({}, `/checkpoints-${iteration}`),
        false,
        `no persistence ${iteration + 1}`
      )
    }
  } finally {
    environment.restore()
  }
})

test('missing checkpoint trees never receive completion markers 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const path = `/missing-checkpoints-${iteration}/checkpoint_step_1`
      const module = { FS: memoryFs() }
      module.FS.set(`${path}/sentinel.bin`, Uint8Array.of(iteration))
      const source = { FS: memoryFs() }
      t.is(await persistCompletedTree(source, path), false, `missing ${iteration + 1}`)
      const directory = await opfsDirectory(root, `/missing-checkpoints-${iteration}`, false).catch(
        () => null
      )
      t.is(directory, null, `no marker directory ${iteration + 1}`)
      t.is(
        await hydrateCheckpointTree(module, `/missing-checkpoints-${iteration}`),
        false,
        `missing hydrate source ${iteration + 1}`
      )
      t.ok(module.FS.exists(`${path}/sentinel.bin`), `MEMFS preserved ${iteration + 1}`)
    }
  } finally {
    opfs.restore()
  }
})

test('missing MEMFS checkpoint sources preserve existing durable checkpoints 20x', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const checkpointRoot = `/durable-checkpoints-${iteration}`
      const checkpoint = `${checkpointRoot}/pause_checkpoint_step_1`
      const modelPath = `${checkpoint}/model.gguf`
      const markerPath = `${checkpoint}/${CHECKPOINT_COMPLETE_FILE}`
      const bytes = Uint8Array.of(8, iteration)
      await opfsWrite(root, modelPath, bytes)
      await opfsWrite(root, markerPath, CHECKPOINT_COMPLETE_BYTES)

      t.is(
        await persistCompletedTree({ FS: memoryFs() }, checkpoint),
        false,
        `missing source refused ${iteration + 1}`
      )
      const directory = await opfsDirectory(root, checkpoint, false)
      t.alike(
        directory.children.get(CHECKPOINT_COMPLETE_FILE).bytes,
        CHECKPOINT_COMPLETE_BYTES,
        `marker preserved ${iteration + 1}`
      )
      const restarted = { FS: memoryFs() }
      await hydrateCheckpointTree(restarted, checkpointRoot)
      t.alike(restarted.FS.bytes(modelPath), bytes, `old checkpoint restored ${iteration + 1}`)
    }
  } finally {
    opfs.restore()
  }
})

test('browser checkpoint helpers reject traversal before mutating MEMFS 20x', async (t) => {
  const opfs = installOpfsRoot()
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const invalid = `/checkpoints-${iteration}/../cache`
      const checkpoint = `${invalid}/pause_checkpoint_step_1/state.bin`
      for (const operation of [
        (module) => hydrateCheckpointTree(module, invalid),
        (module) => removeMatchingDirectories(module, invalid, 'pause_checkpoint_step_')
      ]) {
        const module = { FS: memoryFs() }
        module.FS.set(checkpoint, Uint8Array.of(iteration))
        let failure = null
        try {
          await operation(module)
        } catch (error) {
          failure = error
        }
        t.ok(failure instanceof TypeError, `traversal rejected ${iteration + 1}`)
        t.ok(module.FS.exists(checkpoint), `sentinel untouched ${iteration + 1}`)
      }
    }
  } finally {
    opfs.restore()
  }
})

test('a checkpoint around a snapshot folder leaves the snapshots out of OPFS 20x', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(completedFinetuneEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const checkpoints = `/checkpoint-snapshots-${iteration}`
      // The model keeps its snapshots inside the folder a checkpoint commits.
      const directory = `${checkpoints}/checkpoint_step_2`
      const handle = binding.createInstance(
        {},
        {
          path: '',
          projectionPath: '',
          config: { cache_checkpoint_storage: 'disk', cache_checkpoint_dir: directory }
        },
        () => {}
      )
      await binding.activate(handle)
      const module = handle.engine.module
      module.FS.set(`${directory}/${snapshotStoreName(iteration)}/seq-0.bin`, Uint8Array.of(1))
      await binding.finetune(handle, {
        trainDatasetDir: `/checkpoint-snapshots-train-${iteration}.jsonl`,
        outputParametersDir: `/checkpoint-snapshots-output-${iteration}`,
        checkpointSaveDir: checkpoints
      })
      await eventually(() => binding.activeJobs(handle) === 0)
      const committed = await opfsDirectory(opfs.root, directory, false)
      t.ok(opfsHasName(committed, 'state.bin'), `checkpoint committed ${iteration + 1}`)
      t.absent(opfsHasName(opfs.root, 'qvac_llamacpp_'), `snapshot stays out ${iteration + 1}`)
      await binding.destroyInstance(handle)
    }
  } finally {
    opfs.restore()
  }
})

test('a snapshot directory inside a pause checkpoint folder is refused at load 20x', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(completedFinetuneEngine)
  try {
    for (let iteration = 0; iteration < 20; iteration++) {
      const checkpoints = `/pause-snapshots-${iteration}`
      const pause = `${checkpoints}/pause_checkpoint_step_00000001`
      for (const directory of [pause, `${pause}/snapshots`, `.${pause}/./snapshots`]) {
        const handle = binding.createInstance(
          {},
          {
            path: '',
            projectionPath: '',
            config: { cache_checkpoint_storage: 'disk', cache_checkpoint_dir: directory }
          },
          () => {}
        )
        await t.exception.all(
          () => binding.activate(handle),
          /cache_checkpoint_dir must not be inside a pause_checkpoint_step_\* folder/,
          `${directory} ${iteration + 1}`
        )
        await binding.destroyInstance(handle)
      }
      // Beside a pause checkpoint folder is allowed.
      const handle = binding.createInstance(
        {},
        {
          path: '',
          projectionPath: '',
          config: { cache_checkpoint_storage: 'disk', cache_checkpoint_dir: checkpoints }
        },
        () => {}
      )
      await binding.activate(handle)
      await binding.destroyInstance(handle)
    }
  } finally {
    opfs.restore()
  }
})
