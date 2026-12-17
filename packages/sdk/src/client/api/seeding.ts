import type {
  GetSeedingStatusResponse,
  ModelSrcInput,
  RPCOptions,
  SeedAddress,
  SeedAddressInfo,
  SeedEntry,
  SeedModelResponse,
  SeedState,
  StopSeedingRequest,
  StopSeedingResponse
} from '@qvac/inference/surface'
import { modelInputChecksum, seedModelOptionsSchema } from '@qvac/inference/surface'
import { send } from '@/client/rpc/rpc-client'
import { parseClientInput } from '@/client/parse-input'
import { decoratePromise } from '@/utils/decorate-promise'
import { generateClientRequestId } from '@/client/api/client-request-id'
import { SeedingFailedError } from '@/utils/errors-server'

export interface SeedModelParams {
  modelSrc: ModelSrcInput
  address?: SeedAddress
}

export interface SeedModelResult {
  /** What another device passes to `loadModel()` or `downloadAsset()` to get the model from this one. */
  modelSrc: ModelSrcInput
  address: SeedAddressInfo
  state: SeedState
}

export type StopSeedingParams =
  { modelSrc: ModelSrcInput } | { address: SeedAddress } | { all: true }

export interface SeedingStatus {
  /** The `seeding.enabled` config value. */
  enabled: boolean
  /** Whether this process owns the app's seed store and serves its models. */
  owner: boolean
  ownerPid?: number
  uploadLimitBytesPerSecond: number
  seeds: SeedEntry[]
}

/**
 * Seeds a model from this device: keeps a servable copy of it and serves it to
 * peers that ask, now and on every later start of the app, until
 * `stopSeeding()` or a removal of the model ends it. Downloads the model first
 * when it is not cached.
 *
 * A registry model is served at the registry address it came from, where any
 * device downloading that model finds it, and a `pear://` source at the
 * Hyperdrive it came from. With `address`, or for any other source, the model
 * is served at a dedicated address this app owns, and the result carries the
 * `pear://` source to give to other devices. The same app and address name
 * always give the same address; seeding another file under the name replaces
 * what receivers get.
 *
 * A seeded model takes about twice its size on disk, and peers learn this
 * device's IP address and that it holds the model. Seeding runs only while the
 * app runs. Desktop and server only.
 *
 * @param params.modelSrc - The model: a registry constant, or a local path, HTTP(S) URL, `registry://` or `pear://` source
 * @param params.address - Serve at a dedicated address with this `name`. Defaults to the file name for a model that needs one
 * @param options - Optional RPC options
 * @returns The source another device loads, the address it is served at, and whether it is served (`seeding`) or registered while seeding is disabled (`paused`). Carries a `requestId` for `cancel()`
 * @throws {QvacErrorBase} `SeedingNotSupportedError` on mobile and in the browser, `SeedingOwnedByAnotherProcessError` when another process of the app owns seeding, `SeedingSourceNotSupportedError` for a model of several files at a dedicated address, `SeedingFailedError` otherwise.
 * @example
 * ```typescript
 * // At the registry address: other devices load the same constant.
 * await seedModel({ modelSrc: QWEN3_600M_INST_Q4 });
 *
 * // At a dedicated address: give `modelSrc` to the devices that should load it.
 * const { modelSrc } = await seedModel({
 *   modelSrc: "/models/my-finetune.gguf",
 *   address: { name: "my-finetune" }
 * });
 * ```
 */
export function seedModel(
  params: SeedModelParams,
  options?: RPCOptions
): Promise<SeedModelResult> & { requestId: string } {
  return createSeedModelCall(params, options)
}

/** `seedModel()` over a given transport. Exported for tests. */
export function createSeedModelCall(
  params: SeedModelParams,
  options?: RPCOptions,
  sendRequest: typeof send = send
): Promise<SeedModelResult> & { requestId: string } {
  const requestId = generateClientRequestId()
  return decoratePromise(runSeedModel(params, requestId, options, sendRequest), { requestId })
}

async function runSeedModel(
  params: SeedModelParams,
  requestId: string,
  options: RPCOptions | undefined,
  sendRequest: typeof send
): Promise<SeedModelResult> {
  const parsed = parseClientInput(seedModelOptionsSchema, { ...params, requestId })
  const src = typeof parsed.modelSrc === 'string' ? parsed.modelSrc : parsed.modelSrc.src
  const sha256Checksum = modelInputChecksum(parsed.modelSrc)
  const response = (await sendRequest(
    {
      type: 'seedModel',
      modelSrc: src,
      ...(sha256Checksum !== undefined && { sha256Checksum }),
      ...(parsed.address !== undefined && { address: parsed.address }),
      requestId
    },
    options
  )) as SeedModelResponse
  const { source, addressType, addressName, addressKey, state } = response
  if (!response.success || !source || !addressType || !state) {
    throw new SeedingFailedError(response.error ?? 'the server returned no seeded model')
  }
  return {
    // A model served where it came from is loaded with the source the caller already has.
    modelSrc: source.src === src ? params.modelSrc : source,
    address: {
      type: addressType,
      ...(addressName !== undefined && { name: addressName }),
      ...(addressKey !== undefined && { key: addressKey })
    },
    state
  }
}

/**
 * Stops seeding and frees the blocks kept for it. The model files stay, so the
 * model still loads. Ends seeding across restarts: the model leaves the app's
 * seed list.
 *
 * @param params.modelSrc - Stop one model, named by the source that was seeded or by the source `seedModel()` returned
 * @param params.address - Stop the model at a dedicated address, by its `name`
 * @param params.all - Stop every model this app seeds
 * @param options - Optional RPC options
 * @param sendRequest - The transport; the SDK's own by default
 * @returns How many seeded models stopped; 0 when nothing matched
 * @throws {QvacErrorBase} `SeedingNotSupportedError` on mobile and in the browser, `SeedingOwnedByAnotherProcessError` when another process of the app owns seeding.
 * @example
 * ```typescript
 * await stopSeeding({ modelSrc: QWEN3_600M_INST_Q4 });
 * await stopSeeding({ address: { name: "my-finetune" } });
 * await stopSeeding({ all: true });
 * ```
 */
export async function stopSeeding(
  params: StopSeedingParams,
  options?: RPCOptions,
  sendRequest: typeof send = send
): Promise<{ stopped: number }> {
  let request: StopSeedingRequest
  if ('all' in params) {
    request = { type: 'stopSeeding', all: true }
  } else if ('address' in params) {
    request = { type: 'stopSeeding', address: params.address }
  } else {
    const src = typeof params.modelSrc === 'string' ? params.modelSrc : params.modelSrc.src
    request = { type: 'stopSeeding', modelSrc: src }
  }
  const response = (await sendRequest(request, options)) as StopSeedingResponse
  if (!response.success) throw new SeedingFailedError(response.error ?? 'could not stop seeding')
  return { stopped: response.stopped ?? 0 }
}

/**
 * Lists what this app seeds and at which address. A model is `seeding` when
 * this process serves it, `paused` while `seeding.enabled` is false in the
 * config, `pending` when it is not served yet (`error` says why) and
 * `external` when another process of the app serves it.
 *
 * @param options - Optional RPC options
 * @param sendRequest - The transport; the SDK's own by default
 * @returns The config's switch and upload limit, whether this process owns the app's seed store, and the seeded models
 * @throws {QvacErrorBase} `SeedingNotSupportedError` on mobile and in the browser.
 * @example
 * ```typescript
 * const { enabled, seeds } = await getSeedingStatus();
 * for (const seed of seeds) console.log(seed.source.src, seed.address.type, seed.state);
 * ```
 */
export async function getSeedingStatus(
  options?: RPCOptions,
  sendRequest: typeof send = send
): Promise<SeedingStatus> {
  const response = (await sendRequest(
    { type: 'getSeedingStatus' },
    options
  )) as GetSeedingStatusResponse
  if (!response.success) {
    throw new SeedingFailedError(response.error ?? 'could not read the seeding status')
  }
  return {
    enabled: response.enabled ?? true,
    owner: response.owner ?? false,
    ...(response.ownerPid !== undefined && { ownerPid: response.ownerPid }),
    uploadLimitBytesPerSecond: response.uploadLimitBytesPerSecond ?? 0,
    seeds: response.seeds ?? []
  }
}
