import { after, before, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, readdir, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { FastifyInstance } from 'fastify'
import type {
  FinetuneHandle,
  FinetuneProgress,
  FinetuneResult,
  FinetuneRunParams,
  FinetuneStopParams
} from '@qvac/sdk'
import { buildServer } from '@/serve/index'
import { openaiState } from '@/serve/extensions/openai/state'
import {
  tearDownFineTuningJob,
  type FineTuningOperations
} from '@/serve/extensions/openai/fine-tuning-runtime'
import { createFineTuningJobsStore } from '@/serve/extensions/openai/fine-tuning-jobs-store'
import { checkTrainingFile } from '@/serve/extensions/openai/schemas/fine-tuning'

const EXAMPLE = JSON.stringify({
  messages: [
    { role: 'user', content: 'Capital of Japan?' },
    { role: 'assistant', content: 'Tokyo.' }
  ]
})
const DATASET = `${EXAMPLE}\n${EXAMPLE}\n`

interface FakeRun {
  params: FinetuneRunParams
  progress: (p: Partial<FinetuneProgress>) => void
  finish: (result: FinetuneResult['status']) => void
  fail: (err: Error) => void
}

function fakeOperations(): FineTuningOperations & {
  runs: FakeRun[]
  controls: FinetuneStopParams[]
  /** When set, `control` neither stops the run nor resolves until `releaseControls()`. */
  holdControls: boolean
  releaseControls: () => void
} {
  const runs: FakeRun[] = []
  const controls: FinetuneStopParams[] = []
  const held: Array<() => void> = []

  function run(params: FinetuneRunParams): FinetuneHandle {
    const queue: FinetuneProgress[] = []
    let done = false
    let wake: (() => void) | null = null
    let settle!: (r: FinetuneResult) => void
    let reject!: (e: Error) => void
    const result = new Promise<FinetuneResult>((res, rej) => {
      settle = res
      reject = rej
    })
    result.catch(() => {})
    function end(): void {
      done = true
      wake?.()
    }
    const progressStream = (async function* () {
      while (true) {
        if (queue.length > 0) yield queue.shift()!
        else if (done) return
        else await new Promise<void>((r) => (wake = r))
      }
    })()
    runs.push({
      params,
      progress(p) {
        const q = {
          isTrain: true,
          loss: 1.5,
          lossUncertainty: null,
          accuracy: 0.5,
          accuracyUncertainty: null,
          globalSteps: 1,
          currentEpoch: 0,
          currentBatch: 1,
          totalBatches: 4,
          elapsedMs: 10,
          etaMs: 1000,
          ...p
        }
        // The SDK still mirrors each field under its deprecated snake_case name.
        queue.push({
          ...q,
          is_train: q.isTrain,
          loss_uncertainty: q.lossUncertainty,
          accuracy_uncertainty: q.accuracyUncertainty,
          global_steps: q.globalSteps,
          current_epoch: q.currentEpoch,
          current_batch: q.currentBatch,
          total_batches: q.totalBatches,
          elapsed_ms: q.elapsedMs,
          eta_ms: q.etaMs
        })
        wake?.()
      },
      finish(status) {
        end()
        settle({ type: 'finetune', status })
      },
      fail(err) {
        end()
        reject(err)
      }
    })
    return { progressStream, result, requestId: `req-${runs.length}` }
  }

  async function control(params: FinetuneStopParams): Promise<FinetuneResult> {
    controls.push(params)
    const status = params.operation === 'pause' ? 'PAUSED' : 'CANCELLED'
    if (ops.holdControls) {
      await new Promise<void>((r) => held.push(r))
      return { type: 'finetune', status }
    }
    const current = runs.filter((r) => r.params.modelId === params.modelId).at(-1)
    current?.finish(status)
    return { type: 'finetune', status }
  }

  const ops = {
    run,
    control,
    runs,
    controls,
    holdControls: false,
    releaseControls(): void {
      for (const release of held.splice(0)) release()
    }
  }
  return ops
}

async function waitFor(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (check()) return
    await new Promise((r) => setTimeout(r, 5))
  }
  assert.fail(`timed out waiting for ${what}`)
}

const CHAT = { modelSrc: 'x', sdkType: 'llm', endpointCategory: 'chat', config: {} }
const EMBED = { modelSrc: 'y', sdkType: 'embeddings', endpointCategory: 'embedding', config: {} }

async function server(enableAdmin: boolean): Promise<FastifyInstance> {
  const app = await buildServer({
    projectRoot: tmpdir(),
    port: 0,
    host: '127.0.0.1',
    quiet: true,
    extensions: ['openai'],
    enableAdmin
  })
  await app.ready()
  const { registry } = app.qvac
  registry.register('chat-a', CHAT)
  registry.setReady('chat-a', 'sdk-chat-a')
  registry.register('chat-b', CHAT)
  registry.setReady('chat-b', 'sdk-chat-b')
  registry.register('embed', EMBED)
  registry.setReady('embed', 'sdk-embed')
  return app
}

function upload(app: FastifyInstance, text: string, purpose = 'fine-tune'): string {
  return app.qvac.files.put({ data: Buffer.from(text), fileName: 'train.jsonl', purpose })
}

function code(res: { json: () => unknown }): string {
  return (res.json() as { error: { code: string } }).error.code
}

interface Job {
  id: string
  status: string
  model: string
  seed: number
  error: { code: string; message: string } | null
  hyperparameters: Record<string, unknown>
  finished_at: number | null
  result_files: string[]
}

describe('fine-tuning without --enable-admin', () => {
  let app: FastifyInstance
  before(async () => {
    app = await server(false)
  })
  after(async () => {
    await app.close()
  })

  for (const [method, url] of [
    ['POST', '/v1/fine_tuning/jobs'],
    ['GET', '/v1/fine_tuning/jobs'],
    ['GET', '/v1/fine_tuning/jobs/ftjob-x'],
    ['GET', '/v1/fine_tuning/jobs/ftjob-x/events']
  ] as const) {
    it(`refuses ${method} ${url} with 403 admin_disabled`, async () => {
      const res = await app.inject(
        method === 'POST' ? { method, url, payload: {} } : { method, url }
      )
      assert.equal(res.statusCode, 403)
      assert.equal(code(res), 'admin_disabled')
    })
  }
})

describe('fine-tuning jobs', () => {
  let app: FastifyInstance
  let ops: ReturnType<typeof fakeOperations>
  before(async () => {
    app = await server(true)
  })
  after(async () => {
    await app.close()
  })
  beforeEach(async () => {
    // Cancel through the previous fake so its runs settle and the models free up.
    for (const job of openaiState(app.qvac).fineTuningJobs.all()) {
      if (['queued', 'running', 'paused'].includes(job.status)) {
        await app.inject({ method: 'POST', url: `/v1/fine_tuning/jobs/${job.id}/cancel` })
      }
    }
    ops = fakeOperations()
    openaiState(app.qvac).fineTuningOverride = ops
  })

  function create(payload: Record<string, unknown>) {
    return app.inject({ method: 'POST', url: '/v1/fine_tuning/jobs', payload })
  }

  async function createJob(extra: Record<string, unknown> = {}): Promise<Job> {
    const res = await create({ model: 'chat-a', training_file: upload(app, DATASET), ...extra })
    assert.equal(res.statusCode, 200, res.payload)
    return res.json() as Job
  }

  async function get(id: string): Promise<Job> {
    return (await app.inject({ method: 'GET', url: `/v1/fine_tuning/jobs/${id}` })).json() as Job
  }

  function stored(id: string) {
    return openaiState(app.qvac).fineTuningJobs.get(id)!
  }

  async function pauseRunning(job: Job, run = 0): Promise<void> {
    ops.runs[run]!.progress({})
    await waitFor(() => stored(job.id).status === 'running', 'running')
    const res = await app.inject({ method: 'POST', url: `/v1/fine_tuning/jobs/${job.id}/pause` })
    assert.equal((res.json() as Job).status, 'paused', res.payload)
  }

  describe('validation', () => {
    const cases: Array<[string, () => Record<string, unknown>, number, string]> = [
      ['a missing training_file', () => ({ model: 'chat-a' }), 400, 'missing_training_file'],
      ['a missing model', () => ({ training_file: upload(app, DATASET) }), 400, 'missing_model'],
      [
        'an unknown model',
        () => ({ model: 'nope', training_file: upload(app, DATASET) }),
        404,
        'model_not_found'
      ],
      [
        'a non-chat model',
        () => ({ model: 'embed', training_file: upload(app, DATASET) }),
        400,
        'invalid_model_type'
      ],
      [
        'an unknown file',
        () => ({ model: 'chat-a', training_file: 'file-missing' }),
        404,
        'file_not_found'
      ],
      [
        'a file uploaded for another purpose',
        () => ({ model: 'chat-a', training_file: upload(app, DATASET, 'assistants') }),
        400,
        'invalid_file_purpose'
      ],
      [
        'a malformed training line',
        () => ({ model: 'chat-a', training_file: upload(app, `${EXAMPLE}\n{oops\n`) }),
        400,
        'invalid_training_file'
      ],
      [
        'a malformed validation file',
        () => ({
          model: 'chat-a',
          training_file: upload(app, DATASET),
          validation_file: upload(app, '{"messages":[]}')
        }),
        400,
        'invalid_validation_file'
      ],
      [
        'a dpo method',
        () => ({ model: 'chat-a', training_file: upload(app, DATASET), method: { type: 'dpo' } }),
        400,
        'unsupported_method'
      ],
      [
        'a numeric learning_rate_multiplier',
        () => ({
          model: 'chat-a',
          training_file: upload(app, DATASET),
          hyperparameters: { learning_rate_multiplier: 2 }
        }),
        400,
        'unsupported_parameter'
      ],
      [
        'a numeric batch_size',
        () => ({
          model: 'chat-a',
          training_file: upload(app, DATASET),
          method: { type: 'supervised', supervised: { hyperparameters: { batch_size: 4 } } }
        }),
        400,
        'unsupported_parameter'
      ],
      [
        'the old nested qvac options',
        () => ({
          model: 'chat-a',
          training_file: upload(app, DATASET),
          qvac: { learning_rate: 0.0001 }
        }),
        400,
        'invalid_request'
      ],
      [
        'integrations',
        () => ({
          model: 'chat-a',
          training_file: upload(app, DATASET),
          integrations: [{ type: 'wandb' }]
        }),
        400,
        'unsupported_parameter'
      ]
    ]

    for (const [name, payload, status, expected] of cases) {
      it(`answers ${status} ${expected} for ${name}`, async () => {
        const res = await create(payload())
        assert.equal(res.statusCode, status, res.payload)
        assert.equal(code(res), expected)
        assert.equal(ops.runs.length, 0)
      })
    }

    it('names the failing line', async () => {
      const res = await create({
        model: 'chat-a',
        training_file: upload(app, `${EXAMPLE}\n{oops\n`)
      })
      assert.match((res.json() as { error: { message: string } }).error.message, /line 2/)
    })

    it('points a numeric learning_rate_multiplier at learning_rate', async () => {
      const res = await create({
        model: 'chat-a',
        training_file: upload(app, DATASET),
        hyperparameters: { learning_rate_multiplier: 2 }
      })
      const { message } = (res.json() as { error: { message: string } }).error
      assert.match(message, /Set an absolute rate in learning_rate\./)
    })

    it('rejects seed 0, which the addon treats as unseeded', async () => {
      const res = await create({ model: 'chat-a', training_file: upload(app, DATASET), seed: 0 })
      assert.equal(res.statusCode, 400)
    })

    it('rejects unknown body fields', async () => {
      const res = await create({ model: 'chat-a', training_file: upload(app, DATASET), x: 1 })
      assert.equal(res.statusCode, 400)
    })
  })

  it('maps the request onto SDK options and copies the datasets', async () => {
    const job = await createJob({
      validation_file: upload(app, DATASET),
      method: { type: 'supervised', supervised: { hyperparameters: { n_epochs: 2 } } },
      hyperparameters: { n_epochs: 9, batch_size: 4 },
      seed: 7,
      learning_rate: 0.0001,
      lora_rank: 8,
      lora_modules: 'attn_q,attn_v'
    })
    assert.equal(job.status, 'queued')
    assert.equal(job.seed, 7)
    assert.deepEqual(job.hyperparameters, {
      n_epochs: 2,
      batch_size: 'auto',
      learning_rate_multiplier: 'auto'
    })
    await waitFor(() => ops.runs.length === 1, 'the SDK run')
    const { params } = ops.runs[0]!
    assert.equal(params.modelId, 'sdk-chat-a')
    assert.equal(params.operation, 'start')
    const o = params.options
    assert.equal(o.numberOfEpochs, 2)
    assert.equal(o.batchSize, undefined)
    assert.equal(o.loraSeed, 7)
    assert.equal(o.learningRate, 0.0001)
    assert.equal(o.loraRank, 8)
    assert.equal(o.loraModules, 'attn_q,attn_v')
    assert.equal(o.assistantLossOnly, true)
    assert.equal(o.lrMin, undefined)
    assert.ok(existsSync(o.trainDatasetDir), 'training copy on disk')
    assert.equal(o.validation.type, 'dataset')
    ops.runs[0]!.finish('CANCELLED')
  })

  async function succeed(): Promise<{ job: Job; adapter: string }> {
    const job = await createJob()
    await waitFor(() => ops.runs.length === 1, 'the SDK run')
    const run = ops.runs[0]!
    const out = run.params.options.outputParametersDir
    await mkdir(out, { recursive: true })
    const adapter = join(out, 'trained-lora-adapter.gguf')
    await writeFile(adapter, 'GGUF-bytes')
    run.finish('COMPLETED')
    await waitFor(
      () => openaiState(app.qvac).fineTuningJobs.get(job.id)!.status === 'succeeded',
      'success'
    )
    return { job: await get(job.id), adapter }
  }

  it('runs a job to success and lists the adapter in result_files', async () => {
    const job = await createJob()
    await waitFor(() => ops.runs.length === 1, 'the SDK run')
    const run = ops.runs[0]!

    run.progress({ globalSteps: 1, loss: 2 })
    await waitFor(
      () => openaiState(app.qvac).fineTuningJobs.get(job.id)!.status === 'running',
      'running'
    )

    const busy = await create({ model: 'chat-a', training_file: upload(app, DATASET) })
    assert.equal(busy.statusCode, 409)
    assert.equal(code(busy), 'model_busy')

    assert.deepEqual((await get(job.id)).result_files, [])

    const out = run.params.options.outputParametersDir
    await mkdir(out, { recursive: true })
    await writeFile(join(out, 'trained-lora-adapter.gguf'), 'GGUF-bytes')
    run.finish('COMPLETED')
    await waitFor(
      () => openaiState(app.qvac).fineTuningJobs.get(job.id)!.status === 'succeeded',
      'success'
    )

    const done = await get(job.id)
    assert.ok(done.finished_at !== null)
    assert.equal(done.result_files.length, 1)
    const fileId = done.result_files[0]!

    const meta = await app.inject({ method: 'GET', url: `/v1/files/${fileId}` })
    assert.equal(meta.statusCode, 200, meta.payload)
    assert.deepEqual(
      (({ purpose, bytes, filename }) => ({ purpose, bytes, filename }))(
        meta.json() as { purpose: string; bytes: number; filename: string }
      ),
      { purpose: 'fine-tune-results', bytes: 10, filename: `${job.id}.gguf` }
    )

    const content = await app.inject({ method: 'GET', url: `/v1/files/${fileId}/content` })
    assert.equal(content.statusCode, 200)
    assert.equal(content.payload, 'GGUF-bytes')
    assert.equal(content.headers['content-type'], 'application/octet-stream')

    const files = await app.inject({ method: 'GET', url: '/v1/files' })
    const ids = (files.json() as { data: Array<{ id: string }> }).data.map((f) => f.id)
    assert.ok(ids.includes(fileId))

    const events = await app.inject({ method: 'GET', url: `/v1/fine_tuning/jobs/${job.id}/events` })
    const list = events.json() as {
      data: Array<{ type: string; message: string; data?: Record<string, number> }>
    }
    assert.equal(list.data[0]!.message, 'The job has successfully completed')
    const metrics = list.data.find((e) => e.type === 'metrics')
    assert.deepEqual(metrics?.data, {
      step: 1,
      epoch: 0,
      train_loss: 2,
      train_mean_token_accuracy: 0.5
    })

    const cancel = await app.inject({
      method: 'POST',
      url: `/v1/fine_tuning/jobs/${job.id}/cancel`
    })
    assert.equal(cancel.statusCode, 409)
    assert.equal(code(cancel), 'job_not_cancellable')

    const listed = await app.inject({ method: 'GET', url: '/v1/fine_tuning/jobs?limit=1' })
    assert.equal((listed.json() as { data: Job[] }).data[0]!.id, job.id)
  })

  it('deletes the adapter with its file', async () => {
    const { job, adapter } = await succeed()
    const fileId = job.result_files[0]!
    const del = await app.inject({ method: 'DELETE', url: `/v1/files/${fileId}` })
    assert.equal(del.statusCode, 200, del.payload)
    assert.deepEqual(del.json(), { id: fileId, object: 'file', deleted: true })
    await waitFor(() => !existsSync(adapter), 'the adapter to be deleted')
    const gone = await app.inject({ method: 'GET', url: `/v1/files/${fileId}/content` })
    assert.equal(gone.statusCode, 404)
    assert.equal(code(gone), 'file_not_found')
    const again = await app.inject({ method: 'DELETE', url: `/v1/files/${fileId}` })
    assert.equal(again.statusCode, 404)
  })

  it('drops the result file when the job is torn down', async () => {
    const { job, adapter } = await succeed()
    const fileId = job.result_files[0]!
    await tearDownFineTuningJob(app.qvac, openaiState(app.qvac).fineTuningJobs.get(job.id)!, 0)
    assert.equal(app.qvac.files.entry(fileId), null)
    assert.equal(existsSync(adapter), false)
  })

  it('reports a failed run with its error', async () => {
    const job = await createJob()
    await waitFor(() => ops.runs.length === 1, 'the SDK run')
    ops.runs[0]!.fail(new Error('out of memory'))
    await waitFor(
      () => openaiState(app.qvac).fineTuningJobs.get(job.id)!.status === 'failed',
      'failure'
    )
    const failed = await get(job.id)
    assert.equal(failed.error?.code, 'fine_tuning_failed')
    assert.match(failed.error!.message, /out of memory/)
    // The run removes the job's files after it reports the failure.
    const { trainDatasetDir } = ops.runs[0]!.params.options
    await waitFor(() => !existsSync(trainDatasetDir), 'the dataset removal')
  })

  it('pauses and resumes from the same options', async () => {
    const job = await createJob()
    await waitFor(() => ops.runs.length === 1, 'the SDK run')

    const notRunning = await app.inject({
      method: 'POST',
      url: `/v1/fine_tuning/jobs/${job.id}/pause`
    })
    assert.equal(code(notRunning), 'job_not_pausable')

    ops.runs[0]!.progress({})
    await waitFor(
      () => openaiState(app.qvac).fineTuningJobs.get(job.id)!.status === 'running',
      'running'
    )

    const paused = await app.inject({ method: 'POST', url: `/v1/fine_tuning/jobs/${job.id}/pause` })
    assert.equal(paused.statusCode, 200, paused.payload)
    assert.equal((paused.json() as Job).status, 'paused')
    assert.deepEqual(ops.controls, [{ modelId: 'sdk-chat-a', operation: 'pause' }])

    const busy = await create({ model: 'chat-a', training_file: upload(app, DATASET) })
    assert.equal(code(busy), 'model_busy')

    const resumed = await app.inject({
      method: 'POST',
      url: `/v1/fine_tuning/jobs/${job.id}/resume`
    })
    assert.equal(resumed.statusCode, 200, resumed.payload)
    assert.equal((resumed.json() as Job).status, 'queued')
    await waitFor(() => ops.runs.length === 2, 'the resumed run')
    assert.equal(ops.runs[1]!.params.operation, 'resume')
    assert.deepEqual(ops.runs[1]!.params.options, ops.runs[0]!.params.options)

    const again = await app.inject({ method: 'POST', url: `/v1/fine_tuning/jobs/${job.id}/resume` })
    assert.equal(code(again), 'job_not_resumable')
  })

  describe('resume while the model loads', () => {
    async function pausedWithUnloadedModel(): Promise<{
      job: Job
      loaded: () => void
      loadCalls: () => number
      restore: () => void
    }> {
      const job = await createJob()
      await waitFor(() => ops.runs.length === 1, 'the SDK run')
      await pauseRunning(job)
      const { loadManager, registry } = app.qvac
      const original = loadManager.load
      let calls = 0
      let release!: () => void
      const pending = new Promise<void>((r) => (release = r))
      loadManager.load = async () => {
        calls++
        await pending
        registry.setReady('chat-a', 'sdk-chat-a')
      }
      registry.markUnloaded('chat-a')
      return {
        job,
        loaded: release,
        loadCalls: () => calls,
        restore: () => {
          loadManager.load = original
          registry.setReady('chat-a', 'sdk-chat-a')
        }
      }
    }

    function resume(id: string) {
      return app.inject({ method: 'POST', url: `/v1/fine_tuning/jobs/${id}/resume` })
    }

    it('keeps a cancel that lands during the load', async () => {
      const { job, loaded, loadCalls, restore } = await pausedWithUnloadedModel()
      try {
        const resuming = resume(job.id)
        await waitFor(() => loadCalls() === 1, 'the model load')
        const cancel = await app.inject({
          method: 'POST',
          url: `/v1/fine_tuning/jobs/${job.id}/cancel`
        })
        assert.equal((cancel.json() as Job).status, 'cancelled')
        loaded()
        const res = await resuming
        assert.equal(res.statusCode, 409, res.payload)
        assert.equal(code(res), 'job_not_resumable')
        assert.equal((await get(job.id)).status, 'cancelled')
        assert.equal(ops.runs.length, 1)
      } finally {
        restore()
      }
    })

    it('starts one run for two concurrent resumes', async () => {
      const { job, loaded, loadCalls, restore } = await pausedWithUnloadedModel()
      try {
        const both = Promise.all([resume(job.id), resume(job.id)])
        await waitFor(() => loadCalls() >= 1, 'the model load')
        loaded()
        const [a, b] = await both
        assert.deepEqual([a.statusCode, b.statusCode].sort(), [200, 409])
        await waitFor(() => ops.runs.length === 2, 'the resumed run')
        await new Promise((r) => setTimeout(r, 20))
        assert.equal(ops.runs.length, 2)
      } finally {
        restore()
      }
    })
  })

  it('keeps datasets in an owner-only directory', async () => {
    const job = await createJob()
    await waitFor(() => ops.runs.length === 1, 'the SDK run')
    const train = ops.runs[0]!.params.options.trainDatasetDir
    assert.equal((await stat(dirname(train))).mode & 0o777, 0o700)
    assert.equal((await stat(dirname(dirname(train)))).mode & 0o777, 0o700)
    assert.equal((await stat(train)).mode & 0o777, 0o600)
    await app.inject({ method: 'POST', url: `/v1/fine_tuning/jobs/${job.id}/cancel` })
  })

  it('cancels a running job and drops its files', async () => {
    const job = await createJob()
    await waitFor(() => ops.runs.length === 1, 'the SDK run')
    const res = await app.inject({ method: 'POST', url: `/v1/fine_tuning/jobs/${job.id}/cancel` })
    assert.equal(res.statusCode, 200)
    assert.equal((res.json() as Job).status, 'cancelled')
    assert.deepEqual(ops.controls, [{ modelId: 'sdk-chat-a', operation: 'cancel' }])
    assert.equal(existsSync(ops.runs[0]!.params.options.trainDatasetDir), false)
  })

  it('keeps the model busy until a cancelled run has stopped', async () => {
    const job = await createJob()
    await waitFor(() => ops.runs.length === 1, 'the SDK run')
    ops.holdControls = true
    const cancelling = app.inject({
      method: 'POST',
      url: `/v1/fine_tuning/jobs/${job.id}/cancel`
    })
    await waitFor(() => ops.controls.length === 1, 'the cancel call')
    assert.equal((await get(job.id)).status, 'cancelled')

    const busy = await create({ model: 'chat-a', training_file: upload(app, DATASET) })
    assert.equal(busy.statusCode, 409, busy.payload)
    assert.equal(code(busy), 'model_busy')
    assert.equal(ops.runs.length, 1)

    ops.holdControls = false
    ops.runs[0]!.finish('CANCELLED')
    ops.releaseControls()
    assert.equal((await cancelling).statusCode, 200)
    await createJob()
  })

  it('answers a slow pause by its deadline and records the pause later', async () => {
    const state = openaiState(app.qvac)
    state.fineTuningPauseMsOverride = 50
    try {
      const job = await createJob()
      await waitFor(() => ops.runs.length === 1, 'the SDK run')
      ops.runs[0]!.progress({})
      await waitFor(() => state.fineTuningJobs.get(job.id)!.status === 'running', 'running')
      ops.holdControls = true

      const started = Date.now()
      const res = await app.inject({ method: 'POST', url: `/v1/fine_tuning/jobs/${job.id}/pause` })
      assert.ok(Date.now() - started < 1000, 'pause answered by its deadline')
      assert.equal(res.statusCode, 200, res.payload)
      assert.equal((res.json() as Job).status, 'running')

      ops.holdControls = false
      ops.runs[0]!.finish('PAUSED')
      ops.releaseControls()
      await waitFor(() => state.fineTuningJobs.get(job.id)!.status === 'paused', 'paused')
      assert.equal(state.fineTuningJobs.get(job.id)!.run, null)
    } finally {
      delete state.fineTuningPauseMsOverride
    }
  })

  it('refuses to resume until a slow pause call settles, keeping the checkpoint', async () => {
    const state = openaiState(app.qvac)
    state.fineTuningPauseMsOverride = 50
    try {
      const job = await createJob()
      await waitFor(() => ops.runs.length === 1, 'the SDK run')
      ops.runs[0]!.progress({})
      await waitFor(() => stored(job.id).status === 'running', 'running')
      ops.holdControls = true

      const res = await app.inject({ method: 'POST', url: `/v1/fine_tuning/jobs/${job.id}/pause` })
      assert.equal((res.json() as Job).status, 'running', res.payload)

      // The trainer stops before the SDK answers the pause call.
      ops.runs[0]!.finish('PAUSED')
      await waitFor(() => stored(job.id).status === 'paused', 'paused')
      const resumeUrl = `/v1/fine_tuning/jobs/${job.id}/resume`
      const early = await app.inject({ method: 'POST', url: resumeUrl })
      assert.equal(early.statusCode, 409, early.payload)
      assert.equal(code(early), 'job_pausing')
      assert.equal(ops.runs.length, 1)
      assert.equal(stored(job.id).status, 'paused')
      assert.equal(existsSync(stored(job.id).dir), true)

      ops.holdControls = false
      ops.releaseControls()
      await waitFor(() => stored(job.id).pausing === null, 'the pause call to settle')
      const resumed = await app.inject({ method: 'POST', url: resumeUrl })
      assert.equal(resumed.statusCode, 200, resumed.payload)
      await waitFor(() => ops.runs.length === 2, 'the resumed run')
      assert.equal(ops.runs[1]!.params.operation, 'resume')
    } finally {
      delete state.fineTuningPauseMsOverride
    }
  })

  it('keeps the model busy after cancelling a job whose slow pause has not settled', async () => {
    const state = openaiState(app.qvac)
    state.fineTuningPauseMsOverride = 50
    try {
      const job = await createJob()
      await waitFor(() => ops.runs.length === 1, 'the SDK run')
      ops.runs[0]!.progress({})
      await waitFor(() => stored(job.id).status === 'running', 'running')
      ops.holdControls = true

      await app.inject({ method: 'POST', url: `/v1/fine_tuning/jobs/${job.id}/pause` })
      ops.runs[0]!.finish('PAUSED')
      await waitFor(() => stored(job.id).status === 'paused', 'paused')
      const cancel = await app.inject({
        method: 'POST',
        url: `/v1/fine_tuning/jobs/${job.id}/cancel`
      })
      assert.equal((cancel.json() as Job).status, 'cancelled', cancel.payload)
      assert.notEqual(stored(job.id).pausing, null)

      const busy = await create({ model: 'chat-a', training_file: upload(app, DATASET) })
      assert.equal(busy.statusCode, 409, busy.payload)
      assert.equal(code(busy), 'model_busy')
      const unload = await app.inject({ method: 'DELETE', url: '/v1/models/chat-a' })
      assert.equal(code(unload), 'model_busy')
      assert.equal(ops.runs.length, 1)

      ops.holdControls = false
      ops.releaseControls()
      await waitFor(() => stored(job.id).pausing === null, 'the pause call to settle')
      await createJob()
      await waitFor(() => ops.runs.length === 2, 'the new run')
    } finally {
      delete state.fineTuningPauseMsOverride
    }
  })

  it('cancels a paused job without calling the SDK', async () => {
    const job = await createJob()
    await waitFor(() => ops.runs.length === 1, 'the SDK run')
    await pauseRunning(job)
    const res = await app.inject({ method: 'POST', url: `/v1/fine_tuning/jobs/${job.id}/cancel` })
    assert.equal((res.json() as Job).status, 'cancelled')
    assert.deepEqual(ops.controls, [{ modelId: 'sdk-chat-a', operation: 'pause' }])
  })

  it('fails a run that stops without a pause request', async () => {
    const job = await createJob({ validation_file: upload(app, DATASET) })
    await waitFor(() => ops.runs.length === 1, 'the SDK run')
    const { options } = ops.runs[0]!.params
    ops.runs[0]!.finish('PAUSED')
    await waitFor(() => stored(job.id).status === 'failed', 'failure')
    const failed = await get(job.id)
    assert.equal(failed.error?.code, 'model_unloaded')
    await waitFor(() => !existsSync(options.trainDatasetDir), 'the dataset removal')
    const resume = await app.inject({
      method: 'POST',
      url: `/v1/fine_tuning/jobs/${job.id}/resume`
    })
    assert.equal(code(resume), 'job_not_resumable')
  })

  it('refuses to unload a model while a job trains on it', async () => {
    const job = await createJob()
    await waitFor(() => ops.runs.length === 1, 'the SDK run')
    const res = await app.inject({ method: 'DELETE', url: '/v1/models/chat-a' })
    assert.equal(res.statusCode, 409, res.payload)
    assert.equal(code(res), 'model_busy')
    assert.match((res.json() as { error: { message: string } }).error.message, new RegExp(job.id))
    assert.equal(app.qvac.registry.getEntry('chat-a')?.sdkModelId, 'sdk-chat-a')
  })

  it('refuses to unload another alias of the model a job trains on', async () => {
    app.qvac.registry.register('chat-a-alias', CHAT)
    app.qvac.registry.setReady('chat-a-alias', 'sdk-chat-a')
    const job = await createJob()
    await waitFor(() => ops.runs.length === 1, 'the SDK run')
    const busy = await create({ model: 'chat-a-alias', training_file: upload(app, DATASET) })
    assert.equal(code(busy), 'model_busy')
    const res = await app.inject({ method: 'DELETE', url: '/v1/models/chat-a-alias' })
    assert.equal(res.statusCode, 409, res.payload)
    assert.equal(code(res), 'model_busy')
    assert.match((res.json() as { error: { message: string } }).error.message, new RegExp(job.id))
    assert.equal(app.qvac.registry.getEntry('chat-a-alias')?.sdkModelId, 'sdk-chat-a')
  })

  it('records the full validation pass once, from its last batch', async () => {
    const job = await createJob({ validation_file: upload(app, DATASET) })
    await waitFor(() => ops.runs.length === 1, 'the SDK run')
    const run = ops.runs[0]!
    run.progress({ globalSteps: 2, loss: 2 })
    for (const [batch, loss] of [
      [1, 0.9],
      [2, 0.8],
      [3, 0.7]
    ] as const) {
      run.progress({
        isTrain: false,
        globalSteps: 2,
        currentBatch: batch,
        totalBatches: 3,
        loss,
        accuracy: 0.6
      })
    }
    await waitFor(
      () => stored(job.id).events.filter((e) => e.type === 'metrics').length === 2,
      'metrics'
    )
    await new Promise((r) => setTimeout(r, 20))
    const metrics = stored(job.id).events.filter((e) => e.type === 'metrics')
    assert.deepEqual(
      metrics.map((e) => e.data),
      [
        { step: 2, epoch: 0, train_loss: 2, train_mean_token_accuracy: 0.5 },
        { step: 2, epoch: 0, full_valid_loss: 0.7, full_valid_mean_token_accuracy: 0.6 }
      ]
    )
  })

  describe('estimated_finish', () => {
    function secondsLeft(id: string): number | null {
      const finish = stored(id).estimated_finish
      return finish === null ? null : finish - Date.now() / 1000
    }

    it('counts the epochs still to run', async () => {
      const job = await createJob({ hyperparameters: { n_epochs: 2 } })
      await waitFor(() => ops.runs.length === 1, 'the SDK run')
      ops.runs[0]!.progress({
        currentBatch: 1,
        totalBatches: 4,
        elapsedMs: 100_000,
        etaMs: 300_000
      })
      await waitFor(() => stored(job.id).estimated_finish !== null, 'an estimate')
      const left = secondsLeft(job.id)!
      // 300 s left in this pass plus one more 400 s pass.
      assert.ok(left > 698 && left <= 700, `left=${left}`)
    })

    it('waits for a validation pass and ignores its batches', async () => {
      const job = await createJob({ validation_file: upload(app, DATASET) })
      await waitFor(() => ops.runs.length === 1, 'the SDK run')
      const run = ops.runs[0]!
      run.progress({
        globalSteps: 1,
        currentBatch: 1,
        totalBatches: 4,
        elapsedMs: 100_000,
        etaMs: 300_000
      })
      run.progress({
        isTrain: false,
        globalSteps: 1,
        currentBatch: 1,
        totalBatches: 2,
        elapsedMs: 10_000,
        etaMs: 10_000
      })
      await waitFor(() => stored(job.id).status === 'running', 'running')
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(stored(job.id).estimated_finish, null)

      run.progress({
        isTrain: false,
        globalSteps: 1,
        currentBatch: 2,
        totalBatches: 2,
        elapsedMs: 20_000,
        etaMs: 0
      })
      run.progress({
        globalSteps: 2,
        currentBatch: 2,
        totalBatches: 4,
        elapsedMs: 200_000,
        etaMs: 200_000
      })
      await waitFor(() => stored(job.id).estimated_finish !== null, 'an estimate')
      const left = secondsLeft(job.id)!
      // 200 s of training plus the 20 s validation pass.
      assert.ok(left > 218 && left <= 220, `left=${left}`)
    })
  })

  it('drops the dataset copies once the job succeeds', async () => {
    const { adapter } = await succeed()
    const { options } = ops.runs[0]!.params
    await waitFor(() => !existsSync(options.trainDatasetDir), 'the training copy to go')
    assert.ok(existsSync(adapter), 'adapter kept')
  })

  it('removes the job directory when a dataset write fails', async () => {
    const probe = await createJob()
    await waitFor(() => ops.runs.length === 1, 'the SDK run')
    const root = dirname(dirname(ops.runs[0]!.params.options.trainDatasetDir))
    await app.inject({ method: 'POST', url: `/v1/fine_tuning/jobs/${probe.id}/cancel` })
    const before = new Set(await readdir(root))

    const { files } = app.qvac
    const validationId = upload(app, DATASET)
    const realGet = files.get
    // Passes validation but is not writable data, so the second write rejects.
    const unwritable = { toString: () => DATASET } as unknown as Buffer
    files.get = (id) => {
      const rec = realGet(id)
      return id === validationId && rec ? { ...rec, data: unwritable } : rec
    }
    try {
      const res = await create({
        model: 'chat-a',
        training_file: upload(app, DATASET),
        validation_file: validationId
      })
      assert.equal(res.statusCode, 500, res.payload)
    } finally {
      files.get = realGet
    }
    const leaked = (await readdir(root)).filter((name) => !before.has(name))
    assert.deepEqual(leaked, [])
    assert.equal(ops.runs.length, 1)
  })

  it('admits one of two concurrent jobs on the same model', async () => {
    const [a, b] = await Promise.all([
      create({ model: 'chat-a', training_file: upload(app, DATASET) }),
      create({ model: 'chat-a', training_file: upload(app, DATASET) })
    ])
    assert.deepEqual([a.statusCode, b.statusCode].sort(), [200, 409])
  })

  it('runs jobs on different models side by side', async () => {
    await createJob()
    const other = await create({ model: 'chat-b', training_file: upload(app, DATASET) })
    assert.equal(other.statusCode, 200, other.payload)
  })

  for (const suffix of ['', '/events', '/cancel', '/pause', '/resume']) {
    it(`answers 404 job_not_found on ${suffix || 'retrieve'}`, async () => {
      const method = ['/cancel', '/pause', '/resume'].includes(suffix) ? 'POST' : 'GET'
      const res = await app.inject({ method, url: `/v1/fine_tuning/jobs/ftjob-none${suffix}` })
      assert.equal(res.statusCode, 404)
      assert.equal(code(res), 'job_not_found')
    })
  }

  it('lists its error codes in the OpenAPI document', async () => {
    const res = await app.inject({ method: 'GET', url: '/openapi.json' })
    const doc = res.json() as {
      paths: Record<string, Record<string, { responses: Record<string, { description: string }> }>>
    }
    const createOp = doc.paths['/v1/fine_tuning/jobs']!['post']!
    assert.match(createOp.responses['409']!.description, /model_busy/)
    assert.match(createOp.responses['429']!.description, /too_many_jobs/)
    assert.match(createOp.responses['403']!.description, /admin_disabled/)
    assert.match(createOp.responses['503']!.description, /model_not_ready/)
    const resumeOp = doc.paths['/v1/fine_tuning/jobs/{id}/resume']!['post']!
    assert.match(resumeOp.responses['503']!.description, /model_load_timeout/)
    assert.match(resumeOp.responses['503']!.description, /model_not_ready/)
    assert.equal(doc.paths['/v1/fine_tuning/jobs/{id}/content'], undefined)
    assert.ok(doc.paths['/v1/files/{id}']!['delete'])
  })
})

describe('checkTrainingFile', () => {
  it('accepts chat examples and blank lines', () => {
    assert.equal(checkTrainingFile(`${EXAMPLE}\n\n${EXAMPLE}`), null)
  })
  it('rejects an empty file', () => {
    assert.equal(checkTrainingFile('\n'), 'the file has no examples')
  })
  it('rejects an example without an assistant turn', () => {
    const line = JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] })
    assert.match(checkTrainingFile(line)!, /line 1: no assistant message/)
  })
  it('rejects an unknown role', () => {
    const line = JSON.stringify({ messages: [{ role: 'bot', content: 'hi' }] })
    assert.match(checkTrainingFile(line)!, /messages\[0\]\.role/)
  })
})

function storeInput(sdkModelId = 's') {
  return {
    model: 'm',
    sdkModelId,
    dir: '/tmp/x',
    training_file: 'file-1',
    validation_file: null,
    hyperparameters: {
      n_epochs: 'auto',
      batch_size: 'auto',
      learning_rate_multiplier: 'auto'
    } as const,
    seed: 1,
    suffix: null,
    metadata: null,
    sdkOptions: {
      trainDatasetDir: 'a',
      validation: { type: 'none' } as const,
      outputParametersDir: 'b'
    }
  }
}

describe('fine-tuning job eviction', () => {
  it('evicts the oldest finished job, never one that holds a model', () => {
    const evicted: string[] = []
    const store = createFineTuningJobsStore({
      maxEntries: 3,
      onEvict: (job) => evicted.push(job.id)
    })
    const running = store.create(storeInput('a'))
    store.setStatus(running, 'running')
    const stopping = store.create(storeInput('b'))
    store.setStatus(stopping, 'cancelled')
    stopping.run = new Promise(() => {})
    const done = store.create(storeInput('c'))
    store.setStatus(done, 'succeeded')

    assert.equal(store.hasRoom(), true)
    store.create(storeInput('d'))
    assert.deepEqual(evicted, [done.id])
    assert.equal(store.activeFor('a'), running)
    assert.equal(store.activeFor('b'), stopping)
  })

  it('keeps a cancelled job whose pause call is pending', () => {
    const evicted: string[] = []
    const store = createFineTuningJobsStore({
      maxEntries: 1,
      onEvict: (job) => evicted.push(job.id)
    })
    const pausing = store.create(storeInput('a'))
    store.setStatus(pausing, 'cancelled')
    pausing.pausing = new Promise(() => {})
    assert.equal(store.activeFor('a'), pausing)
    assert.equal(store.hasRoom(), false)
    pausing.pausing = null
    assert.equal(store.activeFor('a'), undefined)
    assert.equal(store.hasRoom(), true)
    store.create(storeInput('b'))
    assert.deepEqual(evicted, [pausing.id])
  })

  it('has no room when every job still holds a model', () => {
    const store = createFineTuningJobsStore({ maxEntries: 2 })
    store.setStatus(store.create(storeInput('a')), 'running')
    store.setStatus(store.create(storeInput('b')), 'paused')
    assert.equal(store.hasRoom(), false)
  })
})

describe('fine-tuning job events', () => {
  it('pages newest first with an after cursor', () => {
    const store = createFineTuningJobsStore()
    const job = store.create(storeInput())
    for (let i = 0; i < 5; i++) {
      store.addEvent(job, { level: 'info', type: 'message', message: `m${i}` })
    }
    const first = store.events(job, { limit: 2 })
    assert.deepEqual(
      first.data.map((e) => e.message),
      ['m4', 'm3']
    )
    assert.equal(first.has_more, true)
    const next = store.events(job, { limit: 2, after: first.data[1]!.id })
    assert.deepEqual(
      next.data.map((e) => e.message),
      ['m2', 'm1']
    )
  })
})
