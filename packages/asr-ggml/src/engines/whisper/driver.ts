import type { QvacResponse } from "@qvac/infer-base";

import {
  WhisperInterface,
  type StreamingConfig,
  type WhisperBinding,
} from "./whisper";
import {
  checkConfig,
  type WhisperConfigurationParams,
} from "./configChecker";
import { QvacErrorAddonASRGgml, ERR_CODES } from "../../lib/error";
import { END_OF_INPUT } from "../../lib/constants";
import { normalizeAudioStream, type ByteFormat } from "../../lib/audio";
import { assertNoRunOptions } from "../parakeet/driver";
import type {
  ASRRunOutput,
  ASRStreamOutput,
  AudioInput,
  BackendInfo,
} from "../../lib/types";
import type {
  ASRGgmlFiles,
  ASRGgmlReloadConfig,
  ASRRunOptions,
  ASRStreamingOptions,
  AsrDriver,
  DriverContext,
  NormalizedAudioStream,
  StreamingSession,
} from "../types";

const MS_PER_SECOND = 1000;
const DEFAULT_BYTE_FORMAT: ByteFormat = "s16le";
/** The native wire format is pinned; all input is normalized to f32. */
const WIRE_AUDIO_FORMAT = "f32le";
const DEFAULT_VAD_THRESHOLD = 0.6;

const DEFAULT_WHISPER_CONFIG = Object.freeze({
  language: "en",
  durationMs: 0,
  temperature: 0.0,
  suppressNst: true,
  nThreads: 0,
});

const NON_ADDON_WHISPER_KEYS = [
  "audio_format",
  "contextParams",
  "miscConfig",
  "vadModelPath",
  "vad_params",
  "backendsDir",
  "max_seconds",
];

const DEFAULT_STREAMING_VAD_CONFIG = Object.freeze({
  vadThreshold: 0.5,
  minSilenceDurationMs: 500,
  minSpeechDurationMs: 250,
  maxSpeechDurationS: 30,
  speechPadMs: 30,
  samplesOverlap: 0.1,
  endOfTurnSilenceMs: 0,
});

const WHISPER_STREAMING_OPT_KEYS = [
  "emitVadEvents",
  "conversationMode",
  "endOfTurnSilenceMs",
  "vadRunIntervalMs",
];

export interface VadParams {
  threshold?: number;
  min_speech_duration_ms?: number;
  min_silence_duration_ms?: number;
  max_speech_duration_s?: number;
  speech_pad_ms?: number;
  samples_overlap?: number;
}

export interface WhisperConfig extends Record<string, unknown> {
  audio_format?: string;
  language?: string;
  vad_model_path?: string;
  vad_params?: VadParams;
  /** @deprecated Ignored. Native backend discovery is automatic. */
  backendsDir?: string;
  max_seconds?: number;
  duration_ms?: number;
  temperature?: number;
  suppress_nst?: boolean;
  n_threads?: number;
  /** Add per-token text, timing, and probability to each segment (`tokens`). */
  token_timestamps?: boolean;
  /** tinydiarize models: report `speakerTurnNext` on each segment. */
  tdrz_enable?: boolean;
  /** Prepend `initial_prompt` to every decode window, not only the first. */
  carry_initial_prompt?: boolean;
}

/** Whisper branch of the discriminated engine-config union. */
export interface WhisperEngineConfig {
  engine: "whisper";
  whisperConfig?: WhisperConfig;
  contextParams?: Record<string, unknown> & {
    /** Raw ggml registry index (number or integer string), or GPU class. */
    "main-gpu"?: number | string;
    /** Alias of main-gpu; supply only one spelling. */
    main_gpu?: number | string;
  };
  miscConfig?: Record<string, unknown>;
  audio_format?: string;
  vadModelPath?: string;
  path?: string;
}

export interface WhisperStreamingOptions {
  emitVadEvents?: boolean;
  conversationMode?: boolean;
  endOfTurnSilenceMs?: number;
  vadRunIntervalMs?: number;
}

export interface WhisperReloadConfig {
  whisperConfig?: Partial<WhisperConfig>;
  miscConfig?: Record<string, unknown>;
  audio_format?: string;
}

function dataAsString(data: unknown): string {
  if (!data) return "";
  if (typeof data === "object") return JSON.stringify(data);
  // eslint-disable-next-line @typescript-eslint/no-base-to-string -- mirrors the prior runtime's data.toString() fallback.
  return String(data);
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (err && typeof err === "object" && "message" in err) {
    const message = (err as { message?: unknown }).message;
    if (typeof message === "string" && message) return message;
  }
  return typeof err === "string" ? err : "unknown error";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object";
}

/**
 * Mirrors the native streaming check (`maxSpeechSamples`): the cap sizes the
 * streaming buffer, so it must be a finite number of seconds above zero.
 * Rejected here so the caller gets INVALID_CONFIG before a session opens.
 */
function assertMaxSpeechDuration(value: unknown): void {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return;
  throw new QvacErrorAddonASRGgml({
    code: ERR_CODES.INVALID_CONFIG,
    adds: `vad_params.max_speech_duration_s must be a finite number greater than 0 (got ${String(value)})`,
  });
}

function bytesOf(chunk: Float32Array): Uint8Array {
  return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
}

/**
 * Whisper engine driver: owns the `WhisperInterface`, the whisper event
 * mapping, and the whisper streaming lifecycle.
 */
export class WhisperDriver implements AsrDriver {
  readonly engineType = "whisper" as const;
  readonly supportsReload = true;

  addon?: WhisperInterface;
  params: WhisperConfig;

  private readonly ctx: DriverContext;
  private readonly _files: { model: string; vadModel: string | null };
  private readonly _config: WhisperEngineConfig;
  private _byteFormat: ByteFormat;
  private _pendingJobId: number | null;
  // The response a cancel() is ending. Its streaming source may still yield
  // while the cancel is in flight, and an append then fails because the
  // session is already gone: that failure must not replace "Job cancelled".
  private _cancelling: unknown = null;

  constructor(
    ctx: DriverContext,
    files: ASRGgmlFiles,
    config: WhisperEngineConfig,
  ) {
    this.ctx = ctx;
    const vadModel =
      typeof files.vadModel === "string" && files.vadModel.length > 0
        ? files.vadModel
        : null;
    this._files = { model: files.model, vadModel };
    this._config = config;
    this.params = config.whisperConfig || {};
    this._byteFormat = this._resolveByteFormat();
    this._pendingJobId = null;
  }

  validateConfig(): void {
    checkConfig(this._buildConfigurationParams());
  }

  normalizeAudio(input: AudioInput): NormalizedAudioStream {
    return normalizeAudioStream(input, this._byteFormat);
  }

  async load(): Promise<void> {
    this.ctx.logger.debug("WhisperDriver load (local model files)");
    const configurationParams = this._buildConfigurationParams();
    checkConfig(configurationParams);
    this.addon = this._createAddon(configurationParams);
    // The batch-buffer cap is denominated in caller-supplied bytes, not in
    // the f32 wire bytes the driver appends. See MAX_BUFFERED_BYTES.
    this.addon.setSourceByteFormat(this._byteFormat);
    await this.addon.activate();
    this.ctx.logger.debug("Addon activated");
  }

  async unload(): Promise<void> {
    if (this.addon) await this.addon.destroyInstance();
  }

  async reload(newConfig: ASRGgmlReloadConfig = {}): Promise<void> {
    const overrides = newConfig as WhisperReloadConfig;
    this.ctx.logger.debug(
      "Reloading addon with new configuration",
      overrides,
    );
    if (overrides.whisperConfig) {
      this.params = { ...this.params, ...overrides.whisperConfig };
    }

    const configurationParams = this._buildConfigurationParams({
      whisperConfig: overrides.whisperConfig,
      miscConfig: overrides.miscConfig,
      audio_format: overrides.audio_format,
    });
    checkConfig(configurationParams);
    this._pendingJobId = null;
    if (this.ctx.job.active) {
      this.ctx.job.fail(new Error("Model was reloaded"));
    }
    await this.cancelActive();
    const addon = this._requiredAddon();
    await addon.reload(configurationParams);
    addon.setSourceByteFormat(this._byteFormat);
    await addon.activate();
    this.ctx.logger.debug("Addon reloaded and activated successfully");
  }

  async cancelActive(jobId?: number): Promise<void> {
    const target = jobId ?? this._pendingJobId ?? undefined;
    const cancelling = this.ctx.job.active;
    this._cancelling = cancelling;
    try {
      if (this.addon?.cancel) await this.addon.cancel(target);
    } finally {
      if (this._cancelling === cancelling) this._cancelling = null;
    }
    this._pendingJobId = null;
    if (this.ctx.job.active) {
      this.ctx.job.fail(new Error("Job cancelled"));
    }
  }

  async status(): Promise<string> {
    if (!this.addon?.status) {
      throw new QvacErrorAddonASRGgml({
        code: ERR_CODES.FAILED_TO_GET_STATUS,
        adds: "status not supported",
      });
    }
    return await this.addon.status();
  }

  getBackendInfo(): BackendInfo | null {
    return this.addon?.getBackendInfo?.() ?? null;
  }

  async run(
    audio: NormalizedAudioStream,
    options: ASRRunOptions = {},
  ): Promise<QvacResponse<ASRRunOutput>> {
    assertNoRunOptions(options, "whisper");
    const addon = this._requiredAddon();
    this._pendingJobId = await addon.append({
      type: "audio",
      input: new Uint8Array(),
    });

    // No await between dropping the replaced request's audio and taking
    // ownership: its source could otherwise refill the buffer in between.
    this._dropReplacedBatchAudio();
    const response = this.ctx.job.start() as QvacResponse<ASRRunOutput>;
    const finalized = response.await();
    void finalized.catch(() => {});
    response.await = () => finalized;

    void this._pumpBatchAudio(audio, response).catch((error: unknown) => {
      this._abandonBatch(response, error);
    });
    return response;
  }

  /**
   * True while `response` is still the job this driver is serving. A
   * caller's audio source outlives its request: once the request is
   * cancelled, failed or replaced by a newer run, its pump must not append
   * to, complete or fail whatever job is current now.
   */
  private _owns(response: QvacResponse<unknown>): boolean {
    return this.ctx.job.active === response;
  }

  /**
   * With `exclusiveRun: false` a new run replaces the active one. The
   * replaced request's source may already have buffered audio that never
   * reached native; the buffer is shared, so it would be submitted with the
   * new request's end-of-input. Drop it before the new request starts.
   */
  private _dropReplacedBatchAudio(): void {
    if (this.ctx.job.active) this.addon?.discardBufferedAudio();
  }

  /**
   * A batch source threw (or end-of-input was refused) before its audio
   * reached native. Drop what it buffered, then fail it: the queue slot it
   * releases on settle must not hand the next run a half-filled buffer. A
   * request that was already cancelled or replaced has settled, and the
   * current job belongs to someone else, so its late failure is ignored.
   */
  private _abandonBatch(
    response: QvacResponse<ASRRunOutput>,
    error: unknown,
  ): void {
    if (!this._owns(response)) return;
    this._pendingJobId = null;
    this.addon?.discardBufferedAudio();
    this.ctx.job.fail(error as Error);
  }

  createStreamingSession(
    audio: NormalizedAudioStream,
    opts: ASRStreamingOptions = {},
  ): Promise<StreamingSession> {
    const vadModelPath = this._resolveVadModelPath();
    if (!vadModelPath) {
      throw new QvacErrorAddonASRGgml({
        code: ERR_CODES.VAD_MODEL_REQUIRED,
      });
    }
    const streamingOpts = this._validateStreamingOptions(opts);

    const addon = this._requiredAddon();
    const streamingConfig = this._buildStreamingConfig(
      vadModelPath,
      streamingOpts,
    );
    addon.startStreaming(streamingConfig);

    this._pendingJobId = null;
    const response = this.ctx.job.start() as QvacResponse<ASRStreamOutput>;
    let closing = false;
    const finalized = response.await().finally(() => {
      addon.finishStreaming();
    });
    void finalized.catch(() => {});
    response.await = () => finalized;

    let teardown: Promise<void> | null = null;
    void this._pumpStreamingAudio(audio, response, () => {
      closing = true;
    }).catch((error: unknown) => {
      // A source that fails after its session was cancelled must not fail
      // a session opened since, nor replace the cancel's own failure.
      if (!this._owns(response) || this._cancelling === response) return;
      closing = true;
      this._pendingJobId = null;
      // The native session outlives the JS response: close it before the
      // response is released, or the next runStreaming() finds it still
      // registered. The native session leaves the registry synchronously
      // inside cancel(), so the source's error below is still the one the
      // caller sees.
      teardown = addon.cancel().catch((cancelError: unknown) => {
        this.ctx.logger.error(
          `Failed to close the streaming session after its source failed: ${errorMessage(cancelError)}`,
        );
      });
      this.ctx.job.fail(error as Error);
    });

    return Promise.resolve({
      response,
      // Settles once the native session is gone, so a waiting runStreaming()
      // never opens on top of a session that is still being torn down.
      done: finalized.then(
        () => teardown ?? undefined,
        () => teardown ?? undefined,
      ),
      get closing(): boolean {
        return closing;
      },
    });
  }

  _validateStreamingOptions(
    opts: ASRStreamingOptions,
  ): WhisperStreamingOptions {
    for (const key of Object.keys(opts)) {
      if (!WHISPER_STREAMING_OPT_KEYS.includes(key)) {
        throw new QvacErrorAddonASRGgml({
          code: ERR_CODES.INVALID_CONFIG,
          adds: `${key} is not a valid whisper streaming option`,
        });
      }
    }
    return opts as WhisperStreamingOptions;
  }

  async _pumpBatchAudio(
    audio: NormalizedAudioStream,
    response: QvacResponse<ASRRunOutput>,
  ): Promise<void> {
    this.ctx.logger.debug("Start handling audio stream", {
      modelPath: this._files.model,
    });
    const addon = this._requiredAddon();
    for await (const chunk of audio) {
      // Teardown (cancel/unload/destroy/reload) runs on its own queue and can
      // pre-empt an in-flight run, and a newer run can start before this
      // source yields again. Either way the chunk is no longer this
      // request's to deliver: appending would feed another job's buffer, or
      // a destroyed native instance.
      if (!this._owns(response)) {
        this.ctx.logger.debug("Job is no longer active; stopping audio pump");
        return;
      }
      this.ctx.logger.debug("Appending audio chunk", {
        chunkLength: chunk.length,
      });
      await addon.append({ type: "audio", input: bytesOf(chunk) });
    }
    if (!this._owns(response)) return;
    this.ctx.logger.debug("Sending end-of-input signal");
    await addon.append({ type: END_OF_INPUT });
  }

  async _pumpStreamingAudio(
    audio: NormalizedAudioStream,
    response: QvacResponse<ASRStreamOutput>,
    markClosing: () => void,
  ): Promise<void> {
    this.ctx.logger.debug("Start handling streaming audio");
    const addon = this._requiredAddon();
    for await (const chunk of audio) {
      // A cancelled session's source must not feed, or end, the next one.
      if (!this._owns(response) || this._cancelling === response) return;
      addon.appendStreamingAudio({ type: "audio", input: bytesOf(chunk) });
    }
    markClosing();
    if (!this._owns(response)) return;
    this.ctx.logger.debug("Ending streaming session");
    addon.endStreaming();
  }

  _resolveVadModelPath(): string | null {
    if (this._config.vadModelPath) return this._config.vadModelPath;
    if (this._files.vadModel) return this._files.vadModel;
    if (typeof this.params?.vad_model_path === "string") {
      return this.params.vad_model_path;
    }
    return null;
  }

  /**
   * Maps the public `audio_format` config value onto the byte interpretation
   * applied to raw `Uint8Array` input. Unrecognized values are rejected here
   * rather than coerced: the wire format sent to native is pinned to f32le,
   * so the native `UnsupportedAudioFormat` check can no longer see the user's
   * string, and silently decoding (say) `'s16be'` as little-endian produces a
   * garbage transcript with no error at all.
   */
  _resolveByteFormat(overrideAudioFormat?: string): ByteFormat {
    const format =
      overrideAudioFormat ||
      this._config.audio_format ||
      this.params.audio_format ||
      DEFAULT_BYTE_FORMAT;
    if (format === "f32le" || format === "decoded") return "f32le";
    if (format === "s16le") return "s16le";
    throw new QvacErrorAddonASRGgml({
      code: ERR_CODES.INVALID_AUDIO_FORMAT,
      adds: `${String(format)} — supported values are "s16le", "f32le" and "decoded"`,
    });
  }

  _buildConfigurationParams(
    overrides: WhisperReloadConfig = {},
  ): WhisperConfigurationParams {
    this._byteFormat = this._resolveByteFormat(overrides.audio_format);
    return {
      engineType: "whisper",
      contextParams: {
        model: this._config.path || this._files.model,
        ...(this._config.contextParams || {}),
      },
      whisperConfig: this._buildWhisperConfig(
        overrides.whisperConfig || {},
      ),
      miscConfig: overrides.miscConfig || {
        caption_enabled: false,
        ...(this._config.miscConfig || {}),
      },
      // The driver normalizes every input to f32 samples; the wire format
      // is pinned. The user-facing `audio_format` config key only selects
      // how raw Uint8Array bytes are interpreted at the JS boundary.
      audio_format: WIRE_AUDIO_FORMAT,
      ...(typeof this.params.backendsDir === "string"
        ? { backendsDir: this.params.backendsDir }
        : {}),
    };
  }

  _buildWhisperConfig(
    overrideWhisperConfig: Partial<WhisperConfig>,
  ): WhisperConfig {
    const whisperConfig: WhisperConfig = {
      ...this.params,
      language: this.params.language || DEFAULT_WHISPER_CONFIG.language,
      duration_ms: this._resolveDurationMs(overrideWhisperConfig),
      temperature:
        this.params.temperature ?? DEFAULT_WHISPER_CONFIG.temperature,
      suppress_nst:
        this.params.suppress_nst ?? DEFAULT_WHISPER_CONFIG.suppressNst,
      n_threads:
        this.params.n_threads || DEFAULT_WHISPER_CONFIG.nThreads,
    };
    this._stripNonAddonKeys(whisperConfig);
    this._applyVadConfig(whisperConfig, overrideWhisperConfig);
    return whisperConfig;
  }

  _resolveDurationMs(
    overrideWhisperConfig: Partial<WhisperConfig>,
  ): number {
    const fromMaxSeconds = this.params.max_seconds
      ? this.params.max_seconds * MS_PER_SECOND
      : DEFAULT_WHISPER_CONFIG.durationMs;
    return overrideWhisperConfig.duration_ms ?? fromMaxSeconds;
  }

  _stripNonAddonKeys(whisperConfig: WhisperConfig): void {
    for (const key of NON_ADDON_WHISPER_KEYS) {
      delete whisperConfig[key];
    }
  }

  _applyVadConfig(
    whisperConfig: WhisperConfig,
    overrideWhisperConfig: Partial<WhisperConfig>,
  ): void {
    const vadModelPath = this._resolveVadModelPath();
    if (!vadModelPath) return;
    whisperConfig.vad_model_path = vadModelPath;
    const vadParams =
      overrideWhisperConfig.vad_params ||
      this.params.vad_params || { threshold: DEFAULT_VAD_THRESHOLD };
    // `max_speech_duration_s: 0` means "use the default" (see
    // _buildStreamingConfig); native rejects 0, so leave it to native's own.
    if (vadParams.max_speech_duration_s === 0) {
      const rest = { ...vadParams };
      delete rest.max_speech_duration_s;
      whisperConfig.vadParams = rest;
    } else {
      whisperConfig.vadParams = vadParams;
    }
  }

  _buildStreamingConfig(
    vadModelPath: string,
    streamingOpts: WhisperStreamingOptions,
  ): StreamingConfig {
    const vadParams = this.params?.vad_params || {};
    const defaults = DEFAULT_STREAMING_VAD_CONFIG;
    const streamingConfig: StreamingConfig = {
      vadModelPath,
      vadThreshold: vadParams.threshold || defaults.vadThreshold,
      minSilenceDurationMs:
        vadParams.min_silence_duration_ms ||
        defaults.minSilenceDurationMs,
      minSpeechDurationMs:
        vadParams.min_speech_duration_ms ||
        defaults.minSpeechDurationMs,
      // Omitted or 0 means the default; NaN and other invalid values must
      // reach assertMaxSpeechDuration() instead of turning into the default.
      maxSpeechDurationS:
        vadParams.max_speech_duration_s === 0
          ? defaults.maxSpeechDurationS
          : (vadParams.max_speech_duration_s ??
            defaults.maxSpeechDurationS),
      speechPadMs: vadParams.speech_pad_ms || defaults.speechPadMs,
      samplesOverlap:
        vadParams.samples_overlap || defaults.samplesOverlap,
      emitVadEvents: Boolean(
        streamingOpts.emitVadEvents || streamingOpts.conversationMode,
      ),
      endOfTurnSilenceMs:
        streamingOpts.endOfTurnSilenceMs ||
        defaults.endOfTurnSilenceMs,
    };
    if (streamingOpts.vadRunIntervalMs !== undefined) {
      streamingConfig.vadRunIntervalMs = streamingOpts.vadRunIntervalMs;
    }
    assertMaxSpeechDuration(streamingConfig.maxSpeechDurationS);
    return streamingConfig;
  }

  _createAddon(
    configurationParams: WhisperConfigurationParams,
  ): WhisperInterface {
    this.ctx.logger.info(
      "Creating Whisper interface with configuration:",
      configurationParams,
    );
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- native binding is resolved lazily from package prebuilds.
    const binding = require("../../binding.js") as WhisperBinding;
    return new WhisperInterface(
      binding,
      configurationParams,
      this._outputCallback.bind(this),
      this.ctx.logger.info.bind(this.ctx.logger),
    );
  }

  _outputCallback(
    _addon: unknown,
    event: string,
    jobId: number,
    data: unknown,
    error: unknown,
  ): void {
    if (event === "Error") {
      this.ctx.logger.error(`Job failed with error: ${String(error)}`);
      this._pendingJobId = null;
      this.ctx.job.fail(error as Error);
      return;
    }
    if (event === "Output") {
      try {
        this.ctx.logger.debug(
          `Job produced output: ${dataAsString(data)}`,
        );
      } catch (err) {
        this.ctx.logger.error(
          `Failed to serialize output for logging: ${errorMessage(err)}`,
        );
        this.ctx.logger.debug(
          "Job produced output: [non-serializable data]",
        );
      }
      this.ctx.job.output(data);
      return;
    }
    if (event === "VadState") {
      this.ctx.logger.debug(
        `Job produced conversation event: ${dataAsString(data)}`,
      );
      const payload = isRecord(data) ? data : {};
      this.ctx.job.output({
        type: "vad",
        speaking: Boolean(payload.speaking),
        score:
          typeof payload.probability === "number"
            ? payload.probability
            : 0,
        source: "silero",
      });
      return;
    }
    if (event === "EndOfTurn") {
      this.ctx.logger.debug(
        `Job produced conversation event: ${dataAsString(data)}`,
      );
      const payload = isRecord(data) ? data : {};
      this.ctx.job.output({
        ...payload,
        type: "endOfTurn",
        source: "vad-silence",
      });
      return;
    }
    if (event === "JobEnded") {
      this.ctx.logger.info(
        `Job ${jobId} completed. Stats: ${JSON.stringify(data)}`,
      );
      this._pendingJobId = null;
      if (this.ctx.enableStats) this.ctx.job.end(data);
      else this.ctx.job.end();
      return;
    }
    this.ctx.logger.debug(`Received event for job ${jobId}: ${event}`);
  }

  private _requiredAddon(): WhisperInterface {
    if (!this.addon) throw new Error("Addon is not loaded");
    return this.addon;
  }
}
