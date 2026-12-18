import type { QvacResponse } from "@qvac/infer-base";

import {
  ParakeetInterface,
  type ParakeetBinding,
  type ParakeetConfigurationParams,
  type StreamingConfig,
} from "./parakeet";
import {
  ERR_CODES_PARAKEET,
  QvacErrorAddonASRGgml,
} from "../../lib/error";
import {
  END_OF_INPUT,
  NEMOTRON_STREAMING_CHUNK_MS,
} from "../../lib/constants";
import { normalizeAudioStream } from "../../lib/audio";
import type {
  ASRRunOutput,
  ASRStreamOutput,
  AudioInput,
  BackendInfo,
  TranscriptionSegment,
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
import {
  validateParakeetBackend,
  validateSpeakerAttribution,
  type ParakeetSpeakerAttributionConfig,
} from "./options";

export type { ParakeetSpeakerAttributionConfig } from "./options";

/**
 * Parakeet-specific configuration options. CTC, TDT, RNN-T, EOU, Nemotron,
 * and Sortformer are auto-detected from the loaded GGUF metadata.
 */
export interface ParakeetConfig {
  /** Maximum CPU threads for inference (0 lets the engine pick). */
  maxThreads?: number;
  /** Enable the linked ggml GPU backend (Metal / Vulkan / OpenCL). */
  useGPU?: boolean;
  /** Native ggml backend name or exact device name; omitted preserves automatic selection. */
  backend?: string;
  /** Combine this ASR model with a separate diarization model in batch run(). */
  speakerAttribution?: ParakeetSpeakerAttributionConfig;
  /** Audio sample rate in Hz (default: 16000; engine assumes 16 kHz). */
  sampleRate?: number;
  /** Number of audio channels (default: 1, must be mono). */
  channels?: number;
  /** Enable caption/subtitle mode (default: false). */
  captionEnabled?: boolean;
  /** Include timestamps in output (default: true). */
  timestampsEnabled?: boolean;
  /** Random seed for reproducibility (-1 for random, default: -1). */
  seed?: number;
  /**
   * Indic CTC language id or Nemotron locale alias (for example `"en-US"`,
   * `"hi-IN"`, or `"auto"`). Empty selects `"auto"` for Nemotron and keeps
   * full-vocabulary greedy decode for CTC. Full TranscribePsy EU takes
   * `"en"`, `"other"`, or `"auto"` (also when empty).
   */
  language?: string;
  /**
   * Open a long-lived streaming session at load time. Cross-append state is
   * preserved within one `run()` call, but not across separate calls.
   */
  streaming?: boolean;
  /**
   * Decode window in milliseconds. Omit or set to 0 for the model default.
   * Offline TDT push streams default to 30000 ms and require at least 30000 ms.
   * Full TranscribePsy EU and TranscribePsy 2 default to 2000 ms. Nemotron
   * defaults to 320 ms
   * (80, 160, 320, 560, or 1120 ms). Unified RNN-T defaults to 560 ms
   * (80, 160, 560, or 1040 ms). Other Unified values snap down to a trained cadence.
   */
  streamingChunkMs?: number;
  /** Sortformer rolling-history window in ms (default: 30000). */
  streamingHistoryMs?: number;
  /** Emit partial segments before chunk boundaries (default: true). */
  streamingEmitPartials?: boolean;
  /**
   * Run the energy detector on ASR streaming sessions and emit
   * `{ type: "vad", source: "energy" }` events on each speech/silence
   * transition (default: false). CTC, TDT, RNN-T, and Nemotron only.
   */
  streamingEnergyVad?: boolean;
  /** Energy-VAD speech threshold in dBFS RMS (default: -35). */
  streamingEnergyVadThresholdDb?: number;
  /** Energy-VAD RMS window in ms (default: 30; speech-cpp caps it at 1000). */
  streamingEnergyVadWindowMs?: number;
  /** Silence required before leaving the speaking state, in ms (default: 200). */
  streamingEnergyVadHangoverMs?: number;
  /**
   * Sortformer streaming: emit `{ type: "vad", source: "sortformer" }`
   * events when speech starts or stops, tagged with the dominant speaker
   * (default: false).
   */
  streamingSpeakerVad?: boolean;
  /** ASR encoder left-context window in milliseconds. */
  streamingLeftContextMs?: number;
  /**
   * ASR encoder right-lookahead window in milliseconds. Unified RNN-T
   * cache-aware streaming supports 0, 80, 160, 240, 320, 560, or 1040 ms and
   * snaps any other value down to the nearest trained right context.
   */
  streamingRightLookaheadMs?: number;
  /** Enable v2.1 Sortformer AOSC speaker-cache streaming (default: true). */
  streamingSpkCacheEnable?: boolean;
  /** AOSC long-term speaker-cache rows (default: 188). */
  streamingSpkCacheLen?: number;
  /** AOSC FIFO warmup buffer rows (default: 188). */
  streamingFifoLen?: number;
  /** AOSC encoder left-context window in ms (default: 80 for Sortformer, 0 for Nemotron 3 Diarization). */
  streamingChunkLeftContextMs?: number;
  /** AOSC encoder right-context window in ms (default: 560). */
  streamingChunkRightContextMs?: number;
  /** AOSC FIFO-overflow pop-out count (default: 144). */
  streamingSpkCacheUpdatePeriod?: number;
  /**
   * Speaker-activity threshold, 0..1, for offline and streaming diarization
   * (default: 0.641 for Sortformer, 0.5 for Nemotron 3 Diarization).
   */
  diarizationThreshold?: number;
  /** Shortest diarization segment reported, in ms (default: 510 for Sortformer, 200 for Nemotron 3 Diarization). */
  diarizationMinSegmentMs?: number;
  /**
   * Run one synthetic encoder pass at load so the first request does not pay
   * the GPU shader/kernel compile (default: false).
   */
  prewarm?: boolean;
  /**
   * Length of the prewarm pass in seconds of audio (default: 1); must be
   * greater than 0 when `prewarm` is on.
   */
  prewarmAudioSeconds?: number;
  /**
   * Offline long-form encoder window in encoder frames: 0 = auto (default),
   * > 0 = explicit ceiling, < 0 = always single pass (can run out of memory
   * on long inputs).
   */
  longFormWindowFrames?: number;
  /**
   * Context each long-form window shares with its neighbours, in encoder
   * frames: 0 = auto (default), < 0 = none.
   */
  longFormContextFrames?: number;
  /**
   * Clean Mode (default: false): transcribe with the cleanup adapter a
   * TranscribePsy 2 GGUF carries, which drops fillers, repeats and false
   * starts. The load fails on a GGUF without the adapter.
   */
  cleanMode?: boolean;
  /** @deprecated Ignored. Native backend discovery is automatic. */
  backendsDir?: string;
  /**
   * Persistent directory for ggml-opencl's compiled program-binary cache.
   * Android-only; ignored on other platforms.
   */
  openclCacheDir?: string;
}

/** Parakeet branch of the discriminated engine-config union. */
export interface ParakeetEngineConfig {
  engine: "parakeet";
  parakeetConfig?: ParakeetConfig;
}

/** Per-call overrides for a duplex streaming session. */
export type ParakeetStreamingRunConfig = StreamingConfig;

export interface ParakeetReloadConfig {
  parakeetConfig?: Partial<ParakeetConfig>;
}

const PARAKEET_CONFIG_KEYS: readonly string[] = [
  "maxThreads",
  "useGPU",
  "backend",
  "speakerAttribution",
  "sampleRate",
  "channels",
  "captionEnabled",
  "timestampsEnabled",
  "seed",
  "language",
  "streaming",
  "streamingChunkMs",
  "streamingHistoryMs",
  "streamingEmitPartials",
  "streamingEnergyVad",
  "streamingEnergyVadThresholdDb",
  "streamingEnergyVadWindowMs",
  "streamingEnergyVadHangoverMs",
  "streamingSpeakerVad",
  "streamingLeftContextMs",
  "streamingRightLookaheadMs",
  "streamingSpkCacheEnable",
  "streamingSpkCacheLen",
  "streamingFifoLen",
  "streamingChunkLeftContextMs",
  "streamingChunkRightContextMs",
  "streamingSpkCacheUpdatePeriod",
  "diarizationThreshold",
  "diarizationMinSegmentMs",
  "prewarm",
  "prewarmAudioSeconds",
  "longFormWindowFrames",
  "longFormContextFrames",
  "cleanMode",
  "backendsDir",
  "openclCacheDir",
];

const PARAKEET_STREAMING_OPT_KEYS: readonly string[] = [
  "chunkMs",
  "historyMs",
  "leftContextMs",
  "rightLookaheadMs",
  "emitPartials",
  "emitEnergyVad",
  "energyVadThresholdDb",
  "energyVadWindowMs",
  "energyVadHangoverMs",
  "emitSpeakerVad",
  "diarizationThreshold",
  "diarizationMinSegmentMs",
  "spkCacheEnable",
  "spkCacheLen",
  "fifoLen",
  "chunkLeftContextMs",
  "chunkRightContextMs",
  "spkCacheUpdatePeriod",
];

/** Rejects per-call `run()` options on an engine that takes none. */
export function assertNoRunOptions(
  options: ASRRunOptions,
  engine: string,
): void {
  const keys = Object.keys(options ?? {});
  if (keys.length === 0) return;
  throw new QvacErrorAddonASRGgml({
    code: ERR_CODES_PARAKEET.INVALID_CONFIG,
    adds: `${keys.join(", ")}: run options are moss-transcribe only (engine is ${engine})`,
  });
}

function jobCancelled(): Error {
  return new QvacErrorAddonASRGgml(ERR_CODES_PARAKEET.JOB_CANCELLED);
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object";
}

/**
 * Returns the (last) transcription segment of an output payload, or null
 * when the payload is not segment-shaped.
 */
function lastSegmentOf(data: unknown): TranscriptionSegment | null {
  const candidate: unknown = Array.isArray(data)
    ? (data as unknown[])[data.length - 1]
    : data;
  if (isRecord(candidate) && typeof candidate.text === "string") {
    return candidate as TranscriptionSegment;
  }
  return null;
}

/**
 * Returns an ArrayBuffer covering exactly the chunk's samples. Guards
 * against Float32Array views whose backing buffer is larger than the view.
 */
function chunkBuffer(chunk: Float32Array): ArrayBuffer {
  if (chunk.byteOffset === 0 && chunk.byteLength === chunk.buffer.byteLength) {
    return chunk.buffer as ArrayBuffer;
  }
  return chunk.buffer.slice(
    chunk.byteOffset,
    chunk.byteOffset + chunk.byteLength,
  ) as ArrayBuffer;
}

/**
 * Parakeet engine driver: owns the `ParakeetInterface`, the parakeet event
 * mapping, and the parakeet streaming lifecycle. Backed by
 * speech-cpp; accepts CTC, TDT, RNN-T, EOU, Nemotron, and Sortformer GGUF
 * checkpoints.
 */
export class ParakeetDriver implements AsrDriver {
  readonly engineType = "parakeet" as const;
  readonly supportsReload = true;

  addon?: ParakeetInterface;
  params: ParakeetConfig;

  private readonly ctx: DriverContext;
  private readonly _files: { model: string };
  // The response a cancel() is ending. While the cancel is in flight its
  // stream stops feeding audio and fails with "Job cancelled" as soon as its
  // source yields, ends or fails. It does not wait for the cancel itself
  // (natively a live session's cancel() does not return), and it does not
  // end the session, which the cancel is already tearing down.
  private _cancelling: unknown = null;
  // The open streaming session, until it is done: a cancel marks it closing,
  // so a run started after the cancel waits for it instead of being refused,
  // and, once the cancel has torn the session down, abandons it, so that wait
  // does not hang on a source that never yields again. Kept here, not looked
  // up by the active job, because unload() and destroy() fail the job before
  // they cancel. `cancel` is the addon cancel tearing the session down: the
  // session is not done until it returns, because the addon refuses a new
  // session while it runs, even after the response has failed.
  private _liveSession: {
    close: () => void;
    abandon: () => void;
    cancel: Promise<void> | null;
  } | null = null;

  constructor(
    ctx: DriverContext,
    files: ASRGgmlFiles,
    config: ParakeetEngineConfig,
  ) {
    this.ctx = ctx;
    this._files = { model: files.model };
    this.params = config.parakeetConfig || {};
  }

  validateConfig(params: ParakeetConfig = this.params): void {
    validateParakeetBackend(params.backend);
    validateSpeakerAttribution(params.speakerAttribution);
    if (params.speakerAttribution && params.streaming) {
      throw new QvacErrorAddonASRGgml({
        code: ERR_CODES_PARAKEET.INVALID_CONFIG,
        adds: "speakerAttribution uses batch run(), not streaming mode",
      });
    }
    for (const key of Object.keys(params)) {
      if (!PARAKEET_CONFIG_KEYS.includes(key)) {
        throw new QvacErrorAddonASRGgml({
          code: ERR_CODES_PARAKEET.INVALID_CONFIG,
          adds: `${key} is not a valid parameter for parakeetConfig`,
        });
      }
    }
  }

  normalizeAudio(input: AudioInput): NormalizedAudioStream {
    return normalizeAudioStream(input, "s16le");
  }

  async load(): Promise<void> {
    const configurationParams = this._buildConfigurationParams();
    this.ctx.logger.info(
      "Creating Parakeet addon with configuration:",
      configurationParams,
    );
    this.addon = this._createAddon(configurationParams);
    await this.addon.activate();
    this.ctx.logger.debug("Addon activated");
  }

  async unload(): Promise<void> {
    if (this.addon) await this.addon.destroyInstance();
  }

  async reload(newConfig: ASRGgmlReloadConfig = {}): Promise<void> {
    const overrides = newConfig as ParakeetReloadConfig;
    this.ctx.logger.debug("Reloading addon with new configuration", overrides);
    const nextParams = { ...this.params, ...overrides.parakeetConfig };
    this.validateConfig(nextParams);
    this.params = nextParams;
    const configurationParams = this._buildConfigurationParams();
    await this.cancelActive();
    if (this.ctx.job.active) {
      this.ctx.job.fail(new Error("Model was reloaded"));
    }
    const addon = this._requireAddon();
    await addon.reload(configurationParams);
    await addon.activate();
    this.ctx.logger.debug("Addon reloaded and activated successfully");
  }

  async cancelActive(jobId?: number): Promise<void> {
    const cancelling = this.ctx.job.active;
    this._cancelling = cancelling;
    const session = this._liveSession;
    session?.close();
    try {
      if (this.addon?.cancel) {
        const cancel = this.addon.cancel(jobId);
        if (session) session.cancel = cancel.catch(() => {});
        await cancel;
      }
    } finally {
      if (this._cancelling === cancelling) this._cancelling = null;
    }
    session?.abandon();
    if (this.ctx.job.active) this.ctx.job.fail(jobCancelled());
  }

  async status(): Promise<string> {
    if (!this.addon?.status) {
      throw new QvacErrorAddonASRGgml({
        code: ERR_CODES_PARAKEET.FAILED_TO_GET_STATUS,
        adds: "addon is not loaded",
      });
    }
    return await this.addon.status();
  }

  getBackendInfo(): BackendInfo | null {
    return this.addon?.getBackendInfo?.() ?? null;
  }

  run(
    audio: NormalizedAudioStream,
    options: ASRRunOptions = {},
  ): Promise<QvacResponse<ASRRunOutput>> {
    const { includeSpeakerProbabilities, ...other } = options ?? {};
    assertNoRunOptions(other, "parakeet");
    if (
      includeSpeakerProbabilities !== undefined &&
      typeof includeSpeakerProbabilities !== "boolean"
    ) {
      throw new QvacErrorAddonASRGgml({
        code: ERR_CODES_PARAKEET.INVALID_CONFIG,
        adds: "includeSpeakerProbabilities must be a boolean",
      });
    }
    // A replaced request (`exclusiveRun: false`) may have buffered audio
    // that never reached native; it must not ride along with this one.
    if (this.ctx.job.active) this.addon?.discardBufferedAudio();
    const response = this.ctx.job.start() as QvacResponse<ASRRunOutput>;
    void this._pumpBatchAudio(
      audio,
      response,
      includeSpeakerProbabilities,
    ).catch((error: unknown) => {
      this._abandonBatch(response, error);
    });
    return Promise.resolve(response);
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
    this.addon?.discardBufferedAudio();
    this.ctx.job.fail(asError(error));
  }

  async createStreamingSession(
    audio: NormalizedAudioStream,
    opts: ASRStreamingOptions = {},
  ): Promise<StreamingSession> {
    if (this.params.speakerAttribution) {
      throw new QvacErrorAddonASRGgml({
        code: ERR_CODES_PARAKEET.INVALID_CONFIG,
        adds: "speakerAttribution uses batch run(), not runStreaming()",
      });
    }
    const streamingOpts = this._validateStreamingOptions(opts);
    const addon = this._requireAddon();
    this._assertNemotronChunkMs(
      this._effectiveStreamingChunkMs(streamingOpts.chunkMs),
    );
    const response = this.ctx.job.start() as QvacResponse<ASRStreamOutput>;
    let closing = false;
    const markClosing = (): void => {
      closing = true;
    };
    let abandon = (): void => {};
    const abandoned = new Promise<void>((resolve) => {
      abandon = resolve;
    });
    const liveSession: NonNullable<ParakeetDriver["_liveSession"]> = {
      close: markClosing,
      abandon,
      cancel: null,
    };
    this._liveSession = liveSession;

    try {
      await addon.startStreaming(streamingOpts);
    } catch (error) {
      if (this._liveSession === liveSession) this._liveSession = null;
      this.ctx.job.fail(asError(error));
      throw error;
    }

    const pumpDone = this._pumpStreamingAudio(
      audio,
      response,
      markClosing,
    ).catch(async (error: unknown) => {
      // A source that fails after its session was cancelled must not tear
      // down, or fail, a session opened since.
      if (!this._owns(response)) return;
      markClosing();
      if (this._cancelling === response) {
        this.ctx.job.fail(jobCancelled());
        return;
      }
      const teardown = this.addon?.endStreaming().catch(() => {});
      this.ctx.job.fail(asError(error));
      await teardown;
    });

    const responseDone = response.await();
    const done = Promise.race([
      Promise.allSettled([responseDone, pumpDone]).then(() => {}),
      abandoned,
    ])
      .then(() => liveSession.cancel)
      .then(() => {
        if (this._liveSession === liveSession) this._liveSession = null;
      });

    return {
      response,
      done,
      get closing(): boolean {
        return closing;
      },
    };
  }

  /**
   * The cadence the native session will run at, following its own fallback
   * rules: a run-level `chunkMs` of 0 is ignored (`applyStreamingOverrides`),
   * a load-time `streamingChunkMs` of 0 means the model default
   * (`resolveStreamingChunkMs`). `undefined` = the model default, which is
   * always a trained cadence.
   */
  _effectiveStreamingChunkMs(runChunkMs: number | undefined): number | undefined {
    if (runChunkMs !== undefined && runChunkMs > 0) return runChunkMs;
    const loadChunkMs = this.params.streamingChunkMs;
    if (loadChunkMs !== undefined && loadChunkMs > 0) return loadChunkMs;
    return undefined;
  }

  /**
   * Nemotron's cache-aware encoder only runs at its trained chunk cadences;
   * the engine rejects any other `chunkMs` when the session opens. Reject it
   * here first, before a response is started, so the run settles with a
   * configuration error instead of a failed session start.
   */
  _assertNemotronChunkMs(chunkMs: number | undefined): void {
    if (chunkMs === undefined) return;
    if (this.getBackendInfo()?.modelType !== "nemotron") return;
    if ((NEMOTRON_STREAMING_CHUNK_MS as readonly number[]).includes(chunkMs)) return;
    throw new QvacErrorAddonASRGgml({
      code: ERR_CODES_PARAKEET.INVALID_CONFIG,
      adds: `chunkMs ${chunkMs} is not supported by Nemotron streaming; use one of ${NEMOTRON_STREAMING_CHUNK_MS.join(", ")} ms`,
    });
  }

  _validateStreamingOptions(
    opts: ASRStreamingOptions,
  ): ParakeetStreamingRunConfig {
    for (const key of Object.keys(opts)) {
      if (!PARAKEET_STREAMING_OPT_KEYS.includes(key)) {
        throw new QvacErrorAddonASRGgml({
          code: ERR_CODES_PARAKEET.INVALID_CONFIG,
          adds: `${key} is not a valid parakeet streaming option`,
        });
      }
    }
    return opts as ParakeetStreamingRunConfig;
  }

  async _pumpBatchAudio(
    audio: NormalizedAudioStream,
    response: QvacResponse<ASRRunOutput>,
    includeSpeakerProbabilities?: boolean,
  ): Promise<void> {
    const addon = this._requireAddon();
    this.ctx.logger.debug("Start handling audio stream");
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
      await addon.append({ type: "audio", data: chunkBuffer(chunk) });
    }
    if (!this._owns(response)) return;
    this.ctx.logger.debug("Sending end-of-input signal");
    await addon.append({
      type: END_OF_INPUT,
      job:
        includeSpeakerProbabilities === undefined
          ? {}
          : { includeSpeakerProbabilities },
    });
  }

  async _pumpStreamingAudio(
    audio: NormalizedAudioStream,
    response: QvacResponse<ASRStreamOutput>,
    markClosing: () => void,
  ): Promise<void> {
    const addon = this._requireAddon();
    this.ctx.logger.debug("Start pumping audio into duplex streaming session");
    for await (const chunk of audio) {
      // A cancelled session's source must not feed, or end, the next one.
      if (!this._owns(response)) return;
      if (this._cancelling === response) {
        markClosing();
        this.ctx.job.fail(jobCancelled());
        return;
      }
      if (chunk.length === 0) continue;
      await addon.appendStreamingAudio(chunk);
    }
    markClosing();
    if (!this._owns(response)) return;
    if (this._cancelling === response) {
      this.ctx.job.fail(jobCancelled());
      return;
    }
    this.ctx.logger.debug(
      "Audio stream completed; closing duplex streaming session",
    );
    await addon.endStreaming();
  }

  _buildConfigurationParams(): ParakeetConfigurationParams {
    return {
      engineType: "parakeet",
      modelPath: this._files.model || "",
      maxThreads: this.params.maxThreads ?? 4,
      useGPU: this.params.useGPU === true,
      backend: this.params.backend,
      speakerAttribution: this.params.speakerAttribution,
      sampleRate: this.params.sampleRate || 16000,
      channels: this.params.channels || 1,
      captionEnabled: this.params.captionEnabled === true,
      timestampsEnabled: this.params.timestampsEnabled !== false,
      seed: this.params.seed ?? -1,
      language: this.params.language || "",
      streaming: this.params.streaming === true,
      streamingChunkMs: this.params.streamingChunkMs,
      streamingHistoryMs: this.params.streamingHistoryMs ?? 30000,
      streamingEmitPartials: this.params.streamingEmitPartials !== false,
      streamingEnergyVad: this.params.streamingEnergyVad === true,
      streamingEnergyVadThresholdDb: this.params.streamingEnergyVadThresholdDb,
      streamingEnergyVadWindowMs: this.params.streamingEnergyVadWindowMs,
      streamingEnergyVadHangoverMs: this.params.streamingEnergyVadHangoverMs,
      streamingSpeakerVad: this.params.streamingSpeakerVad === true,
      streamingLeftContextMs: this.params.streamingLeftContextMs ?? -1,
      streamingRightLookaheadMs: this.params.streamingRightLookaheadMs ?? -1,
      streamingSpkCacheEnable: this.params.streamingSpkCacheEnable !== false,
      streamingSpkCacheLen: this.params.streamingSpkCacheLen,
      streamingFifoLen: this.params.streamingFifoLen,
      streamingChunkLeftContextMs: this.params.streamingChunkLeftContextMs,
      streamingChunkRightContextMs: this.params.streamingChunkRightContextMs,
      streamingSpkCacheUpdatePeriod: this.params.streamingSpkCacheUpdatePeriod,
      diarizationThreshold: this.params.diarizationThreshold,
      diarizationMinSegmentMs: this.params.diarizationMinSegmentMs,
      prewarm: this.params.prewarm === true,
      prewarmAudioSeconds: this.params.prewarmAudioSeconds,
      longFormWindowFrames: this.params.longFormWindowFrames,
      longFormContextFrames: this.params.longFormContextFrames,
      cleanMode: this.params.cleanMode === true,
      backendsDir: this.params.backendsDir,
      openclCacheDir: this.params.openclCacheDir,
    };
  }

  _createAddon(
    configurationParams: ParakeetConfigurationParams,
  ): ParakeetInterface {
    this.ctx.logger.info(
      "Creating Parakeet interface with configuration:",
      configurationParams,
    );
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- native binding is resolved lazily from package prebuilds.
    const binding = require("../../binding.js") as ParakeetBinding;
    return new ParakeetInterface(
      binding,
      configurationParams,
      this._outputCallback.bind(this),
      this.ctx.logger.info.bind(this.ctx.logger),
    );
  }

  private _outputCallback(
    _addon: unknown,
    event: unknown,
    _jobId: number,
    data: unknown,
    error: unknown,
  ): void {
    if (event === "Error") {
      this.ctx.job.fail(asError(error));
      return;
    }
    if (event === "Output") {
      if (Array.isArray(data) && data.length === 0) return;
      // The segment payload passes through untouched; a typed endOfTurn
      // event is additionally synthesized when the (last) segment carries
      // the model's end-of-utterance flag (double-signal).
      this.ctx.job.output(data);
      const segment = lastSegmentOf(data);
      if (
        segment?.isEndOfTurn === true &&
        segment.eotConfidence === undefined
      ) {
        this.ctx.job.output({ type: "endOfTurn", source: "model-eou" });
      }
      return;
    }
    if (event === "VadState" || event === "EndOfTurn") {
      // The native payload is already VadEvent-shaped (energy detector or
      // Sortformer speaker activity).
      this.ctx.job.output(data);
      return;
    }
    if (event === "JobEnded") {
      if (this.ctx.enableStats) this.ctx.job.end(data);
      else this.ctx.job.end();
    }
  }

  private _requireAddon(): ParakeetInterface {
    if (!this.addon) {
      throw new Error("Parakeet addon is not loaded");
    }
    return this.addon;
  }
}
