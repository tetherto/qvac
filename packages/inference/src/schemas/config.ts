import { imageEmbeddingConfigSchema } from '@/schemas/image-embedding'
import { stereoDepthConfigSchema } from '@/schemas/stereo-depth'
import { objectPoseConfigSchema } from '@/schemas/object-pose'
import { instanceSegmentationConfigSchema } from '@/schemas/instance-segmentation'
import { z } from 'zod'
import { logLevelSchema } from '@/schemas/logging-stream'
import { decisionConfigBaseSchema } from '@/schemas/decision'
import { rerankConfigBaseSchema } from '@/schemas/rerank'
import { ModelType } from '@/schemas/model-types'
import { llmConfigBaseSchema, embedConfigBaseSchema } from '@/schemas/llamacpp-config'
import {
  whisperConfigSchema,
  parakeetConfigSchema,
  mossTranscribeConfigSchema
} from '@/schemas/transcription-config'
import { ocrConfigSchema } from '@/schemas/ocr'
import { sdcppConfigSchema } from '@/schemas/sdcpp-config'
import { vlaConfigSchema } from '@/schemas/vla'
import { runtimeContextSchema } from '@/schemas/runtime-context'
import { modelFitPolicySchema } from '@/schemas/model-fit-policy'
import { CAPABILITY_ID_PATTERN } from '@/schemas/capabilities'
import { capabilityDeadlineSchema, loadDeadlineSchema } from '@/schemas/deadlines'

// Alias keys for user convenience (maps to canonical types)
const AliasKeys = {
  llm: 'llm',
  whisper: 'whisper',
  embeddings: 'embeddings',
  nmt: 'nmt',
  parakeet: 'parakeet',
  tts: 'tts',
  ocr: 'ocr',
  diffusion: 'diffusion',
  vla: 'vla'
} as const

/**
 * Device match criteria for device-specific config defaults.
 * All specified criteria must match (AND logic).
 */
export const deviceMatchSchema = z.object({
  /** Platform to match. Without it, every platform matches. */
  platform: runtimeContextSchema.shape.platform,
  /** Device brand to match (case-insensitive exact match, e.g., "google", "samsung") */
  deviceBrand: z.string().optional(),
  /** Device model prefix to match, case-sensitive (e.g., "Pixel 10" matches "Pixel 10 Pro") */
  deviceModelPrefix: z.string().optional(),
  /** Device model substring to match, case-sensitive (e.g., "Galaxy" matches "Samsung Galaxy S25") */
  deviceModelContains: z.string().optional()
})

/** The devices that a pattern is for. A device has to match every field that is set. */
export type DeviceMatch = z.infer<typeof deviceMatchSchema>

/**
 * Device-specific model config defaults.
 * Accepts both canonical keys (e.g., "llamacpp-completion") and alias keys (e.g., "llm").
 * NMT and TTS use passthrough since they don't have device-relevant config.
 */
export const deviceConfigDefaultsSchema = z
  .object({
    // Canonical keys
    [ModelType.llamacppCompletion]: llmConfigBaseSchema.optional(),
    [ModelType.llamacppEmbedding]: embedConfigBaseSchema.optional(),
    [ModelType.llamacppDecision]: decisionConfigBaseSchema.optional(),
    [ModelType.llamacppRerank]: rerankConfigBaseSchema.optional(),
    [ModelType.ggmlImageEmbedding]: imageEmbeddingConfigSchema.optional(),
    [ModelType.ggmlStereoDepth]: stereoDepthConfigSchema.optional(),
    [ModelType.ggmlObjectPose]: objectPoseConfigSchema.optional(),
    [ModelType.ggmlInstanceSegmentation]: instanceSegmentationConfigSchema.optional(),
    [ModelType.whispercppTranscription]: whisperConfigSchema.partial().optional(),
    [ModelType.parakeetTranscription]: parakeetConfigSchema.partial().optional(),
    [ModelType.mossTranscribe]: mossTranscribeConfigSchema.optional(),
    [ModelType.nmtcppTranslation]: z.record(z.string(), z.unknown()).optional(),
    [ModelType.ttsGgml]: z.record(z.string(), z.unknown()).optional(),
    [ModelType.ggmlOcr]: ocrConfigSchema.partial().optional(),
    [ModelType.sdcppGeneration]: sdcppConfigSchema.partial().optional(),
    [ModelType.ggmlVla]: vlaConfigSchema.partial().optional(),
    // Alias keys (user-friendly)
    [AliasKeys.llm]: llmConfigBaseSchema.optional(),
    [AliasKeys.embeddings]: embedConfigBaseSchema.optional(),
    [AliasKeys.whisper]: whisperConfigSchema.partial().optional(),
    [AliasKeys.parakeet]: parakeetConfigSchema.partial().optional(),
    [AliasKeys.nmt]: z.record(z.string(), z.unknown()).optional(),
    [AliasKeys.tts]: z.record(z.string(), z.unknown()).optional(),
    [AliasKeys.ocr]: ocrConfigSchema.partial().optional(),
    [AliasKeys.diffusion]: sdcppConfigSchema.partial().optional(),
    [AliasKeys.vla]: vlaConfigSchema.partial().optional()
  })
  .partial()

/** The options of each type of model, by its name or its short name. */
export type DeviceConfigDefaults = z.infer<typeof deviceConfigDefaultsSchema>

/**
 * A device pattern rule for applying config defaults.
 */
export const devicePatternSchema = z.object({
  /** Human-readable name for this pattern (used in logs) */
  name: z.string(),
  /** Match criteria - all specified fields must match */
  match: deviceMatchSchema,
  /** Config defaults to apply when matched */
  defaults: deviceConfigDefaultsSchema
})

/** Model options for the devices that match. */
export type DevicePattern = z.infer<typeof devicePatternSchema>

const directoryPath = z.string().transform((s) => s.replace(/\/+$/, ''))

/**
 * QVAC Configuration Schema
 *
 * This configuration is loaded once at initialization from a config file
 * (qvac.config.json, qvac.config.js, or qvac.config.ts) and remains immutable
 * throughout the process's lifetime.
 */
export const qvacConfigSchema = z.object({
  /**
   * Absolute path to the directory where models and other cached assets are stored.
   * If not specified, defaults to ~/.qvac/models
   */
  cacheDirectory: directoryPath.optional(),

  /**
   * Names this app's storage. Model files are shared by every app, and each app
   * keeps links to the models it uses under this name, with its KV caches and
   * registry stores. A model is removed from disk only when no app links to it.
   * Apps with the same name share one set of links. The SDK defaults it to the
   * package name on Node and Electron, the entry script on Python, the jar or
   * main class on desktop Kotlin and the bundle identifier or process name on
   * Swift. Defaults to `default` otherwise. Set it when that name would be the
   * one of a launcher, such as `uvicorn` or `MainKt`, which other apps share.
   * The environment variable `QVAC_APP_NAME` changes the default.
   */
  appName: z.string().min(1).max(214).optional(),

  /**
   * Array of Hyperswarm relay public keys (hex strings) for improved P2P connectivity.
   * Blind relays help with NAT traversal and firewall bypassing.
   */
  swarmRelays: z.array(z.string()).optional(),

  /**
   * Global log level for all loggers.
   * Options: "error", "warn", "info", "debug", "off".
   * Defaults to "info".
   */
  loggerLevel: logLevelSchema.optional(),

  /**
   * Print the logs of every logger to the console, or of none.
   * When false, logs still reach streams and transports but are not printed.
   * When it is not set, each logger decides: one from `getLogger` prints, and
   * the client logger and the loggers of a stream do not.
   */
  loggerConsoleOutput: z.boolean().optional(),

  /**
   * Timeout in milliseconds for the worker to start when the SDK initializes,
   * from launch until it has applied this configuration. Raise this on slow
   * storage or embedded hardware where the first worker start (native addon
   * load) legitimately exceeds the default. Defaults to 60000 (60 seconds).
   */
  rpcInitTimeoutMs: z.number().int().positive().optional(),

  /**
   * Maximum number of concurrent HTTP downloads for sharded models.
   * Higher values may improve download speed but increase memory usage.
   * Defaults to 3.
   */
  httpDownloadConcurrency: z.number().int().positive().optional(),

  /**
   * Timeout in milliseconds for HTTP connection establishment.
   * This applies to HEAD and GET requests.
   * If the connection is not established within this time, the request fails.
   * Defaults to 10000 (10 seconds).
   */
  httpConnectionTimeoutMs: z.number().int().positive().optional(),

  /**
   * Require HTTP model downloads to be verified against a trusted checksum.
   * Sources that expose one (currently Hugging Face, via the Hub's SHA-256)
   * and downloads whose descriptor sets `sha256Checksum` are always verified
   * regardless of this flag, and a mismatch always fails.
   * This flag only governs the unverifiable cases:
   * - false (default): a source with no available checksum downloads with a
   *   warning (Hugging Face URLs that expose no SHA-256, and non-Hugging-Face
   *   URLs which have no checksum source).
   * - true: a source that should be verifiable but exposes no usable checksum
   *   (e.g. a Hugging Face URL without a SHA-256) is rejected; a source with no
   *   checksum source at all still downloads, with a warning that no checksum
   *   source was available.
   * Defaults to false.
   */
  requireHttpChecksum: z.boolean().optional(),

  /**
   * Enforce secure transport for HTTP model downloads: reject plaintext http://
   * and HTTPS->HTTP downgrade redirects (loopback exempt).
   * - false (default): enforced only for Hugging Face sources, whose Hub SHA-256
   *   attestation a downgrade could sidestep. Bring-your-own HTTP on any host,
   *   plaintext included, is left as-is.
   * - true: enforced for every HTTP source, so all downloads must use HTTPS.
   * Defaults to false.
   */
  requireSecureTransport: z.boolean().optional(),

  /**
   * What the engine fitter's verdict does to a load.
   * - "log" (default): the outcome is logged and reported on
   *   `getLoadedModelInfo`, and the load proceeds whatever the verdict.
   * - "refuse": a load the fitter projects will not fit is rejected.
   * - "off": the probe does not run.
   * A load overrides this for itself with `modelFitPolicy`.
   */
  modelFitPolicy: modelFitPolicySchema.optional(),

  /**
   * Maximum number of retry attempts for registry (P2P) downloads on timeout.
   * When a download times out due to a P2P connection stall, we
   * automatically retry up to this many times before failing.
   * Defaults to 3.
   */
  registryDownloadMaxRetries: z.number().int().min(0).optional(),

  /**
   * Timeout in milliseconds for registry (P2P) download streams.
   * Controls how long we wait on a stalled Hypercore block before
   * triggering a REQUEST_TIMEOUT and (optionally) retrying. Raise this on
   * slow or high-latency connections where the default triggers spurious
   * retries / failures.
   * Defaults to 60000 (60 seconds).
   */
  registryStreamTimeoutMs: z.number().int().positive().optional(),

  /**
   * Budget in milliseconds for the registry fetch of a model's weightless
   * description during `assessModelFit`. One budget covers the lookup and the
   * whole companion set; past it that model's verdict is `unknown`. Raise this
   * on slow or high-latency connections.
   * Defaults to 40000 (40 seconds).
   */
  fitStubBudgetMs: z.number().int().positive().optional(),

  /**
   * Device-specific config defaults.
   * Use this to override model config defaults for specific devices.
   * User-defined patterns are checked before the built-in patterns.
   * First matching pattern wins.
   *
   * @example
   * ```json
   * {
   *   "deviceDefaults": [
   *     {
   *       "name": "Custom Samsung",
   *       "match": { "platform": "android", "deviceBrand": "samsung" },
   *       "defaults": { "llm": { "device": "cpu" } }
   *     }
   *   ]
   * }
   * ```
   */
  deviceDefaults: z.array(devicePatternSchema).optional(),

  /**
   * Deadlines the runtime enforces on requests. Nothing is bounded unless it
   * is set here or on the call (`rpcOptions.deadline`); a call can shorten a
   * value set here and never lengthens it.
   *
   * `capabilities` is keyed by capability contract ID without the major
   * version (`completion`, `image-generation`, `acme.diarization`). The
   * `default` entry applies to every capability; an entry for one capability
   * replaces `default` field by field, and `null` removes a default for that
   * capability. A request maps to the contract that lists its operation.
   *
   * `load.loadMs` bounds a model load from the end of the download. It takes
   * nothing from `capabilities.default`.
   *
   * @example
   * ```json
   * {
   *   "deadlines": {
   *     "capabilities": {
   *       "default": { "queueMs": 120000, "idleMs": 60000 },
   *       "completion": { "idleMs": 300000 },
   *       "video-generation": { "idleMs": null }
   *     },
   *     "load": { "loadMs": 300000 }
   *   }
   * }
   * ```
   */
  deadlines: z
    .object({
      /** Deadlines by capability contract ID, or `default` for all of them. */
      capabilities: z
        .record(
          z
            .string()
            .regex(
              CAPABILITY_ID_PATTERN,
              'deadline keys must be capability IDs: lowercase words joined by hyphens, with dots between namespaces'
            ),
          capabilityDeadlineSchema
        )
        .optional(),
      /** Deadlines of a model load. */
      load: loadDeadlineSchema.optional()
    })
    .optional(),

  /**
   * Specifiers of the plugins to bundle with the SDK, built-in and custom,
   * each one ending in `/plugin`. The bundle has only the plugins of this
   * list. Without it, or when it is empty and there is no
   * `rpcServerProvider`, the SDK bundles every built-in plugin.
   *
   * An app that uses `@qvac/inference` with no SDK ignores this option.
   * It registers its plugins in code, with `registerPlugin` or
   * `plugins([...])`, and has none until then.
   */
  plugins: z.array(z.string()).optional(),

  /**
   * SDK bundle-time option; direct Bare callers ignore it. Defaults to true
   * when bundling. Set false to omit bare-ffmpeg for raw PCM input or
   * PCM/WAV audiogen output.
   * Compressed audio input and compressed audiogen output require FFmpeg.
   */
  includeAudioDecoder: z.boolean().optional(),

  /** Optional provider module selected at SDK bundle time. Direct Bare callers register in code. */
  rpcServerProvider: z.string().min(1).optional()
})

export type QvacConfig = z.infer<typeof qvacConfigSchema>
