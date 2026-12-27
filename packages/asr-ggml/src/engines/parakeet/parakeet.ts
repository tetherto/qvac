import {
  ERR_CODES as SHARED_ERR_CODES,
  ERR_CODES_PARAKEET as ERR_CODES,
  QvacErrorAddonASRGgml,
} from "../../lib/error";
import { END_OF_INPUT, MAX_BUFFERED_BYTES } from "../../lib/constants";
import { mergeFloat32Chunks, pcmS16ToFloat32 } from "../../lib/audio";
import type {
  BackendInfo,
  CoremlPrewarmResult,
  CoremlReport,
  CoremlStatus,
} from "../../lib/types";
import {
  validateCoremlPrewarmOptions,
  type ParakeetCoremlOptions,
  type ParakeetSpeakerAttributionConfig,
} from "./options";

export type { BackendInfo };

const state = Object.freeze({
  LOADING: "loading",
  LISTENING: "listening",
  PROCESSING: "processing",
  IDLE: "idle",
  PAUSED: "paused",
  STOPPED: "stopped",
});

type ParakeetState = (typeof state)[keyof typeof state];

export interface ParakeetConfigurationParams extends ParakeetCoremlOptions {
  /** Unified native `createInstance` dispatch key. */
  engineType?: string;
  modelPath?: string;
  maxThreads?: number;
  useGPU?: boolean;
  /** Native ggml backend selector. */
  backend?: string;
  speakerAttribution?: ParakeetSpeakerAttributionConfig;
  sampleRate?: number;
  channels?: number;
  captionEnabled?: boolean;
  timestampsEnabled?: boolean;
  seed?: number;
  /**
   * Indic CTC language id, Nemotron locale alias, or the full TranscribePsy
   * EU route (`"en"`, `"other"`, `"auto"`); empty selects auto.
   */
  language?: string;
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
  streamingHistoryMs?: number;
  streamingEmitPartials?: boolean;
  streamingEnergyVad?: boolean;
  streamingEnergyVadThresholdDb?: number;
  streamingEnergyVadWindowMs?: number;
  streamingEnergyVadHangoverMs?: number;
  streamingSpeakerVad?: boolean;
  streamingLeftContextMs?: number;
  streamingRightLookaheadMs?: number;
  streamingSpkCacheEnable?: boolean;
  streamingSpkCacheLen?: number;
  streamingFifoLen?: number;
  streamingChunkLeftContextMs?: number;
  streamingChunkRightContextMs?: number;
  streamingSpkCacheUpdatePeriod?: number;
  diarizationThreshold?: number;
  diarizationMinSegmentMs?: number;
  prewarm?: boolean;
  prewarmAudioSeconds?: number;
  longFormWindowFrames?: number;
  longFormContextFrames?: number;
  cleanMode?: boolean;
  /** @deprecated Ignored. Native backend discovery is automatic. */
  backendsDir?: string;
  openclCacheDir?: string;
}

/** Native Core ML report: the engines' JSON, parsed by the interface. */
interface NativeCoremlReport {
  model: string;
  speakerAttribution?: string;
}

export interface CoremlPrewarmOptions {
  /** Sidecars to request (default `"all"`). */
  scope?: "none" | "minimal" | "predicted" | "all";
  /** Settle only once every requested sidecar is ready or has failed. */
  wait?: boolean;
}

export interface StreamingConfig {
  chunkMs?: number;
  historyMs?: number;
  leftContextMs?: number;
  rightLookaheadMs?: number;
  emitPartials?: boolean;
  emitEnergyVad?: boolean;
  energyVadThresholdDb?: number;
  energyVadWindowMs?: number;
  energyVadHangoverMs?: number;
  emitSpeakerVad?: boolean;
  diarizationThreshold?: number;
  diarizationMinSegmentMs?: number;
  spkCacheEnable?: boolean;
  spkCacheLen?: number;
  fifoLen?: number;
  chunkLeftContextMs?: number;
  chunkRightContextMs?: number;
  spkCacheUpdatePeriod?: number;
}

export interface WeightData {
  filename: string;
  chunk: Uint8Array;
  completed: boolean;
  progress?: number;
  size?: number;
}

export type AudioInput =
  Float32Array | Int16Array | ArrayBuffer | ArrayBufferView;

export type AppendData =
  | { type: "audio"; data?: ArrayBufferLike }
  | { type: typeof END_OF_INPUT; job?: Record<string, unknown> };

export type ParakeetOutputCallback = (
  addon: unknown,
  event: unknown,
  jobId: number,
  data: unknown,
  error: unknown,
) => void;

export type ParakeetStateCallback = (
  addon: ParakeetInterface,
  newState: string,
) => void;

type NativeOutputCallback = (
  addon: unknown,
  event: unknown,
  data: unknown,
  error: unknown,
) => void;

interface StreamingTeardown {
  cleaned?: unknown;
  audioDurationMs?: unknown;
  totalSamples?: unknown;
}

export interface ParakeetBinding {
  createInstance(
    owner: ParakeetInterface,
    configurationParams: ParakeetConfigurationParams,
    outputCallback: NativeOutputCallback,
    stateCallback: ParakeetStateCallback | null,
  ): object;
  loadWeights(handle: object | null, weightsData: WeightData): Promise<boolean>;
  /** Parakeet loads on a worker thread and returns a Promise. */
  activate(handle: object | null): Promise<void> | void;
  getBackendInfo(handle: object): BackendInfo | null;
  getCoremlStatus(handle: object): NativeCoremlReport | null;
  coremlPrewarm(
    handle: object,
    options: CoremlPrewarmOptions,
  ): Promise<NativeCoremlReport>;
  runJob(
    handle: object | null,
    data: { type: "audio"; input: Float32Array } | Record<string, unknown>,
  ): boolean;
  cancel(handle: object | null): Promise<void>;
  destroyInstance(handle: object): void;
  startStreaming(handle: object | null, config: StreamingConfig): void;
  appendStreamingAudio(
    handle: object | null,
    data: { type: "audio"; input: Float32Array },
  ): boolean;
  endStreaming(handle: object | null): StreamingTeardown | undefined;
}

function nextSafeId(current: number): number {
  return current >= Number.MAX_SAFE_INTEGER ? 1 : current + 1;
}

function normalizeError(error: unknown): {
  message: string;
  cause: Error;
} {
  if (error instanceof Error) {
    return { message: error.message, cause: error };
  }
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message) {
      return { message, cause: new Error(message) };
    }
  }
  const message = typeof error === "string" ? error : "unknown error";
  return { message, cause: new Error(message) };
}

function createParakeetError(
  code: number,
  message: string,
  error?: unknown,
): QvacErrorAddonASRGgml {
  const cause = error === undefined ? undefined : normalizeError(error).cause;
  return new QvacErrorAddonASRGgml({ code, adds: message, cause });
}

function parseCoremlReport<T>(native: NativeCoremlReport): CoremlReport<T> {
  const report: CoremlReport<T> = { model: JSON.parse(native.model) as T };
  if (typeof native.speakerAttribution === "string") {
    report.speakerAttribution = JSON.parse(native.speakerAttribution) as T;
  }
  return report;
}

const STILL_LOADING = "the model is still loading; await load() first";

/**
 * Low-level interface between the Bare addon (C++) and the JavaScript runtime.
 * The model type is auto-detected from the loaded GGUF metadata.
 */
export class ParakeetInterface {
  private readonly _binding: ParakeetBinding;
  private readonly _outputCallback: ParakeetOutputCallback;
  private readonly _stateCallback: ParakeetStateCallback | null;
  private _handle: object | null;
  private _state: ParakeetState;
  private _nextJobId: number;
  private _activeJobId: number | null;
  private _onCancelComplete: (() => void) | null;
  private _onStreamEndComplete: (() => void) | null;
  private _endStreamingInFlight: Promise<void> | null;
  private _bufferedAudio: Float32Array[];
  private _bufferedBytes: number;
  private _config: ParakeetConfigurationParams;
  /** The native handle whose activate() is still running, if any. */
  private _activatingHandle: object | null;
  /** coremlPrewarm() calls still running; teardown waits for them. */
  private _pendingPrewarms: Set<Promise<NativeCoremlReport>>;

  constructor(
    binding: ParakeetBinding,
    configurationParams: ParakeetConfigurationParams,
    outputCallback: ParakeetOutputCallback,
    stateCallback: ParakeetStateCallback | null = null,
  ) {
    this._binding = binding;
    this._outputCallback = outputCallback;
    this._stateCallback = stateCallback;
    this._handle = null;
    this._state = state.LOADING;
    this._nextJobId = 1;
    this._activeJobId = null;
    this._onCancelComplete = null;
    this._onStreamEndComplete = null;
    this._endStreamingInFlight = null;
    this._bufferedAudio = [];
    this._bufferedBytes = 0;
    this._activatingHandle = null;
    this._pendingPrewarms = new Set();

    this._config = { ...configurationParams };
    this._createNativeInstance(this._config);
  }

  private _setState(newState: ParakeetState): void {
    this._state = newState;
    if (this._stateCallback) {
      this._stateCallback(this, newState);
    }
  }

  private _createNativeInstance(
    configurationParams: ParakeetConfigurationParams,
  ): void {
    this._config = configurationParams;
    this._activeJobId = null;
    this._onCancelComplete = null;
    this._resolveStreamEndWaiter();
    this._bufferedAudio = [];
    this._bufferedBytes = 0;
    this._handle = this._binding.createInstance(
      this,
      this._config,
      this._addonOutputCallback.bind(this),
      this._stateCallback,
    );
  }

  private _looksLikeVadEvent(data: unknown): boolean {
    return (
      data !== null &&
      typeof data === "object" &&
      (data as { type?: unknown }).type === "vad"
    );
  }

  private _looksLikeStats(data: unknown): boolean {
    return (
      data !== null &&
      typeof data === "object" &&
      ("totalTime" in data ||
        "audioDurationMs" in data ||
        "totalSamples" in data)
    );
  }

  private _looksLikeTranscript(data: unknown): boolean {
    return (
      Array.isArray(data) ||
      (data !== null &&
        typeof data === "object" &&
        "text" in data &&
        typeof data.text === "string")
    );
  }

  private _mapAddonEvent(
    event: unknown,
    data: unknown,
    isError: boolean,
  ): unknown {
    const eventStr = typeof event === "string" ? event : String(event);
    if (
      eventStr === "Error" ||
      eventStr === "JobEnded" ||
      eventStr === "Output"
    ) {
      return eventStr;
    }
    if (isError || eventStr.includes("Error")) return "Error";
    if (
      data !== null &&
      typeof data === "object" &&
      (data as { type?: unknown }).type === "endOfTurn"
    )
      return "EndOfTurn";
    if (
      data !== null &&
      typeof data === "object" &&
      (data as { type?: unknown }).type === "progress"
    )
      return "Progress";
    if (this._looksLikeVadEvent(data)) return "VadState";
    if (eventStr.includes("RuntimeStats")) return "JobEnded";
    if (eventStr.includes("Output")) return "Output";
    if (this._looksLikeStats(data)) return "JobEnded";
    if (this._looksLikeTranscript(data)) return "Output";
    return event;
  }

  private _resolvePendingCancel(): boolean {
    if (!this._onCancelComplete) return false;
    const resolve = this._onCancelComplete;
    this._onCancelComplete = null;
    resolve();
    return true;
  }

  private _resolveStreamEndWaiter(): void {
    this._endStreamingInFlight = null;
    if (!this._onStreamEndComplete) return;
    const resolve = this._onStreamEndComplete;
    this._onStreamEndComplete = null;
    resolve();
  }

  private _addonOutputCallback(
    addon: unknown,
    event: unknown,
    data: unknown,
    error: unknown,
  ): void {
    const isError = typeof error === "string" && error.length > 0;
    const mappedEvent = this._mapAddonEvent(event, data, isError);
    const isTerminal = mappedEvent === "Error" || mappedEvent === "JobEnded";
    const jobId = this._activeJobId;

    if (jobId === null) {
      if (isTerminal) {
        this._resolvePendingCancel();
        this._resolveStreamEndWaiter();
      }
      return;
    }
    if (isTerminal && this._resolvePendingCancel()) {
      this._resolveStreamEndWaiter();
      return;
    }
    if (mappedEvent === "Output") this._setState(state.PROCESSING);

    this._outputCallback(
      addon,
      mappedEvent,
      jobId,
      data,
      isError ? error : null,
    );

    if (isTerminal) {
      this._activeJobId = null;
      this._setState(state.LISTENING);
      this._resolveStreamEndWaiter();
    }
  }

  private _emitSyntheticError(jobId: number, error: string): void {
    this._outputCallback(this, "Error", jobId, undefined, error);
  }

  async loadWeights(weightsData: WeightData): Promise<boolean> {
    try {
      return await this._binding.loadWeights(this._handle, weightsData);
    } catch (error) {
      const normalized = normalizeError(error);
      throw createParakeetError(
        ERR_CODES.FAILED_TO_LOAD_WEIGHTS,
        normalized.message,
        error,
      );
    }
  }

  /**
   * Loads the model. The native engine is built on a worker thread, so the
   * JS event loop keeps running; jobs and streaming sessions are refused
   * until it settles. Rejects when the load fails, or when `destroyInstance()`
   * or `reload()` replaced the instance before the load finished.
   */
  async activate(): Promise<void> {
    const handle = this._handle;
    this._activatingHandle = handle;
    try {
      await this._binding.activate(handle);
    } catch (error) {
      const normalized = normalizeError(error);
      throw createParakeetError(
        ERR_CODES.FAILED_TO_ACTIVATE,
        normalized.message,
        error,
      );
    } finally {
      if (this._activatingHandle === handle) this._activatingHandle = null;
    }
    if (this._handle !== handle) {
      throw createParakeetError(
        ERR_CODES.FAILED_TO_ACTIVATE,
        "the instance was destroyed while the model was loading",
      );
    }
    this._setState(state.LISTENING);
  }

  /**
   * Throws while `activate()` runs, so a batch `run()` is refused before it
   * starts a response or reads any audio.
   */
  assertNotLoading(): void {
    if (this._activatingHandle !== null) {
      throw createParakeetError(ERR_CODES.FAILED_TO_APPEND, STILL_LOADING);
    }
  }

  getBackendInfo(): BackendInfo | null {
    if (this._handle === null) return null;
    return this._binding.getBackendInfo(this._handle);
  }

  /**
   * The engines' Core ML status, or `null` before the model has loaded
   * (including while `activate()` runs) and after it is destroyed.
   */
  getCoremlStatus(): CoremlReport<CoremlStatus> | null {
    if (this._handle === null) return null;
    const native = this._binding.getCoremlStatus(this._handle);
    return native ? parseCoremlReport<CoremlStatus>(native) : null;
  }

  /**
   * Requests Core ML sidecars as a prewarm group on a worker thread and
   * resolves with each engine's group result. Rejects with `INVALID_CONFIG`
   * for unknown options, and with `FAILED_TO_GET_STATUS` when the model is
   * not loaded, `destroyInstance()` or `reload()` stopped it, or the native
   * request fails.
   */
  async coremlPrewarm(
    options: CoremlPrewarmOptions = {},
  ): Promise<CoremlReport<CoremlPrewarmResult>> {
    validateCoremlPrewarmOptions(options);
    if (this._handle === null || this._activatingHandle !== null) {
      throw createParakeetError(
        ERR_CODES.FAILED_TO_GET_STATUS,
        this._handle === null ? "the model is not loaded" : STILL_LOADING,
      );
    }
    let native: NativeCoremlReport;
    let pending: Promise<NativeCoremlReport> | null = null;
    try {
      pending = this._binding.coremlPrewarm(this._handle, options);
      this._pendingPrewarms.add(pending);
      native = await pending;
    } catch (error) {
      const normalized = normalizeError(error);
      throw createParakeetError(
        ERR_CODES.FAILED_TO_GET_STATUS,
        normalized.message,
        error,
      );
    } finally {
      if (pending !== null) this._pendingPrewarms.delete(pending);
    }
    return parseCoremlReport<CoremlPrewarmResult>(native);
  }

  /**
   * Drops audio buffered for a job that never reached native, because its
   * source failed before end-of-input. Unlike `cancel()`, it emits nothing:
   * the caller fails the request with the source's own error.
   */
  discardBufferedAudio(): void {
    this._bufferedAudio = [];
    this._bufferedBytes = 0;
  }

  append(data: AppendData): Promise<number> {
    try {
      if (data?.type === END_OF_INPUT) {
        return Promise.resolve(this._submitBufferedJob(data.job));
      }
      if (data?.type === "audio") {
        return Promise.resolve(this._bufferAudioChunk(data.data));
      }
      const inputType = (data as { type?: unknown } | null)?.type;
      throw new Error(`Unknown append input type: ${String(inputType)}`);
    } catch (error) {
      const normalized = normalizeError(error);
      return Promise.reject(
        createParakeetError(
          ERR_CODES.FAILED_TO_APPEND,
          normalized.message,
          error,
        ),
      );
    }
  }

  private _submitBufferedJob(job: Record<string, unknown> = {}): number {
    if (this._activatingHandle !== null) throw new Error(STILL_LOADING);
    const currentJobId = this._nextJobId;
    const input = this._concatBufferedAudio();
    const previousState = this._state;
    let accepted = false;
    try {
      accepted = this._binding.runJob(this._handle, {
        ...job,
        type: "audio",
        input,
      });
    } catch (error) {
      this._setState(previousState);
      throw error;
    }
    if (!accepted) {
      this._setState(previousState);
      throw new Error(
        "Cannot set new job: a job is already set or being processed",
      );
    }

    this._activeJobId = currentJobId;
    this._nextJobId = nextSafeId(this._nextJobId);
    this._bufferedAudio = [];
    this._bufferedBytes = 0;
    this._setState(state.PROCESSING);
    return currentJobId;
  }

  private _bufferAudioChunk(rawData: ArrayBufferLike | undefined): number {
    const normalized = this._normalizeAudioInput(rawData);
    if (this._bufferedBytes + normalized.byteLength > MAX_BUFFERED_BYTES) {
      throw createParakeetError(
        ERR_CODES.BUFFER_LIMIT_EXCEEDED,
        MAX_BUFFERED_BYTES + " bytes",
      );
    }
    this._bufferedAudio.push(normalized);
    this._bufferedBytes += normalized.byteLength;
    return this._nextJobId;
  }

  status(): Promise<string> {
    try {
      return Promise.resolve(this._state);
    } catch (error) {
      const normalized = normalizeError(error);
      return Promise.reject(
        createParakeetError(
          ERR_CODES.FAILED_TO_GET_STATUS,
          normalized.message,
          error,
        ),
      );
    }
  }

  pause(): Promise<void> {
    try {
      this._setState(state.PAUSED);
      return Promise.resolve();
    } catch (error) {
      const normalized = normalizeError(error);
      return Promise.reject(
        createParakeetError(
          ERR_CODES.FAILED_TO_PAUSE,
          normalized.message,
          error,
        ),
      );
    }
  }

  async stop(): Promise<void> {
    try {
      this._bufferedAudio = [];
      this._bufferedBytes = 0;
      if (this._activeJobId !== null) {
        const cancelComplete = new Promise<void>((resolve) => {
          this._onCancelComplete = resolve;
        });
        this._activeJobId = null;
        await this._binding.cancel(this._handle);
        await cancelComplete;
      }
      this._setState(state.STOPPED);
    } catch (error) {
      const normalized = normalizeError(error);
      throw createParakeetError(
        ERR_CODES.FAILED_TO_RESET,
        normalized.message,
        error,
      );
    }
  }

  async cancel(jobId?: number): Promise<void> {
    try {
      const pendingJobId =
        this._bufferedAudio.length > 0 ? this._nextJobId : null;
      const targetJobId = jobId ?? this._activeJobId ?? pendingJobId;

      if (targetJobId === null) {
        this._bufferedAudio = [];
        this._bufferedBytes = 0;
        this._setState(state.LISTENING);
        return;
      }

      if (this._activeJobId === targetJobId) {
        const cancelComplete = new Promise<void>((resolve) => {
          this._onCancelComplete = resolve;
        });
        await this._binding.cancel(this._handle);
        await cancelComplete;
        this._bufferedAudio = [];
        this._bufferedBytes = 0;
        this._activeJobId = null;
        this._setState(state.LISTENING);
        return;
      }

      if (this._activeJobId === null && pendingJobId === targetJobId) {
        this._bufferedAudio = [];
        this._bufferedBytes = 0;
        this._setState(state.LISTENING);
        this._emitSyntheticError(targetJobId, "Job cancelled");
      }
    } catch (error) {
      const normalized = normalizeError(error);
      throw createParakeetError(
        ERR_CODES.FAILED_TO_CANCEL,
        normalized.message,
        error,
      );
    }
  }

  async reload(
    configurationParams: ParakeetConfigurationParams,
  ): Promise<void> {
    try {
      await this.cancel();
      await this.destroyInstance();
      this._createNativeInstance(configurationParams);
      this._setState(state.LOADING);
    } catch (error) {
      const normalized = normalizeError(error);
      throw createParakeetError(
        ERR_CODES.FAILED_TO_RESET,
        normalized.message,
        error,
      );
    }
  }

  unloadWeights(): Promise<never> {
    return Promise.reject(
      createParakeetError(
        ERR_CODES.FAILED_TO_RESET,
        "unloadWeights is not supported by this package. Use unload() or destroyInstance().",
      ),
    );
  }

  async load(configurationParams: ParakeetConfigurationParams): Promise<void> {
    try {
      await this.destroyInstance();
      this._createNativeInstance(configurationParams);
      this._setState(state.LOADING);
    } catch (error) {
      const normalized = normalizeError(error);
      throw createParakeetError(
        ERR_CODES.FAILED_TO_RESET,
        normalized.message,
        error,
      );
    }
  }

  async unload(): Promise<void> {
    await this.destroyInstance();
  }

  async destroyInstance(): Promise<void> {
    try {
      if (this._handle === null) return;
      if (this._activeJobId !== null) {
        try {
          await this._binding.cancel(this._handle);
        } catch {}
      }
      this._binding.destroyInstance(this._handle);
      this._handle = null;
      this._activeJobId = null;
      this._resolveStreamEndWaiter();
      this._bufferedAudio = [];
      this._bufferedBytes = 0;
      this._setState(state.IDLE);
      // The native destroy stops a waiting prewarm, but its worker owns the
      // model until it returns: teardown ends once the model is released.
      await Promise.allSettled(this._pendingPrewarms);
    } catch (error) {
      const normalized = normalizeError(error);
      throw createParakeetError(
        ERR_CODES.FAILED_TO_DESTROY,
        normalized.message,
        error,
      );
    }
  }

  runJob(data: Record<string, unknown>): Promise<boolean> {
    const currentJobId = this._nextJobId;
    const previousJobId = this._activeJobId;
    const previousState = this._state;
    try {
      if (this._activatingHandle !== null) throw new Error(STILL_LOADING);
      const accepted = this._binding.runJob(this._handle, data);
      if (!accepted) {
        this._activeJobId = previousJobId;
        this._setState(previousState);
        return Promise.resolve(false);
      }
      this._activeJobId = currentJobId;
      this._nextJobId = nextSafeId(this._nextJobId);
      this._setState(state.PROCESSING);
      return Promise.resolve(accepted);
    } catch (error) {
      this._activeJobId = previousJobId;
      this._setState(previousState);
      const normalized = normalizeError(error);
      return Promise.reject(
        createParakeetError(
          ERR_CODES.FAILED_TO_APPEND,
          normalized.message,
          error,
        ),
      );
    }
  }

  startStreaming(config: StreamingConfig = {}): Promise<number> {
    try {
      if (this._activatingHandle !== null) throw new Error(STILL_LOADING);
      if (this._activeJobId !== null) {
        throw new Error(
          "Cannot start streaming: a job is already active. Call cancel() first.",
        );
      }
      const currentJobId = this._nextJobId;
      this._activeJobId = currentJobId;
      this._nextJobId = nextSafeId(this._nextJobId);
      try {
        this._binding.startStreaming(this._handle, config);
      } catch (error) {
        this._activeJobId = null;
        throw error;
      }
      this._setState(state.PROCESSING);
      return Promise.resolve(currentJobId);
    } catch (error) {
      const normalized = normalizeError(error);
      // New in 0.11.x with no historical parakeet number, so it carries the
      // shared code (6012): one number per name across both engines.
      return Promise.reject(
        createParakeetError(
          SHARED_ERR_CODES.FAILED_TO_START_STREAMING,
          normalized.message,
          error,
        ),
      );
    }
  }

  appendStreamingAudio(data: AudioInput): Promise<boolean> {
    try {
      if (this._activeJobId === null) {
        throw new Error(
          "No active streaming session; call startStreaming() first.",
        );
      }
      const samples = this._normalizeAudioInput(data);
      return Promise.resolve(
        this._binding.appendStreamingAudio(this._handle, {
          type: "audio",
          input: samples,
        }),
      );
    } catch (error) {
      const normalized = normalizeError(error);
      return Promise.reject(
        createParakeetError(
          ERR_CODES.FAILED_TO_APPEND,
          normalized.message,
          error,
        ),
      );
    }
  }

  endStreaming(): Promise<void> {
    try {
      // A second endStreaming() while the first is still waiting for the
      // queued terminal event must join it, not fall through to the
      // synthetic path — that would clear the job before the drained
      // outputs are delivered and discard them.
      if (this._endStreamingInFlight) return this._endStreamingInFlight;
      if (this._activeJobId === null) return Promise.resolve();
      const jobId = this._activeJobId;
      // The native endStreaming drains the backlog and queues a terminal
      // RuntimeStats behind it; delivery is asynchronous, so the job must
      // stay active until that terminal event arrives.
      const teardown = this._binding.endStreaming(this._handle) || {};
      if (teardown.cleaned) {
        this._endStreamingInFlight = new Promise((resolve) => {
          this._onStreamEndComplete = resolve;
        });
        return this._endStreamingInFlight;
      }
      // No native session existed: the queue carries no terminal event,
      // so synthesise the JobEnded to resolve the response chain.
      this._activeJobId = null;
      this._setState(state.LISTENING);
      this._outputCallback(
        this,
        "JobEnded",
        jobId,
        {
          totalTime: 0,
          audioDurationMs:
            typeof teardown.audioDurationMs === "number"
              ? teardown.audioDurationMs
              : 0,
          totalSamples:
            typeof teardown.totalSamples === "number"
              ? teardown.totalSamples
              : 0,
        },
        null,
      );
      return Promise.resolve();
    } catch (error) {
      this._onStreamEndComplete = null;
      this._endStreamingInFlight = null;
      const normalized = normalizeError(error);
      return Promise.reject(
        createParakeetError(
          ERR_CODES.FAILED_TO_RESET,
          normalized.message,
          error,
        ),
      );
    }
  }

  async cancelStreaming(): Promise<void> {
    return this.cancel();
  }

  private _normalizeAudioInput(
    data: AudioInput | ArrayBufferLike | undefined,
  ): Float32Array {
    if (!data) throw new Error("Audio input is required");
    if (data instanceof Float32Array) return data;
    if (ArrayBuffer.isView(data)) {
      if (data instanceof Int16Array) return pcmS16ToFloat32(data);
      return new Float32Array(
        data.buffer,
        data.byteOffset,
        Math.floor(data.byteLength / 4),
      );
    }
    if (data instanceof ArrayBuffer) return new Float32Array(data);
    throw new Error("Unsupported audio input format");
  }

  private _concatBufferedAudio(): Float32Array {
    if (this._bufferedAudio.length === 0) return new Float32Array(0);
    if (this._bufferedAudio.length === 1) return this._bufferedAudio[0];
    return mergeFloat32Chunks(this._bufferedAudio);
  }
}
