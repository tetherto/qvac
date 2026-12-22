import {
  assessModelFitInputSchema,
  inferModelTypeFromModelSrc,
  type AssessModelFitInput,
  type AssessModelFitRequest,
  type AssessModelFitResult,
  type RPCOptions
} from '@qvac/inference/surface'
import { send } from '@/client/rpc/rpc-client'
import { InvalidResponseError, ModelTypeRequiredError } from '@/utils/errors-client'

/**
 * Names the engine a candidate omitted, from the source it carries.
 *
 * @throws {ModelTypeRequiredError} When the source names no engine either.
 */
function withModelType(candidate: AssessModelFitInput['models'][number]) {
  if (candidate.modelType !== undefined) return candidate

  const inferred = inferModelTypeFromModelSrc(candidate.modelSrc)
  if (inferred === undefined) throw new ModelTypeRequiredError()

  return { ...candidate, modelType: inferred }
}

/**
 * Whether a set of models fits in this device's memory when loaded together,
 * without downloading them.
 *
 * Each model's engine fitter runs against the registry's weightless description
 * of the model, or the model itself when it is on disk. The memory each load
 * needs is summed per memory pool and checked against the memory `strategy`
 * picks, what is free right now or all the memory the device has, minus the
 * reserve: `reserveBytes`, or with none set, the smaller of 1 GiB and 10% of
 * that pool's figure. Graphics that share the main memory, such as a Metal GPU, count
 * toward it. A model or set does not fit when it needs more than is available
 * in any pool. The engines' own answers are reported as `engineStatus` and
 * play no part. iPhone and iPad always check against how much more memory the
 * app may take. Each setting not passed comes from the config's `modelFit`.
 *
 * The answer is advisory. A model that does not fit may still load and run,
 * and one that fits may still fail when other software takes memory later.
 *
 * `unknown` is the answer for a load that would start but cannot be sized: an
 * engine with no fitter, a load the fitter cannot project, a model with no
 * registry description that is not on disk, or a device that reported no
 * memory figure to judge against.
 *
 * @param input - The models, each as `loadModel` takes it, and the optional
 *   `strategy` and `reserveBytes`.
 * @returns The answer for the set, the settings it used, the memory pools it
 *   was judged on with the memory kept free (`reserveBytes`) and available
 *   (`limitBytes`) in each, and each
 *   model's answer: its status, the engine's own `engineStatus`, device rows
 *   and stats, and a reason when its status is `unknown` or `does-not-fit`.
 * @throws The error `loadModel` would throw for a load it refuses: no plugin
 *   for the model type, or a config the plugin refuses.
 * @throws {QvacErrorBase} With code `MODEL_FIT_REJECTED` when the engine
 *   fitter cannot assess the load, such as a model it cannot read or an engine
 *   that fails to run it. A companion file, such as a projector, VAE or codec,
 *   does not load on its own: assess the model that loads it.
 */
export async function assessModelFit(
  input: AssessModelFitInput,
  options?: RPCOptions
): Promise<AssessModelFitResult> {
  const parsed = assessModelFitInputSchema.parse({
    ...input,
    models: input.models.map(withModelType)
  })

  const request: AssessModelFitRequest = { type: 'assessModelFit', ...parsed }

  const response = await send(request, options)
  if (response.type !== 'assessModelFit') {
    throw new InvalidResponseError('assessModelFit')
  }

  return {
    verdict: response.verdict,
    settings: response.settings,
    pools: response.pools,
    models: response.models
  }
}
