'use strict'

const test = require('brittle')
const binding = require('../../binding.browser.js')
const {
  CHECKPOINT_COMPLETE_FILE,
  hydrateCheckpointTree,
  persistCompletedTree
} = require('../../browser/checkpoint-files.js')
const { persistTree, removeMatchingDirectories } = require('../../browser/persistent-files.js')
const { completedFinetuneEngine } = require('../mocks/browser-engine.js')
const {
  checkpointMarkerBytes,
  eventually,
  fsError,
  installNavigator,
  installOpfsRoot,
  memoryFs,
  opfsDirectory,
  opfsHasName,
  opfsWrite,
  snapshotStoreName,
  writeCommittedCheckpoint
} = require('../mocks/browser-opfs.js')

test('browser directory persistence and pause-checkpoint cleanup', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  try {
    const base = '/round'
    const source = Uint8Array.of(1, 2, 3, 4, 5, 6)
    const checkpoint = Uint8Array.of(9, 8, 7)
    const first = { FS: memoryFs() }
    first.FS.set(`${base}/input.bin`, source)
    first.FS.set(`${base}/checkpoints/pause_checkpoint_step_1/state.bin`, source)
    first.FS.set(`${base}/checkpoints/checkpoint_step_2/state.bin`, checkpoint)
    first.FS.set(`${base}/output.bin`, checkpoint)
    t.ok(await persistTree(first, base), 'persist tree')
    const persisted = await opfsDirectory(root, base, false)
    t.alike(persisted.children.get('output.bin').bytes, checkpoint, 'persisted bytes')

    await removeMatchingDirectories(first, `${base}/checkpoints`, 'pause_checkpoint_step_')
    t.is(
      first.FS.exists(`${base}/checkpoints/pause_checkpoint_step_1`),
      false,
      'pause removed from memory'
    )
    const checkpoints = await opfsDirectory(root, `${base}/checkpoints`, false)
    t.absent(checkpoints.children.get('pause_checkpoint_step_1'), 'pause removed')
    t.ok(checkpoints.children.get('checkpoint_step_2'), 'periodic checkpoint kept')
  } finally {
    opfs.restore()
  }
})

test('browser checkpoint hydration ignores incomplete directories', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  try {
    const base = '/checkpoint-recovery'
    const complete = `${base}/pause_checkpoint_step_00000001`
    const partial = `${base}/pause_checkpoint_step_00000002`
    const generation = await writeCommittedCheckpoint(root, complete, {
      'model.gguf': Uint8Array.of(1)
    })
    // A generation staged without a marker, as an interrupted commit leaves it.
    await opfsWrite(root, `${partial}/.qvac-data-partial/model.gguf`, Uint8Array.of(2))

    const module = { FS: memoryFs() }
    module.FS.set(`${partial}/model.gguf`, Uint8Array.of(9))
    t.ok(await hydrateCheckpointTree(module, base), 'checkpoint root')
    t.alike(module.FS.bytes(`${complete}/model.gguf`), Uint8Array.of(1), 'complete restored')
    t.is(module.FS.exists(`${partial}/model.gguf`), false, 'partial skipped')
    t.is(
      module.FS.exists(`${complete}/${CHECKPOINT_COMPLETE_FILE}`),
      false,
      'marker stays outside MEMFS'
    )
    t.is(module.FS.exists(`${complete}/${generation}`), false, 'generation stays outside MEMFS')

    module.FS.set(`${partial}/model.gguf`, Uint8Array.of(3))
    await persistCompletedTree(module, partial)
    const restarted = { FS: memoryFs() }
    await hydrateCheckpointTree(restarted, base)
    t.alike(
      restarted.FS.bytes(`${partial}/model.gguf`),
      Uint8Array.of(3),
      'completed tree restored'
    )
  } finally {
    opfs.restore()
  }
})

test('invalid and orphan checkpoint generations preserve pending MEMFS state', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  try {
    const checkpointRoot = '/invalid-generations'
    await opfsWrite(
      root,
      `${checkpointRoot}/pause_checkpoint_step_malformed/${CHECKPOINT_COMPLETE_FILE}`,
      checkpointMarkerBytes('../escape')
    )
    await opfsWrite(
      root,
      `${checkpointRoot}/pause_checkpoint_step_missing/${CHECKPOINT_COMPLETE_FILE}`,
      checkpointMarkerBytes('.qvac-data-missing')
    )
    await opfsWrite(
      root,
      `${checkpointRoot}/pause_checkpoint_step_orphan/.qvac-data-orphan/state.bin`,
      Uint8Array.of(7)
    )
    const module = { FS: memoryFs() }
    const sentinel = `${checkpointRoot}/pause_checkpoint_step_pending/state.bin`
    module.FS.set(sentinel, Uint8Array.of(9))

    t.ok(await hydrateCheckpointTree(module, checkpointRoot), 'root scanned')
    t.alike(module.FS.bytes(sentinel), Uint8Array.of(9), 'pending state preserved')
  } finally {
    opfs.restore()
  }
})

test('browser checkpoint replacement preserves the prior generation on failure', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  try {
    const checkpointRoot = '/atomic-checkpoints'
    const checkpoint = `${checkpointRoot}/pause_checkpoint_step_1`
    const modelPath = `${checkpoint}/model.gguf`
    const oldBytes = Uint8Array.of(1)
    const newBytes = Uint8Array.of(2)
    const prior = await writeCommittedCheckpoint(root, checkpoint, { 'model.gguf': oldBytes })
    await opfsWrite(root, `${checkpoint}/.qvac-data-orphan/model.gguf`, Uint8Array.of(99))
    const directory = await opfsDirectory(root, checkpoint, false)
    directory.failDescendantFile = { enabled: true, error: fsError('QuotaExceededError') }

    const module = { FS: memoryFs() }
    module.FS.set(modelPath, newBytes)
    await t.exception.all(
      () => persistCompletedTree(module, checkpoint),
      /QuotaExceededError/,
      'checkpoint write failed'
    )
    t.alike(
      directory.children.get(CHECKPOINT_COMPLETE_FILE).bytes,
      checkpointMarkerBytes(prior),
      'old marker preserved'
    )
    t.alike(
      [...directory.children.keys()].sort(),
      [CHECKPOINT_COMPLETE_FILE, '.qvac-data-fixture', '.qvac-data-orphan'],
      'prior generation kept and the failed one removed'
    )

    t.ok(await hydrateCheckpointTree(module, checkpointRoot), 'same-module recovery scanned')
    t.alike(module.FS.bytes(modelPath), oldBytes, 'same-module old bytes restored')
    const restarted = { FS: memoryFs() }
    t.ok(await hydrateCheckpointTree(restarted, checkpointRoot), 'restart recovery scanned')
    t.alike(restarted.FS.bytes(modelPath), oldBytes, 'restart old bytes restored')

    module.FS.set(modelPath, newBytes)
    await persistCompletedTree(module, checkpoint)
    t.ok(directory.children.get(CHECKPOINT_COMPLETE_FILE), 'retry marked')
    t.absent(directory.children.get('.qvac-data-orphan'), 'orphan removed')
    t.absent(directory.children.get(prior), 'prior generation removed')
    const recovered = { FS: memoryFs() }
    await hydrateCheckpointTree(recovered, checkpointRoot)
    t.alike(recovered.FS.bytes(modelPath), newBytes, 'retry bytes')
  } finally {
    opfs.restore()
  }
})

test('browser checkpoint markers cannot survive incomplete commits', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  try {
    const checkpointRoot = '/marker-checkpoints'
    const checkpoint = `${checkpointRoot}/pause_checkpoint_step_1`
    const modelPath = `${checkpoint}/model.gguf`
    const module = { FS: memoryFs() }
    module.FS.set(modelPath, Uint8Array.of(7))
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
        `${failure} surfaced`
      )
      t.absent(directory.children.get(CHECKPOINT_COMPLETE_FILE), `${failure} marker removed`)
      const restarted = { FS: memoryFs() }
      await hydrateCheckpointTree(restarted, checkpointRoot)
      t.is(restarted.FS.exists(modelPath), false, `${failure} checkpoint refused`)
    }

    await persistCompletedTree(module, checkpoint)
    const marker = directory.children.get(CHECKPOINT_COMPLETE_FILE)
    t.ok(marker.bytes.byteLength > 5, 'valid marker committed')
    const recovered = { FS: memoryFs() }
    await hydrateCheckpointTree(recovered, checkpointRoot)
    t.alike(recovered.FS.bytes(modelPath), Uint8Array.of(7), 'checkpoint recovered')
  } finally {
    opfs.restore()
  }
})

test('browser checkpoint persistence is optional without OPFS', async (t) => {
  const environment = installNavigator(undefined)
  try {
    t.is(await persistCompletedTree({}, '/checkpoints'), false, 'no persistence')
  } finally {
    environment.restore()
  }
})

test('missing checkpoint trees never receive completion markers', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  try {
    const path = '/missing-checkpoints/checkpoint_step_1'
    const module = { FS: memoryFs() }
    module.FS.set(`${path}/sentinel.bin`, Uint8Array.of(1))
    const source = { FS: memoryFs() }
    t.is(await persistCompletedTree(source, path), false, 'missing')
    const directory = await opfsDirectory(root, '/missing-checkpoints', false).catch(() => null)
    t.is(directory, null, 'no marker directory')
    t.is(
      await hydrateCheckpointTree(module, '/missing-checkpoints'),
      false,
      'missing hydrate source'
    )
    t.ok(module.FS.exists(`${path}/sentinel.bin`), 'MEMFS preserved')
  } finally {
    opfs.restore()
  }
})

test('missing MEMFS checkpoint sources preserve existing durable checkpoints', async (t) => {
  const opfs = installOpfsRoot()
  const root = opfs.root
  try {
    const checkpointRoot = '/durable-checkpoints'
    const checkpoint = `${checkpointRoot}/pause_checkpoint_step_1`
    const modelPath = `${checkpoint}/model.gguf`
    const bytes = Uint8Array.of(8)
    const generation = await writeCommittedCheckpoint(root, checkpoint, { 'model.gguf': bytes })

    t.is(
      await persistCompletedTree({ FS: memoryFs() }, checkpoint),
      false,
      'missing source refused'
    )
    const directory = await opfsDirectory(root, checkpoint, false)
    t.alike(
      directory.children.get(CHECKPOINT_COMPLETE_FILE).bytes,
      checkpointMarkerBytes(generation),
      'marker preserved'
    )
    t.alike(
      [...directory.children.keys()].sort(),
      [CHECKPOINT_COMPLETE_FILE, generation],
      'generation preserved'
    )
    const restarted = { FS: memoryFs() }
    await hydrateCheckpointTree(restarted, checkpointRoot)
    t.alike(restarted.FS.bytes(modelPath), bytes, 'old checkpoint restored')
  } finally {
    opfs.restore()
  }
})

test('browser checkpoint helpers reject traversal before mutating MEMFS', async (t) => {
  const opfs = installOpfsRoot()
  try {
    const invalid = '/checkpoints/../cache'
    const checkpoint = `${invalid}/pause_checkpoint_step_1/state.bin`
    for (const [label, operation] of [
      ['hydrate', (module) => hydrateCheckpointTree(module, invalid)],
      ['remove', (module) => removeMatchingDirectories(module, invalid, 'pause_checkpoint_step_')]
    ]) {
      const module = { FS: memoryFs() }
      module.FS.set(checkpoint, Uint8Array.of(1))
      let failure = null
      try {
        await operation(module)
      } catch (error) {
        failure = error
      }
      t.ok(failure instanceof TypeError, `${label}: traversal rejected`)
      t.ok(module.FS.exists(checkpoint), `${label}: sentinel untouched`)
    }
  } finally {
    opfs.restore()
  }
})

test('a checkpoint around a snapshot folder leaves the snapshots out of OPFS', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(completedFinetuneEngine)
  try {
    const checkpoints = '/checkpoint-snapshots'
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
    module.FS.set(`${directory}/${snapshotStoreName(0)}/seq-0.bin`, Uint8Array.of(1))
    await binding.finetune(handle, {
      trainDatasetDir: '/checkpoint-snapshots-train.jsonl',
      outputParametersDir: '/checkpoint-snapshots-output',
      checkpointSaveDir: checkpoints
    })
    await eventually(() => binding.activeJobs(handle) === 0)
    const committed = await opfsDirectory(opfs.root, directory, false)
    t.ok(opfsHasName(committed, 'state.bin'), 'checkpoint committed')
    t.absent(opfsHasName(opfs.root, 'qvac_llamacpp_'), 'snapshot stays out')
    await binding.destroyInstance(handle)
  } finally {
    opfs.restore()
  }
})

test('a snapshot directory inside a pause checkpoint folder is refused at load', async (t) => {
  const opfs = installOpfsRoot()
  binding._setEngineFactoryForTest(completedFinetuneEngine)
  try {
    const checkpoints = '/pause-snapshots'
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
        directory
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
  } finally {
    opfs.restore()
  }
})
