/* eslint-disable @typescript-eslint/no-require-imports -- Bare modules and @qvac/logging expose CommonJS export shapes. */
import bareOs = require("bare-os");
import loggingModule = require("@qvac/logging");
import type QvacLoggerType from "@qvac/logging";
import type { LoggerInterface } from "@qvac/logging";
// Published logging releases expose a CJS constructor; the workspace exposes
// an ESM default. Bare require(ESM) returns a namespace without __esModule.
const loggingExport = loggingModule as
  | typeof QvacLoggerType
  | { default: typeof QvacLoggerType };
const QvacLogger = typeof loggingExport === "function" ? loggingExport : loggingExport.default;
/* eslint-enable @typescript-eslint/no-require-imports */
import {
  createJobHandler,
  getApiDefinition as inferGetApiDefinition,
  type JobHandler,
  QvacResponse,
} from "@qvac/infer-base";

import {
  TTSInterface,
  type TTSBinding,
  type TTSJobData,
  type TTSConfigurationParams,
  type TTSOutputCallback,
} from "./tts";
import { AddonEventRouter } from "./lib/addonEvents";
import {
  assertCoremlPrewarmArgs,
  assertNoPerCallCoreml,
  parseCoremlJson,
  type CoremlPrewarmResult,
  type CoremlPrewarmScope,
  type CoremlStatus,
} from "./lib/coreml";
import * as errorModule from "./lib/error";
import type * as Fit from "./lib/fit";
import { assessFit as assessFitImpl } from "./lib/fit";
import { accumulateTextStream } from "./lib/textStreamAccumulator";
import {
  ENGINE_AUDIO8,
  ENGINE_CHATTERBOX,
  ENGINE_COSYVOICE3,
  ENGINE_MOSS,
  ENGINE_MOSS_SFX,
  ENGINE_MOSS_SPEECH,
  ENGINE_PARLER,
  ENGINE_POCKET,
  ENGINE_QWEN3_TTS,
  ENGINE_SUPERTONIC,
  type EngineType,
} from "./lib/engineIds";
import { buildNativeParams } from "./lib/engineParams";
import type { EngineSetup } from "./lib/engineSetup";
import { pickAudio8VoiceFields } from "./lib/engines/audio8";
import {
  assertNoPerCallParlerCoreml,
  pickParlerDescFields,
  type ParlerJobSource,
} from "./lib/engines/parler";
import {
  ExclusiveResponseQueue,
  type SettlingResponse,
} from "./lib/exclusiveQueue";
import { resolveJobFields, type JobFields } from "./lib/jobFields";
import { NativeJobTracker } from "./lib/nativeJobs";
import { PocketLifecycle } from "./lib/pocketLifecycle";
import { prepareReload } from "./lib/reload";
import {
  normalizeError,
  normalizeTextStream,
  requireStreamOutputText,
  resolveRunStreamingOptions,
  SentenceStreamer,
  splitSentenceChunks,
  type SentenceStreamResponse,
} from "./lib/sentenceStream";
import {
  resolveDefaultLazySessionLoading,
  resolveEngineSetup,
} from "./lib/setup";
import { assertSentenceStreamingAllowed } from "./lib/streamingSupport";
import type * as PublicTypes from "./lib/types";
import { toVoiceControlsCatalog } from "./lib/voiceControls";
import type {
  InferenceState,
  RunStreamingOptions,
  SentenceStreamChunkMeta,
  SentenceStreamOptions,
  TextStreamInput,
  TTSGgmlOptions,
  TTSOutputChunk,
  TTSRunInput,
  VoiceControlsCatalog,
} from "./lib/types";

const { platform } = bareOs;
const { ERR_CODES, QvacErrorAddonTTSGgml } = errorModule;

/**
 * GGML-backed TTS via the `tts-cpp` library. Wraps the chatterbox,
 * supertonic, parler, cosyvoice3, audio8, moss, pocket and qwen3-tts engines
 * behind a single engine-agnostic JavaScript surface. Engine type is auto-detected from
 * `files` or selected explicitly with `engine`.
 *
 * Owns a persistent native engine: model weights and voice-conditioning
 * tensors are loaded once by `load()` and reused by `run()`, `runStream()`,
 * and `runStreaming()`.
 */
class TTSGgml {
  static readonly inferenceManagerConfig = {
    noAdditionalDownload: true,
  };
  static readonly ENGINE_CHATTERBOX = ENGINE_CHATTERBOX;
  static readonly ENGINE_SUPERTONIC = ENGINE_SUPERTONIC;
  static readonly ENGINE_COSYVOICE3 = ENGINE_COSYVOICE3;
  static readonly ENGINE_PARLER = ENGINE_PARLER;
  static readonly ENGINE_AUDIO8 = ENGINE_AUDIO8;
  static readonly ENGINE_MOSS = ENGINE_MOSS;
  static readonly ENGINE_MOSS_SFX = ENGINE_MOSS_SFX;
  static readonly ENGINE_MOSS_SPEECH = ENGINE_MOSS_SPEECH;
  static readonly ENGINE_POCKET = ENGINE_POCKET;
  static readonly ENGINE_QWEN3_TTS = ENGINE_QWEN3_TTS;

  opts: object;
  exclusiveRun: boolean;
  logger: object;
  state: InferenceState;
  addon: unknown;

  private readonly _job: JobHandler;
  /** The one slot every synthesis entry point takes under `exclusiveRun`. */
  private readonly _exclusive = new ExclusiveResponseQueue(() =>
    this._nativeIdle(),
  );
  /** The native cancel the last abort started; the exclusive slot waits for it. */
  /**
   * An abort's native cancel and the cancelled job's last report, or null.
   * The cancel stops whatever native job is running and the late report goes
   * to whichever response is active, so until both are done nothing is
   * dispatched and native reports are not routed.
   */
  private _abortSettling: Promise<void> | null = null;
  /** The last non-Pocket reload; the next one starts after it has settled. */
  private _reloading: Promise<void> = Promise.resolve();
  private readonly _nativeJobs = new NativeJobTracker();
  /** Everything resolved from the constructor options; reload rewrites parts of it. */
  private readonly _setup: EngineSetup;
  private readonly _sentenceStream: SentenceStreamer;
  private readonly _events: AddonEventRouter;
  /** The Pocket execution rules, or null for every other engine. */
  private readonly _pocket: PocketLifecycle | null;
  private _lazySessionLoading: boolean;

  constructor(options: TTSGgmlOptions = {}) {
    this.opts = options.opts || {};
    this.exclusiveRun = !!options.exclusiveRun;
    this.logger = new QvacLogger(
      options.logger as LoggerInterface | undefined,
    );
    this.state = {
      configLoaded: false,
      weightsLoaded: false,
      destroyed: false,
    };
    this.addon = null;
    this._job = createJobHandler({
      cancel: () =>
        this._pocket ? this.cancel() : this._optionalAddon()?.cancel(),
    });
    this._lazySessionLoading = resolveDefaultLazySessionLoading(
      options.lazySessionLoading,
    );
    this._setup = resolveEngineSetup(options);
    this._sentenceStream = new SentenceStreamer({
      startJob: (signal) => this._startJob(signal) as SentenceStreamResponse,
      dispatchJob: (job, cancelled) => this._dispatchJob(job, cancelled),
      endJob: (stats) => this._events.endJob(stats),
      failJob: (error) => this._job.fail(error),
      // Audio8, MOSS and Qwen3-TTS report `tokensPerSecond` as codec frames
      // per second, so the streaming aggregate counts frames too rather than
      // characters.
      countsFrames: () =>
        this._setup.engineType === ENGINE_AUDIO8 ||
        this._setup.engineType === ENGINE_MOSS ||
        this._setup.engineType === ENGINE_QWEN3_TTS,
    });
    this._events = new AddonEventRouter({
      job: this._job,
      stream: this._sentenceStream,
      logger: () => this._getLogger(),
      reportStats: () => !!(this.opts as { stats?: boolean }).stats,
    });
    this._pocket =
      this._setup.engineType === ENGINE_POCKET
        ? new PocketLifecycle({
            setup: this._setup,
            state: this.state,
            logger: () => this._getLogger(),
            optionalAddon: () => this._optionalAddon(),
            setAddon: (addon) => {
              this.addon = addon;
            },
            createAddon: (params) => this._spawnAddon(params),
            unloadModel: () => this._unloadModel(),
            activeJob: () => this._job.active,
            failStream: (reason) => this._sentenceStream.fail(reason),
          })
        : null;
  }

  getEngineType(): EngineType {
    return this._setup.engineType;
  }

  getApiDefinition(): string {
    const api = inferGetApiDefinition();
    this._getLogger().debug(
      `Using API definition: ${api} for platform: ${platform()}`,
    );
    return api;
  }

  getState(): InferenceState {
    return this.state;
  }

  async load(..._args: unknown[]): Promise<void> {
    void _args;
    return this._withPocketLifecycle(() => this._loadModel());
  }

  private async _loadModel(): Promise<void> {
    if (this.state.destroyed) {
      throw new QvacErrorAddonTTSGgml({
        code: ERR_CODES.FAILED_TO_LOAD,
        adds: "instance was destroyed",
      });
    }
    if (this.state.configLoaded || this.state.weightsLoaded) {
      this._getLogger().info(
        "Reload requested - unloading existing model first",
      );
      await this._unloadModel();
    }
    await this._load();
    this.state.configLoaded = true;
    this.state.weightsLoaded = true;
  }

  /**
   * Run text-to-speech. With `{ streamOutput: true }`, splits `input` into
   * chunks and emits PCM through `response.onUpdate` for each chunk.
   */
  async run(
    input: TTSRunInput & { streamOutput: true },
  ): Promise<
    QvacResponse<TTSOutputChunk & SentenceStreamChunkMeta>
  >;
  async run(input: TTSRunInput): Promise<QvacResponse<TTSOutputChunk>>;
  async run(
    input: TTSRunInput,
  ): Promise<
    QvacResponse<TTSOutputChunk & SentenceStreamChunkMeta>
  > {
    // Only Pocket waits here, so the other engines queue in call order.
    if (this._pocket) await this._pocket.waitCancel();
    this._pocket?.checkReload();
    if (input?.streamOutput === true && this._setup.engineType !== ENGINE_POCKET) {
      assertSentenceStreamingAllowed(this._setup, "run with streamOutput");
      const text = requireStreamOutputText(input.input);
      const jobFields = resolveJobFields(this._setup, input, "run");
      const { locale, maxChunkScalars, signal } = input;
      return this._startExclusive(() =>
        this._runStreamOrchestrator(
          text,
          { locale, maxChunkScalars, signal },
          jobFields,
        ),
      );
    }
    return this._startExclusive(() => this._runInternal(input));
  }

  /**
   * Chunked streaming synthesis. Equivalent to
   * `run({ input: text, streamOutput: true, ...options })`.
   */
  async runStream(
    text: string,
    options: SentenceStreamOptions = {},
  ): Promise<
    QvacResponse<TTSOutputChunk & SentenceStreamChunkMeta>
  > {
    // Only Pocket waits here, so the other engines queue in call order.
    if (this._pocket) await this._pocket.waitCancel();
    this._pocket?.checkReload();
    const normalized =
      options == null || typeof options !== "object" ? {} : options;
    assertNoPerCallParlerCoreml(normalized, "runStream");
    assertNoPerCallCoreml(normalized, "runStream");
    if (this._setup.engineType === ENGINE_POCKET) {
      return this._startExclusive(() =>
        this._runStreamOrchestrator(
          text,
          normalized,
          resolveJobFields(this._setup, normalized, "runStream"),
        ),
      );
    }
    // The Parler and Audio8 pickers below turn a non-string into a string,
    // so Qwen3-TTS checks the caller's own values first, as run() does.
    if (this._setup.engineType === ENGINE_QWEN3_TTS) {
      resolveJobFields(this._setup, normalized, "runStream");
    }
    return this.run({
      input: text,
      streamOutput: true,
      locale: normalized.locale,
      maxChunkScalars: normalized.maxChunkScalars,
      signal: normalized.signal,
      ...((pickParlerDescFields(normalized) ?? {}) as ParlerJobSource),
      ...(pickAudio8VoiceFields(normalized) ?? {}),
      ...(normalized.instruct === undefined
        ? {}
        : { instruct: normalized.instruct }),
    });
  }

  /**
   * Streaming text in and streaming audio out. Each flushed string is one
   * native job and emits PCM through `response.onUpdate`.
   *
   * For `AsyncIterable` inputs, `accumulateSentences` defaults to `true` so
   * small streamed fragments are coalesced.
   */
  async runStreaming(
    textStream: TextStreamInput,
    options: RunStreamingOptions = {},
  ): Promise<
    QvacResponse<TTSOutputChunk & SentenceStreamChunkMeta>
  > {
    // Only Pocket waits here, so the other engines queue in call order.
    if (this._pocket) await this._pocket.waitCancel();
    this._pocket?.checkReload();
    assertSentenceStreamingAllowed(this._setup, "runStreaming");
    const jobFields = resolveJobFields(this._setup, options, "runStreaming");
    const streamOptions = resolveRunStreamingOptions(textStream, options);
    let normalized = normalizeTextStream(textStream);
    if (streamOptions.accumulateSentences) {
      normalized = accumulateTextStream(normalized, {
        sentenceDelimiterPreset:
          streamOptions.sentenceDelimiterPreset,
        maxBufferScalars: streamOptions.maxBufferScalars,
        flushAfterMs: streamOptions.flushAfterMs,
        sentenceDelimiter: streamOptions.sentenceDelimiter,
        language: this._setup.config.language,
        // An abort stops the accumulator from pulling and buffering the source.
        signal: options?.signal,
      });
    }
    return this._startExclusive(() => {
      this._pocket?.checkRequest();
      return this._sentenceStream.streamText(
        normalized,
        jobFields,
        options?.signal,
      );
    });
  }

  /**
   * Starts a request. Under `exclusiveRun` it waits for the slot and keeps it
   * until its response settles; otherwise it starts at once.
   */
  private async _startExclusive<T extends SettlingResponse>(
    start: () => T | Promise<T>,
  ): Promise<T> {
    if (!this.exclusiveRun) return start();
    return this._exclusive.enqueue(start);
  }

  /**
   * Opens the job's response. An abort fails it with the signal's reason and
   * stops the native work it started. An already-aborted request gets a
   * response of its own, so it never replaces the active one.
   */
  private _startJob(signal: AbortSignal | undefined): QvacResponse<unknown> {
    if (signal?.aborted) {
      // Nothing native ever runs for it, so its cancel has nothing to stop.
      return new QvacResponse({ cancelHandler: () => Promise.resolve(), signal });
    }
    if (!signal) return this._job.start();
    const opened: { response?: QvacResponse<unknown> } = {};
    // Registered before the response's own listener, so it still sees the
    // response active; the cancel runs once the response has failed.
    const onAbort = (): void => {
      const { response } = opened;
      if (response === undefined || this._job.active !== response) return;
      const settling: Promise<void> = Promise.resolve()
        .then(() => this.cancel())
        .catch((error: unknown) =>
          this._getLogger().error("Cancelling an aborted request failed", error),
        )
        .then(() => this._nativeJobs.idle())
        .then(() => {
          if (this._abortSettling === settling) this._abortSettling = null;
        });
      this._abortSettling = settling;
    };
    signal.addEventListener("abort", onAbort, { once: true });
    const response = this._job.start({ signal });
    opened.response = response;
    void response
      .await()
      .catch(() => {})
      .finally(() => signal.removeEventListener("abort", onAbort));
    return response;
  }

  private async _nativeIdle(): Promise<void> {
    await this._abortSettled();
    await this._nativeJobs.idle();
  }

  /** Waits out every abort still cancelling its native job. */
  private async _abortSettled(): Promise<void> {
    while (this._abortSettling !== null) await this._abortSettling;
  }

  private _runStreamOrchestrator(
    text: string,
    options: SentenceStreamOptions,
    jobFields?: JobFields,
  ): SentenceStreamResponse {
    this._pocket?.checkRequest();
    const chunks = splitSentenceChunks(
      text,
      options,
      this._setup.config.language,
    );
    this._pocket?.checkRequest();
    return this._sentenceStream.streamChunks(chunks, jobFields, options.signal);
  }

  private async _load(): Promise<void> {
    this._getLogger().info(
      "[TTSGgml] Language:",
      this._setup.config.language || "en",
    );
    const addon = this._spawnAddon(this._buildTtsParams());
    this.addon = addon;
    try {
      await addon.activate();
    } catch (error) {
      try {
        await addon.destroyInstance();
      } catch {}
      if (this.addon === addon) this.addon = null;
      throw error;
    }
  }

  private _buildTtsParams(): TTSConfigurationParams {
    return buildNativeParams(this._setup);
  }

  /** A native instance that reports through this wrapper's output callback. */
  private _spawnAddon(configuration: TTSConfigurationParams): TTSInterface {
    return this._createAddon(configuration, this._addonOutputCallback.bind(this));
  }

  private _createAddon(
    configuration: TTSConfigurationParams,
    outputCallback: TTSOutputCallback,
  ): TTSInterface {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- native binding is resolved lazily from package prebuilds.
    const binding = require("./binding") as TTSBinding;
    return new TTSInterface(binding, configuration, outputCallback);
  }

  async unload(): Promise<void> {
    if (this._pocket) return this._pocket.withLifecycle(() => this._unloadModel());
    return this._serializeLifecycle(() => this._unloadModel());
  }

  /**
   * Non-Pocket reload, unload and destroy run one at a time, in call order:
   * a teardown that overlapped a reload could otherwise finish first and let
   * the reload install a live addon on an unloaded or destroyed instance.
   */
  private _serializeLifecycle(action: () => Promise<void>): Promise<void> {
    const next = this._reloading.then(action);
    this._reloading = next.catch(() => {});
    return next;
  }

  private async _unloadModel(): Promise<void> {
    await this.cancel();
    this._sentenceStream.fail("Model was unloaded");
    await this._releaseAddon();
  }

  /** Destroys the native instance; the wrapper is unloaded from then on. */
  private async _releaseAddon(): Promise<void> {
    const addon = this._optionalAddon();
    try {
      if (addon) await addon.destroyInstance();
    } finally {
      if (this.addon === addon) {
        this.addon = null;
        this.state.configLoaded = false;
        this.state.weightsLoaded = false;
        this._nativeJobs.reset();
      }
    }
  }

  async destroy(): Promise<void> {
    const teardown = async (): Promise<void> => {
      await this._unloadModel();
      this.state.destroyed = true;
    };
    if (this._pocket) return this._pocket.withLifecycle(teardown);
    return this._serializeLifecycle(teardown);
  }

  private async _withPocketLifecycle(action: () => Promise<void>): Promise<void> {
    return this._pocket ? this._pocket.withLifecycle(action) : action();
  }

  private async _runInternal(
    input: TTSRunInput,
  ): Promise<QvacResponse<TTSOutputChunk>> {
    await this._pocket?.waitCancel();
    this._pocket?.checkRequest();
    const jobFields = resolveJobFields(this._setup, input, "run");
    const signal = input?.signal;
    if (signal?.aborted) {
      return this._startJob(signal) as QvacResponse<TTSOutputChunk>;
    }
    // Pocket keeps the signal to itself: the abort fails the response with
    // the caller's reason and stops native work behind the completion barrier.
    const pocketSignal =
      this._pocket && signal && !signal.aborted ? signal : undefined;
    const response = (
      this._pocket
        ? this._job.start({ signal: pocketSignal ? undefined : signal })
        : this._startJob(signal)
    ) as QvacResponse<TTSOutputChunk>;
    if (pocketSignal) this._pocket?.attachAbort(response, pocketSignal);
    try {
      await this._dispatchJob(
        {
          type: input.type || "text",
          input: input.input,
          ...(jobFields ?? {}),
        },
        () => signal?.aborted === true,
      );
    } catch (error) {
      this._job.fail(normalizeError(error));
      throw error;
    }
    return response;
  }

  private _addonOutputCallback(
    _addon: unknown,
    event: unknown,
    data: unknown,
    error: unknown,
  ): void {
    this._pocket?.onNativeEvent(data, error);
    // While an abort settles, reports come from the aborted job, whose
    // response already failed with the abort's reason.
    if (this._abortSettling === null) this._events.route(event, data, error);
    this._nativeJobs.observe(data, error);
  }

  /**
   * Starts the native job unless `cancelled()` reports that its request was
   * aborted while it waited. Resolves to whether the job was started.
   */
  private async _dispatchJob(
    input: TTSJobData,
    cancelled: () => boolean = () => false,
  ): Promise<boolean> {
    // Without exclusiveRun a request can start before an earlier one's abort
    // has cancelled its native job; the cancel must not reach this job.
    if (this._abortSettling !== null) {
      const owner = this._job.active;
      await this._abortSettled();
      // The request may have been aborted during the wait: its abort found no
      // native job to cancel, so starting one now would run unstoppable. It
      // may also have been replaced by a later request, which owns the addon
      // now; dispatching would leave that one failing with "addon is busy".
      if (cancelled() || this._job.active !== owner) return false;
    }
    const addon = this._requireAddon();
    await this._nativeJobs.track(() => {
      // Audio8 and Qwen3-TTS hand back PCM as each codec window decodes.
      const streamsPcm =
        this._setup.engineType === ENGINE_AUDIO8 ||
        this._setup.engineType === ENGINE_QWEN3_TTS;
      if (streamsPcm && this._sentenceStream.ctx) {
        return addon.runJob({ ...input, streamOutput: true });
      }
      return this._pocket ? this._pocket.runJob(addon, input) : addon.runJob(input);
    });
    return true;
  }

  async warmUp(text: string): Promise<void> {
    if (this._setup.engineType !== ENGINE_SUPERTONIC) {
      throw new Error("warmUp is supported by Supertonic only");
    }
    if (typeof text !== "string") throw new Error("warmUp text must be a string");
    const response = await this._startExclusive(async () => {
      await this._job.active?.await().catch(() => {});
      return this._runInternal({ input: text, type: "warmUp" });
    });
    await response.await();
  }

  async cancel(): Promise<void> {
    if (this._pocket) return this._pocket.cancel();
    const addon = this._optionalAddon();
    if (addon?.cancel) await addon.cancel();
  }

  async reload(
    newConfig: Record<string, unknown> = {},
  ): Promise<void> {
    this._getLogger().debug(
      "Reloading addon with new configuration",
      newConfig,
    );
    if (this._pocket) return this._pocket.reload(newConfig);
    // One reload at a time: each one releases the addon and installs its own,
    // and a failed one rolls the configuration back to its own snapshot, which
    // must not undo a reload that started after it.
    return this._serializeLifecycle(() => this._reloadModel(newConfig));
  }

  private async _reloadModel(newConfig: Record<string, unknown>): Promise<void> {
    if (this.state.destroyed) {
      throw new QvacErrorAddonTTSGgml({
        code: ERR_CODES.FAILED_TO_LOAD,
        adds: "instance was destroyed",
      });
    }
    const { parameters, restore } = prepareReload(this._setup, newConfig);
    try {
      await this.cancel();
      this._sentenceStream.fail("Model was reloaded");
      await this._releaseAddon();
      const addon = this._spawnAddon(parameters);
      this.addon = addon;
      try {
        await addon.activate();
      } catch (error) {
        if (this.addon === addon) this.addon = null;
        try {
          await addon.destroyInstance();
        } catch {}
        throw error;
      }
    } catch (error) {
      // The instance stays unloaded with the configuration that last loaded,
      // so load() brings that back.
      restore();
      throw error;
    }
    this.state.configLoaded = true;
    this.state.weightsLoaded = true;
  }

  /**
   * The engine's Core ML status: tts-cpp's schema-1 JSON with the cache
   * directory, whether this host can generate sidecars, and per stage
   * function its state, route, compute units and label. Null while no model
   * is loaded, in builds without Core ML, and for the engines that are not on
   * the shared Core ML runtime (Pocket, MOSS and Qwen3-TTS).
   */
  async getCoremlStatus(): Promise<CoremlStatus | null> {
    if (this._pocket) return null;
    const addon = this._optionalAddon();
    if (!addon) return null;
    return parseCoremlJson<CoremlStatus>(await addon.getCoremlStatus());
  }

  /**
   * Requests another group of Core ML sidecars (`minimal` / `predicted`: the
   * engine's minimal set; `all`: every function; `none`: nothing) and, with
   * `wait`, resolves once every one of them is ready or failed. Null for
   * Parler, which has no prewarm entry point (its `coremlPrewarm` /
   * `coremlWait` construction options still apply), and for Pocket, MOSS and
   * Qwen3-TTS. Rejects while no model is loaded, while it loads, and while a
   * synthesis is running. unload(), reload() and destroy() stop a prewarm
   * that is still waiting: it rejects with FAILED_TO_GET_STATUS, and the
   * teardown resolves once it has, so its model is released first.
   */
  async coremlPrewarm(
    scope: CoremlPrewarmScope = "minimal",
    wait = false,
  ): Promise<CoremlPrewarmResult | null> {
    assertCoremlPrewarmArgs(scope, wait);
    if (this._pocket) return null;
    if (this._job.active) {
      throw new Error(
        "tts-ggml: coremlPrewarm: a synthesis is running; call it between syntheses",
      );
    }
    const addon = this._requireAddon();
    return parseCoremlJson<CoremlPrewarmResult>(
      await addon.coremlPrewarm(scope, wait),
    );
  }

  static getModelKey(_params?: unknown): string {
    void _params;
    return "tts-ggml";
  }

  /**
   * tts-cpp's canonical emotion / pace vocabulary and each engine's supported
   * subset, read from the native library without loading a model. Engines are
   * keyed by engine type, so tts-cpp's `cosyvoice` appears as `cosyvoice3`;
   * an engine this package does not wrap keeps its tts-cpp name.
   */
  static getVoiceControls(): VoiceControlsCatalog {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- native binding is resolved lazily from package prebuilds.
    const binding = require("./binding") as TTSBinding;
    return toVoiceControlsCatalog(binding.getVoiceControls());
  }

  private _requireAddon(): TTSInterface {
    const addon = this._optionalAddon();
    if (!addon) throw new Error("TTS addon is not loaded");
    return addon;
  }

  private _optionalAddon(): TTSInterface | null {
    return (this.addon as TTSInterface | null | undefined) || null;
  }

  private _getLogger(): QvacLoggerType {
    return this.logger as QvacLoggerType;
  }
}

// eslint-disable-next-line @typescript-eslint/no-namespace -- declaration merging preserves the established class namespace API.
namespace TTSGgml {
  export import QvacErrorAddonTTSGgml =
    errorModule.QvacErrorAddonTTSGgml;
  export import ERR_CODES = errorModule.ERR_CODES;
  export type TTSGgmlFiles = PublicTypes.TTSGgmlFiles;
  export type TTSGgmlRuntimeConfig = PublicTypes.TTSGgmlRuntimeConfig;
  export type TTSGgmlOptions = PublicTypes.TTSGgmlOptions;
  export type LavaSREnhancerOptions = PublicTypes.LavaSREnhancerOptions;
  export type LavaSRCoreMLComputeUnits = PublicTypes.LavaSRCoreMLComputeUnits;
  export type LavaSRCoreMLOptions = PublicTypes.LavaSRCoreMLOptions;
  export type LavaSRDenoiserOptions = PublicTypes.LavaSRDenoiserOptions;
  export type RuntimeStats = PublicTypes.RuntimeStats;
  export type TTSOutputChunk = PublicTypes.TTSOutputChunk;
  export type SentenceStreamChunkMeta = PublicTypes.SentenceStreamChunkMeta;
  export type SentenceStreamOptions = PublicTypes.SentenceStreamOptions;
  export type RunStreamingOptions = PublicTypes.RunStreamingOptions;
  export type TextStreamInput = PublicTypes.TextStreamInput;
  export type TTSRunInput = PublicTypes.TTSRunInput;
  export type InferenceState = PublicTypes.InferenceState;
  export type CosyvoiceInstruct = PublicTypes.CosyvoiceInstruct;
  export type VoiceControlsCatalog = PublicTypes.VoiceControlsCatalog;
  export type CoremlFields = PublicTypes.CoremlFields;
  export type CoremlRuntimeOptions = PublicTypes.CoremlRuntimeOptions;
  export type CoremlUse = PublicTypes.CoremlUse;
  export type CoremlGenerate = PublicTypes.CoremlGenerate;
  export type CoremlWait = PublicTypes.CoremlWait;
  export type CoremlPrewarmScope = PublicTypes.CoremlPrewarmScope;
  export type CoremlComputeUnits = PublicTypes.CoremlComputeUnits;
  export type CoremlStatus = PublicTypes.CoremlStatus;
  export type CoremlStageStatus = PublicTypes.CoremlStageStatus;
  export type CoremlPrewarmResult = PublicTypes.CoremlPrewarmResult;

  export type TtsFitEngine = Fit.TtsFitEngine;
  export type TtsFitRequest = Fit.TtsFitRequest;
  export type PocketFitRequest = Fit.PocketFitRequest;
  export type TtsFitResult = Fit.TtsFitResult;
  export type TtsFitStatus = Fit.TtsFitStatus;
  export type TtsFitDevice = Fit.TtsFitDevice;
  export type TtsFitStats = Fit.TtsFitStats;
  export type TtsFitUnknownReason = Fit.TtsFitUnknownReason;
  export type TtsFitCoreml = Fit.TtsFitCoreml;
  export type SupertonicFitRequest = Fit.SupertonicFitRequest;
  export type ParlerFitRequest = Fit.ParlerFitRequest;
  export type ChatterboxFitRequest = Fit.ChatterboxFitRequest;
  export type Audio8FitRequest = Fit.Audio8FitRequest;
  export type MossFitRequest = Fit.MossFitRequest;
  export type MossSoundEffectFitRequest = Fit.MossSoundEffectFitRequest;
  export type CosyvoiceFitRequest = Fit.CosyvoiceFitRequest;

  export const assessFit = assessFitImpl;
}

export = TTSGgml;

(module as { exports: typeof TTSGgml }).exports.QvacErrorAddonTTSGgml =
  errorModule.QvacErrorAddonTTSGgml;
(module as { exports: typeof TTSGgml }).exports.ERR_CODES =
  errorModule.ERR_CODES;
