import {
  assessModelFitInputSchema,
  type AssessModelFitInput,
  type AssessModelFitRequest,
  type AssessModelFitResult,
  type RPCOptions
} from '@/schemas/index'
import { send } from '@/dispatch'
import { InvalidResponseError } from '@/errors/index'

/**
 * Whether a set of models fits in this device's memory when loaded together,
 * without downloading them.
 *
 * Each model's engine fitter runs against the registry's weightless description
 * of the model, or the model itself when it is on disk. The memory each load
 * takes is summed per memory pool and compared against the memory `strategy`
 * picks, minus the reserve: `reserveBytes`, or with none set, the smaller of
 * 1 GiB and 10% of that pool's figure. The engines' own answers are reported
 * and play no part. Each setting not passed comes from the config's `modelFit`.
 *
 * The answer is advisory. A model that does not fit may still load and run,
 * and one that fits may still fail when other software takes memory later.
 *
 * `unknown` is the answer for a load that would start but cannot be sized: an
 * engine with no fitter, a load the fitter cannot project, a model with no
 * registry description that is not on disk, or a device that reported no
 * memory figure to judge against.
 *
 * @param input - The models, each as `loadModel` takes it, and the settings.
 * @returns The answer for the set, the settings used, the memory available in
 *   each pool, and each model's own answer and stats.
 * @throws The error `loadModel` would throw for a load it refuses: no plugin
 *   for the model type, a config the plugin refuses, or a model the fitter
 *   cannot read.
 */
export async function assessModelFit(
  input: AssessModelFitInput,
  options?: RPCOptions
): Promise<AssessModelFitResult> {
  const parsed = assessModelFitInputSchema.parse(input)

  const request: AssessModelFitRequest = { type: 'assessModelFit', ...parsed }

  const response = await send(request, options)
  if (response.type !== 'assessModelFit') {
    throw new InvalidResponseError('assessModelFit')
  }

  const { type: _type, ...result } = response
  return result
}
