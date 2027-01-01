import { randomInt } from 'node:crypto'
import { chmod, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import type { FinetuneProgress } from '@qvac/sdk'
import { HttpError } from '@/serve/lib/http-error'
import { ADMIN_REFUSED, errorResponses } from '@/serve/lib/error-responses'
import { isLifecycleBlockedError } from '@/serve/core/lifecycle'
import { resolveAndCheckModel } from '@/serve/core/plugins/require-model'
import type { QvacContext } from '@/serve/core/context'
import { openaiState } from '@/serve/extensions/openai/state'
import {
  ACTIVE_STATUSES,
  fineTuningJobResource,
  type FineTuningHyperparameters,
  type FineTuningJob,
  type FineTuningJobsStore
} from '@/serve/extensions/openai/fine-tuning-jobs-store'
import {
  errorMessage,
  fineTuningOperations,
  removeJobDir,
  settled,
  tearDownFineTuningJob
} from '@/serve/extensions/openai/fine-tuning-runtime'
import {
  checkTrainingFile,
  fineTuningCreateBody,
  fineTuningEventList,
  fineTuningJobIdParam,
  fineTuningJobList,
  fineTuningJobResource as fineTuningJobSchema,
  fineTuningListQuery,
  type FineTuningCreateBody
} from '@/serve/extensions/openai/schemas/fine-tuning'

const SUSPENDED = { runtime_suspended: 'The runtime is not active; resume it first' }
const MODEL_UNAVAILABLE = {
  model_not_loaded: 'The model is not loaded and lazy loading is off',
  model_not_ready: 'The model is still loading',
  model_load_failed: 'The model failed to load',
  model_load_timeout: 'The model took too long to load'
}
const NOT_FOUND = { job_not_found: 'No job with this id' }

const ADAPTER_FILE = 'trained-lora-adapter.gguf'
const PAUSE_SETTLE_MS = 30_000

const descriptions = {
  create: `
Start a LoRA fine-tuning job on a chat model, backed by the SDK's
\`finetune()\`. **Admin-only:** needs \`--enable-admin\`.

\`training_file\` and \`validation_file\` are ids from \`POST /v1/files\` uploaded
with \`purpose: "fine-tune"\`. Each line is \`{"messages": [{"role", "content"}, ...]}\`
with at least one assistant message. The server copies the bytes into the job,
so the uploads may expire while the job runs.

Only \`method.type: "supervised"\` is supported. \`learning_rate_multiplier\`
and \`batch_size\` must be \`"auto"\`. QVAC extension fields: \`learning_rate\`
(absolute), \`lora_rank\`, \`lora_alpha\`, \`lora_modules\` and \`context_length\`.
\`context_length\` also sets the batch and micro-batch size to its value so all attention
modules, including \`attn_k\` and \`attn_v\`, train. Memory grows with this value and there is
no upper limit: how much a job needs depends on the model and the device, so choose a value
your hardware can hold. On Adreno 800+ with Vulkan, keep it at 128 or below: the addon caps
the micro-batch at 128, so above that K and V do not train, and a value that is not a multiple
of 128 aborts the job.

One job per model at a time: a model with a queued, running or paused job, or
a cancelled job whose training has not stopped yet, answers \`409 model_busy\`. Training holds the model exclusively, so chat on the
same alias waits until the job ends or pauses.

Up to 256 jobs are kept. A new job evicts the oldest finished job whose run
has settled; when none can be evicted, create answers \`429 too_many_jobs\`;
cancel a job first. Jobs, checkpoints and
adapters live in memory and a temp directory: a restart loses them.
`.trim(),
  list: 'List fine-tuning jobs, newest first. Cursor pagination via `after` / `limit`.',
  retrieve: `
\`status\` moves \`queued\` → \`running\` → \`succeeded | failed | cancelled\`.
\`running\` starts at the first training step, so a job waiting for the model
stays \`queued\`. \`paused\` jobs continue with \`POST /resume\`.

A \`succeeded\` job lists the trained LoRA adapter (GGUF) in \`result_files\`,
with \`purpose: "fine-tune-results"\`. Download it from
\`GET /v1/files/{id}/content\` and load it on a model with \`config.lora\` in
\`serve.models\`. Deleting the file deletes the adapter; evicting the job
deletes the file.
`.trim(),
  cancel:
    'Cancel a queued, running or paused job. Its checkpoints are deleted; a cancelled job cannot resume.',
  pause: `
Pause a running job at the next step and keep its checkpoint. Answers \`200\`
with \`status: "paused"\` once the trainer has stopped. The whole request is
capped at 30 s: past that it answers \`200\` with the job still \`running\`, and
the job moves to \`paused\` on its own when the trainer stops. Poll
\`GET /v1/fine_tuning/jobs/{id}\` to see it.
`.trim(),
  resume: `
Resume a paused job from its checkpoint. Loads the model again if it was unloaded.
A job can show \`paused\` before its pause call has finished; resuming it then
answers \`409 job_pausing\`, so retry shortly.
`.trim(),
  events: `
Status changes and per-step training metrics, newest first. \`metrics\` events
carry \`data.step\`, \`data.epoch\` and \`train_loss\` / \`train_mean_token_accuracy\`
per training step, or \`full_valid_loss\` / \`full_valid_mean_token_accuracy\` once a
validation pass over \`validation_file\` finishes. The last 1000 events are kept.
`.trim()
}

function finite(n: number | null): n is number {
  return n !== null && Number.isFinite(n)
}

interface ProgressTracker {
  lastKey: string | null
  /** Duration of the last full validation pass; null until one finishes. */
  evalPassMs: number | null
}

/** Time left in the whole run, or null when the progress so far can't tell. */
function remainingMs(
  job: FineTuningJob,
  p: FinetuneProgress,
  evalPassMs: number | null
): number | null {
  if (!p.isTrain || p.currentBatch <= 0 || p.etaMs < 0) return null
  const hasValidation = job.sdkOptions.validation.type !== 'none'
  if (hasValidation && evalPassMs === null) return null
  const evalMs = hasValidation ? (evalPassMs ?? 0) : 0
  // The addon trains one epoch when `numberOfEpochs` is unset.
  const epochs = job.sdkOptions.numberOfEpochs ?? 1
  const laterEpochs = Math.max(0, epochs - p.currentEpoch - 1)
  return p.etaMs + evalMs + laterEpochs * (p.elapsedMs + p.etaMs + evalMs)
}

function recordProgress(
  store: FineTuningJobsStore,
  job: FineTuningJob,
  tracker: ProgressTracker,
  p: FinetuneProgress
): void {
  // Validation loss is a running mean over the pass, so only its last batch is the full value.
  const lastEvalBatch = !p.isTrain && p.currentBatch >= p.totalBatches
  if (!p.isTrain && !lastEvalBatch) return
  const key = `${p.isTrain}:${p.currentEpoch}:${p.globalSteps}`
  if (key === tracker.lastKey) return
  tracker.lastKey = key

  if (lastEvalBatch) tracker.evalPassMs = p.elapsedMs
  const left = remainingMs(job, p, tracker.evalPassMs)
  if (left !== null) job.estimated_finish = Math.floor((Date.now() + left) / 1000)

  const prefix = p.isTrain ? 'train' : 'full_valid'
  const data: Record<string, number> = { step: p.globalSteps, epoch: p.currentEpoch }
  if (finite(p.loss)) data[`${prefix}_loss`] = p.loss
  if (finite(p.accuracy)) data[`${prefix}_mean_token_accuracy`] = p.accuracy
  const loss = finite(p.loss)
    ? ` ${p.isTrain ? 'training' : 'full validation'} loss=${p.loss.toFixed(4)}`
    : ''
  store.addEvent(job, {
    level: 'info',
    type: 'metrics',
    message: `Step ${p.globalSteps}:${loss}`,
    data
  })
}

async function dropDatasets(job: FineTuningJob): Promise<void> {
  const { trainDatasetDir, validation } = job.sdkOptions
  const paths =
    validation.type === 'dataset' ? [trainDatasetDir, validation.path] : [trainDatasetDir]
  await Promise.all(paths.map((path) => rm(path, { force: true }).catch(() => {})))
}

async function runJob(
  ctx: QvacContext,
  job: FineTuningJob,
  operation: 'start' | 'resume'
): Promise<void> {
  const store = openaiState(ctx).fineTuningJobs
  ctx.logger.info(`  fine_tuning ${operation} job=${job.id} model=${job.model}`)
  try {
    const handle = fineTuningOperations(ctx).run({
      modelId: job.sdkModelId,
      operation,
      options: job.sdkOptions
    })
    const tracker: ProgressTracker = { lastKey: null, evalPassMs: null }
    const drain = (async (): Promise<void> => {
      try {
        for await (const p of handle.progressStream) {
          if (job.status === 'queued') store.setStatus(job, 'running')
          recordProgress(store, job, tracker, p)
        }
      } catch {
        // `result` carries the failure.
      }
    })()
    const [result] = await Promise.all([handle.result, drain])

    if (job.cancelRequested) return
    if (result.status === 'COMPLETED') {
      const adapter = join(job.sdkOptions.outputParametersDir, ADAPTER_FILE)
      const size = await stat(adapter).then(
        (s) => (s.isFile() ? s.size : null),
        () => null
      )
      if (size === null) throw new Error('Training finished without writing an adapter.')
      await chmod(adapter, 0o600)
      if (job.cancelRequested) return
      job.result_files = [
        ctx.files.link({
          path: adapter,
          bytes: size,
          fileName: `${job.id}.gguf`,
          purpose: 'fine-tune-results'
        })
      ]
      store.setStatus(job, 'succeeded')
      ctx.logger.info(`  fine_tuning job=${job.id} succeeded`)
      await dropDatasets(job)
    } else if (result.status === 'PAUSED' && job.pauseRequested) {
      store.setStatus(job, 'paused')
    } else if (result.status === 'PAUSED') {
      // Unloading the model stops training like a pause but saves no checkpoint.
      const message = 'Training stopped because the model was unloaded; the job cannot resume.'
      ctx.logger.error(`  fine_tuning job=${job.id} failed: ${message}`)
      job.error = { code: 'model_unloaded', message, param: null }
      store.setStatus(job, 'failed', `Fine-tuning job failed: ${message}`)
    } else if (result.status === 'CANCELLED') {
      job.cancelRequested = true
      store.setStatus(job, 'cancelled')
    } else {
      throw new Error(`Training ended with unexpected status ${result.status}.`)
    }
  } catch (err) {
    if (job.cancelRequested) return
    const message = errorMessage(err)
    ctx.logger.error(`  fine_tuning job=${job.id} failed: ${message}`)
    job.error = { code: 'fine_tuning_failed', message, param: null }
    store.setStatus(job, 'failed', `Fine-tuning job failed: ${message}`)
  } finally {
    job.run = null
    if (job.status === 'failed' || job.status === 'cancelled') await removeJobDir(ctx, job)
  }
}

function startRun(ctx: QvacContext, job: FineTuningJob, operation: 'start' | 'resume'): void {
  job.pauseRequested = false
  job.estimated_finish = null
  job.run = runJob(ctx, job, operation)
}

function resolveHyperparameters(body: FineTuningCreateBody): FineTuningHyperparameters {
  if (body.method !== undefined && body.method.type !== 'supervised') {
    throw new HttpError(
      400,
      'unsupported_method',
      `method.type "${body.method.type}" is not supported; use "supervised".`
    )
  }
  if (
    body.integrations !== undefined &&
    body.integrations !== null &&
    body.integrations.length > 0
  ) {
    throw new HttpError(400, 'unsupported_parameter', 'integrations are not supported.')
  }
  const hp = body.method?.supervised?.hyperparameters ?? body.hyperparameters ?? {}
  if (hp.learning_rate_multiplier !== undefined && hp.learning_rate_multiplier !== 'auto') {
    throw new HttpError(
      400,
      'unsupported_parameter',
      'learning_rate_multiplier must be "auto". Set an absolute rate in learning_rate.'
    )
  }
  if (hp.batch_size !== undefined && hp.batch_size !== 'auto') {
    throw new HttpError(
      400,
      'unsupported_parameter',
      'batch_size must be "auto": the trainer batches by tokens per sequence, not by examples.'
    )
  }
  return {
    n_epochs: hp.n_epochs ?? 'auto',
    batch_size: 'auto',
    learning_rate_multiplier: 'auto'
  }
}

function readDataset(ctx: QvacContext, fileId: string, param: string): Buffer {
  const record = ctx.files.get(fileId)
  if (!record) {
    throw new HttpError(404, 'file_not_found', `${param}: no file with id "${fileId}".`)
  }
  if (record.purpose !== 'fine-tune') {
    throw new HttpError(
      400,
      'invalid_file_purpose',
      `${param}: file "${fileId}" has purpose "${record.purpose}"; upload it with purpose "fine-tune".`
    )
  }
  const problem = checkTrainingFile(record.data.toString('utf8'))
  if (problem !== null) {
    throw new HttpError(400, `invalid_${param}`, `${param}: ${problem}.`)
  }
  return record.data
}

interface DatasetPaths {
  trainPath: string
  validationPath: string | null
}

async function writeDatasets(
  dir: string,
  training: Buffer,
  validation: Buffer | null
): Promise<DatasetPaths> {
  const trainPath = join(dir, 'train.jsonl')
  await writeFile(trainPath, training, { mode: 0o600 })
  if (validation === null) return { trainPath, validationPath: null }
  const validationPath = join(dir, 'validation.jsonl')
  await writeFile(validationPath, validation, { mode: 0o600 })
  return { trainPath, validationPath }
}

interface AdmitInput extends DatasetPaths {
  alias: string
  sdkModelId: string
  dir: string
  hyperparameters: FineTuningHyperparameters
}

function admitJob(
  store: FineTuningJobsStore,
  body: FineTuningCreateBody,
  { alias, sdkModelId, dir, hyperparameters, trainPath, validationPath }: AdmitInput
): FineTuningJob {
  // Synchronous from this check to `store.create`, so concurrent creates can't both pass.
  const busy = store.activeFor(sdkModelId)
  if (busy) {
    throw new HttpError(
      409,
      'model_busy',
      `Model "${alias}" already has fine-tuning job ${busy.id} (${busyStatus(busy)}). Cancel it or wait for it to finish.`
    )
  }
  if (!store.hasRoom()) {
    throw new HttpError(
      429,
      'too_many_jobs',
      'Every stored fine-tuning job is still queued, running, paused or stopping. Cancel one first.'
    )
  }
  // The addon treats `loraSeed: 0` as unseeded, so never draw 0.
  const seed = body.seed ?? randomInt(1, 2 ** 31 - 1)
  return store.create({
    model: alias,
    sdkModelId,
    dir,
    training_file: body.training_file,
    validation_file: body.validation_file ?? null,
    hyperparameters,
    seed,
    suffix: body.suffix ?? null,
    metadata: body.metadata ?? null,
    sdkOptions: {
      trainDatasetDir: trainPath,
      validation:
        validationPath !== null ? { type: 'dataset', path: validationPath } : { type: 'none' },
      outputParametersDir: join(dir, 'adapter'),
      checkpointSaveDir: join(dir, 'checkpoints'),
      assistantLossOnly: true,
      loraSeed: seed,
      ...(hyperparameters.n_epochs !== 'auto' && {
        numberOfEpochs: hyperparameters.n_epochs
      }),
      ...(body.learning_rate !== undefined && { learningRate: body.learning_rate }),
      ...(body.lora_rank !== undefined && { loraRank: body.lora_rank }),
      ...(body.lora_alpha !== undefined && { loraAlpha: body.lora_alpha }),
      ...(body.lora_modules !== undefined && { loraModules: body.lora_modules }),
      // The engine trains K and V only when n_ubatch == n_ctx, and it aborts when n_ctx_train is
      // not a multiple of n_batch. REST sends no batch option, so tie both to the context length.
      ...(body.context_length !== undefined && {
        contextLength: body.context_length,
        batchSize: body.context_length,
        microBatchSize: body.context_length
      })
    }
  })
}

function getJob(store: FineTuningJobsStore, id: string): FineTuningJob {
  const job = store.get(id)
  if (!job) throw new HttpError(404, 'job_not_found', `No fine-tuning job with id "${id}".`)
  return job
}

function assertResumable(job: FineTuningJob): void {
  if (job.status !== 'paused' || job.run !== null) {
    throw new HttpError(
      409,
      'job_not_resumable',
      `Job ${job.id} is ${job.status}; only a paused job can be resumed.`
    )
  }
  if (job.pausing !== null) {
    throw new HttpError(
      409,
      'job_pausing',
      `Job ${job.id} is still finishing its pause; retry the resume shortly.`
    )
  }
}

function busyStatus(job: FineTuningJob): string {
  return ACTIVE_STATUSES.has(job.status) ? job.status : `${job.status}, still stopping`
}

function controlFailed(ctx: QvacContext, job: FineTuningJob, action: string, err: unknown): never {
  if (isLifecycleBlockedError(err)) throw err
  ctx.logger.error(`  fine_tuning ${action} job=${job.id} failed: ${errorMessage(err)}`)
  throw new HttpError(500, `${action}_failed`, `Failed to ${action} the fine-tuning job.`)
}

// lunte-disable-next-line require-await
const plugin: FastifyPluginAsyncZod = async (app) => {
  const ctx = app.qvac
  const openai = openaiState(ctx)
  const store = openai.fineTuningJobs
  // Owner-only (mkdtemp is 0700), so other local accounts can't read datasets or adapters.
  let root: Promise<string> | null = null
  function jobRoot(): Promise<string> {
    root ??= mkdtemp(join(tmpdir(), 'qvac-serve-fine-tuning-'))
    return root
  }

  app.addHook('onClose', async () => {
    await Promise.all(store.all().map((job) => tearDownFineTuningJob(ctx, job, 0)))
    const dir = await root?.catch(() => null)
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {})
  })

  app.post(
    '/v1/fine_tuning/jobs',
    {
      config: { admin: true },
      schema: {
        body: fineTuningCreateBody,
        tags: ['Fine-tuning'],
        summary: 'Create a fine-tuning job',
        description: descriptions.create,
        response: {
          200: fineTuningJobSchema,
          ...errorResponses({
            400: {
              missing_model: '`model` is missing',
              invalid_model_type: 'The model is not a chat model',
              invalid_file_purpose: 'A dataset was not uploaded with `purpose: "fine-tune"`',
              invalid_training_file: 'A training-file line is not a chat example',
              invalid_validation_file: 'A validation-file line is not a chat example',
              unsupported_method: '`method.type` is not `supervised`',
              unsupported_parameter:
                'A numeric `learning_rate_multiplier` or `batch_size`, or a non-empty `integrations`'
            },
            403: ADMIN_REFUSED,
            404: {
              model_not_found: 'The model is not in `serve.models`',
              file_not_found: 'A dataset file id is unknown or expired'
            },
            409: {
              model_busy:
                'The model already has a queued, running or paused job, or one still stopping'
            },
            429: {
              too_many_jobs:
                'The job store is full and every job is queued, running, paused or still stopping'
            },
            503: { ...SUSPENDED, ...MODEL_UNAVAILABLE }
          })
        }
      }
    },
    async (req, reply) => {
      const body = req.body
      const hyperparameters = resolveHyperparameters(body)
      const training = readDataset(ctx, body.training_file, 'training_file')
      const validationId = body.validation_file ?? null
      const validation =
        validationId !== null ? readDataset(ctx, validationId, 'validation_file') : null

      const { alias, sdkModelId } = await resolveAndCheckModel(
        req,
        reply,
        (body.model ?? '').trim(),
        'chat'
      )
      const dir = await mkdtemp(join(await jobRoot(), 'job-'))
      let job: FineTuningJob
      try {
        const datasets = await writeDatasets(dir, training, validation)
        job = admitJob(store, body, { alias, sdkModelId, dir, hyperparameters, ...datasets })
      } catch (err) {
        await rm(dir, { recursive: true, force: true }).catch(() => {})
        throw err
      }
      store.setStatus(job, 'queued')
      startRun(ctx, job, 'start')
      return fineTuningJobResource(job)
    }
  )

  app.get(
    '/v1/fine_tuning/jobs',
    {
      config: { admin: true },
      schema: {
        querystring: fineTuningListQuery,
        tags: ['Fine-tuning'],
        summary: 'List fine-tuning jobs',
        description: descriptions.list,
        response: {
          200: fineTuningJobList,
          ...errorResponses({ 403: ADMIN_REFUSED, 503: SUSPENDED })
        }
      }
    },
    // lunte-disable-next-line require-await
    async (req) => {
      const page = store.list({
        ...(req.query.after !== undefined && { after: req.query.after }),
        ...(req.query.limit !== undefined && { limit: req.query.limit })
      })
      return {
        object: 'list' as const,
        data: page.data.map(fineTuningJobResource),
        has_more: page.has_more
      }
    }
  )

  app.get(
    '/v1/fine_tuning/jobs/:id',
    {
      config: { admin: true },
      schema: {
        params: fineTuningJobIdParam,
        tags: ['Fine-tuning'],
        summary: 'Retrieve a fine-tuning job',
        description: descriptions.retrieve,
        response: {
          200: fineTuningJobSchema,
          ...errorResponses({ 403: ADMIN_REFUSED, 404: NOT_FOUND, 503: SUSPENDED })
        }
      }
    },
    // lunte-disable-next-line require-await
    async (req) => fineTuningJobResource(getJob(store, req.params.id))
  )

  app.post(
    '/v1/fine_tuning/jobs/:id/cancel',
    {
      config: { admin: true },
      schema: {
        params: fineTuningJobIdParam,
        tags: ['Fine-tuning'],
        summary: 'Cancel a fine-tuning job',
        description: descriptions.cancel,
        response: {
          200: fineTuningJobSchema,
          ...errorResponses({
            403: ADMIN_REFUSED,
            404: NOT_FOUND,
            409: { job_not_cancellable: 'The job already succeeded, failed or was cancelled' },
            503: SUSPENDED
          })
        }
      }
    },
    async (req) => {
      const job = getJob(store, req.params.id)
      if (!ACTIVE_STATUSES.has(job.status)) {
        throw new HttpError(
          409,
          'job_not_cancellable',
          `Job ${job.id} is ${job.status} and cannot be cancelled.`
        )
      }
      job.cancelRequested = true
      store.setStatus(job, 'cancelled')
      await tearDownFineTuningJob(ctx, job)
      return fineTuningJobResource(job)
    }
  )

  app.post(
    '/v1/fine_tuning/jobs/:id/pause',
    {
      config: { admin: true },
      schema: {
        params: fineTuningJobIdParam,
        tags: ['Fine-tuning'],
        summary: 'Pause a fine-tuning job',
        description: descriptions.pause,
        response: {
          200: fineTuningJobSchema,
          ...errorResponses({
            403: ADMIN_REFUSED,
            404: NOT_FOUND,
            409: { job_not_pausable: 'The job is not running' },
            500: { pause_failed: 'The SDK could not pause the job' },
            503: SUSPENDED
          })
        }
      }
    },
    async (req) => {
      const job = getJob(store, req.params.id)
      if (job.status !== 'running') {
        throw new HttpError(
          409,
          'job_not_pausable',
          `Job ${job.id} is ${job.status}; only a running job can be paused.`
        )
      }
      const deadline = Date.now() + (openai.fineTuningPauseMsOverride ?? PAUSE_SETTLE_MS)
      const run = job.run
      job.pauseRequested = true
      const control = fineTuningOperations(ctx).control({
        modelId: job.sdkModelId,
        operation: 'pause'
      })
      // A failure after the deadline can't reach the client; the run's outcome sets the status.
      const pausing = control.then(
        () => {},
        (err: unknown) => {
          job.pauseRequested = false
          ctx.logger.debug(`  fine_tuning pause job=${job.id} failed late: ${errorMessage(err)}`)
        }
      )
      job.pausing = pausing
      void pausing.finally(() => {
        if (job.pausing === pausing) job.pausing = null
      })
      try {
        if (await settled(control, deadline - Date.now())) {
          await settled(run, deadline - Date.now())
        }
      } catch (err) {
        controlFailed(ctx, job, 'pause', err)
      }
      return fineTuningJobResource(job)
    }
  )

  app.post(
    '/v1/fine_tuning/jobs/:id/resume',
    {
      config: { admin: true },
      schema: {
        params: fineTuningJobIdParam,
        tags: ['Fine-tuning'],
        summary: 'Resume a paused fine-tuning job',
        description: descriptions.resume,
        response: {
          200: fineTuningJobSchema,
          ...errorResponses({
            403: ADMIN_REFUSED,
            404: NOT_FOUND,
            409: {
              job_not_resumable: 'The job is not paused',
              job_pausing: 'The pause call has not finished yet; retry shortly',
              model_busy: 'Another job holds the model'
            },
            503: { ...SUSPENDED, ...MODEL_UNAVAILABLE }
          })
        }
      }
    },
    async (req, reply) => {
      const job = getJob(store, req.params.id)
      assertResumable(job)
      const { sdkModelId } = await resolveAndCheckModel(req, reply, job.model, 'chat')
      // A cancel, eviction or second resume may have landed while the model loaded.
      if (store.get(job.id) !== job) {
        throw new HttpError(404, 'job_not_found', `No fine-tuning job with id "${job.id}".`)
      }
      assertResumable(job)
      const busy = store.activeFor(sdkModelId)
      if (busy && busy !== job) {
        throw new HttpError(
          409,
          'model_busy',
          `Model "${job.model}" already has fine-tuning job ${busy.id} (${busyStatus(busy)}).`
        )
      }
      job.sdkModelId = sdkModelId
      store.setStatus(job, 'queued', 'Fine-tuning job resumed')
      startRun(ctx, job, 'resume')
      return fineTuningJobResource(job)
    }
  )

  app.get(
    '/v1/fine_tuning/jobs/:id/events',
    {
      config: { admin: true },
      schema: {
        params: fineTuningJobIdParam,
        querystring: fineTuningListQuery,
        tags: ['Fine-tuning'],
        summary: 'List fine-tuning job events',
        description: descriptions.events,
        response: {
          200: fineTuningEventList,
          ...errorResponses({ 403: ADMIN_REFUSED, 404: NOT_FOUND, 503: SUSPENDED })
        }
      }
    },
    // lunte-disable-next-line require-await
    async (req) => {
      const job = getJob(store, req.params.id)
      const page = store.events(job, {
        ...(req.query.after !== undefined && { after: req.query.after }),
        ...(req.query.limit !== undefined && { limit: req.query.limit })
      })
      return { object: 'list' as const, ...page }
    }
  )
}

export default plugin
