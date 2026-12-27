"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
/* eslint-disable @typescript-eslint/no-require-imports -- Bare modules and @qvac/logging expose CommonJS export shapes. */
const bareOs = require("bare-os");
const loggingModule = require("@qvac/logging");
// Published logging releases expose a CJS constructor; the workspace exposes
// an ESM default. Bare require(ESM) returns a namespace without __esModule.
const loggingExport = loggingModule;
const QvacLogger = typeof loggingExport === "function" ? loggingExport : loggingExport.default;
/* eslint-enable @typescript-eslint/no-require-imports */
const infer_base_1 = require("@qvac/infer-base");
const tts_1 = require("./tts");
const addonEvents_1 = require("./lib/addonEvents");
const coreml_1 = require("./lib/coreml");
const errorModule = __importStar(require("./lib/error"));
const fit_1 = require("./lib/fit");
const textStreamAccumulator_1 = require("./lib/textStreamAccumulator");
const engineIds_1 = require("./lib/engineIds");
const engineParams_1 = require("./lib/engineParams");
const audio8_1 = require("./lib/engines/audio8");
const parler_1 = require("./lib/engines/parler");
const exclusiveQueue_1 = require("./lib/exclusiveQueue");
const jobFields_1 = require("./lib/jobFields");
const nativeJobs_1 = require("./lib/nativeJobs");
const pocketLifecycle_1 = require("./lib/pocketLifecycle");
const reload_1 = require("./lib/reload");
const sentenceStream_1 = require("./lib/sentenceStream");
const setup_1 = require("./lib/setup");
const streamingSupport_1 = require("./lib/streamingSupport");
const voiceControls_1 = require("./lib/voiceControls");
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
    static inferenceManagerConfig = {
        noAdditionalDownload: true,
    };
    static ENGINE_CHATTERBOX = engineIds_1.ENGINE_CHATTERBOX;
    static ENGINE_SUPERTONIC = engineIds_1.ENGINE_SUPERTONIC;
    static ENGINE_COSYVOICE3 = engineIds_1.ENGINE_COSYVOICE3;
    static ENGINE_PARLER = engineIds_1.ENGINE_PARLER;
    static ENGINE_AUDIO8 = engineIds_1.ENGINE_AUDIO8;
    static ENGINE_MOSS = engineIds_1.ENGINE_MOSS;
    static ENGINE_MOSS_SFX = engineIds_1.ENGINE_MOSS_SFX;
    static ENGINE_MOSS_SPEECH = engineIds_1.ENGINE_MOSS_SPEECH;
    static ENGINE_POCKET = engineIds_1.ENGINE_POCKET;
    static ENGINE_QWEN3_TTS = engineIds_1.ENGINE_QWEN3_TTS;
    opts;
    exclusiveRun;
    logger;
    state;
    addon;
    _job;
    /** The one slot every synthesis entry point takes under `exclusiveRun`. */
    _exclusive = new exclusiveQueue_1.ExclusiveResponseQueue(() => this._nativeIdle());
    /** The native cancel the last abort started; the exclusive slot waits for it. */
    /**
     * An abort's native cancel and the cancelled job's last report, or null.
     * The cancel stops whatever native job is running and the late report goes
     * to whichever response is active, so until both are done nothing is
     * dispatched and native reports are not routed.
     */
    _abortSettling = null;
    /** The last non-Pocket reload; the next one starts after it has settled. */
    _reloading = Promise.resolve();
    _nativeJobs = new nativeJobs_1.NativeJobTracker();
    /** Everything resolved from the constructor options; reload rewrites parts of it. */
    _setup;
    _sentenceStream;
    _events;
    /** The Pocket execution rules, or null for every other engine. */
    _pocket;
    _lazySessionLoading;
    constructor(options = {}) {
        this.opts = options.opts || {};
        this.exclusiveRun = !!options.exclusiveRun;
        this.logger = new QvacLogger(options.logger);
        this.state = {
            configLoaded: false,
            weightsLoaded: false,
            destroyed: false,
        };
        this.addon = null;
        this._job = (0, infer_base_1.createJobHandler)({
            cancel: () => this._pocket ? this.cancel() : this._optionalAddon()?.cancel(),
        });
        this._lazySessionLoading = (0, setup_1.resolveDefaultLazySessionLoading)(options.lazySessionLoading);
        this._setup = (0, setup_1.resolveEngineSetup)(options);
        this._sentenceStream = new sentenceStream_1.SentenceStreamer({
            startJob: (signal) => this._startJob(signal),
            dispatchJob: (job, cancelled) => this._dispatchJob(job, cancelled),
            endJob: (stats) => this._events.endJob(stats),
            failJob: (error) => this._job.fail(error),
            // Audio8, MOSS and Qwen3-TTS report `tokensPerSecond` as codec frames
            // per second, so the streaming aggregate counts frames too rather than
            // characters.
            countsFrames: () => this._setup.engineType === engineIds_1.ENGINE_AUDIO8 ||
                this._setup.engineType === engineIds_1.ENGINE_MOSS ||
                this._setup.engineType === engineIds_1.ENGINE_QWEN3_TTS,
        });
        this._events = new addonEvents_1.AddonEventRouter({
            job: this._job,
            stream: this._sentenceStream,
            logger: () => this._getLogger(),
            reportStats: () => !!this.opts.stats,
        });
        this._pocket =
            this._setup.engineType === engineIds_1.ENGINE_POCKET
                ? new pocketLifecycle_1.PocketLifecycle({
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
    getEngineType() {
        return this._setup.engineType;
    }
    getApiDefinition() {
        const api = (0, infer_base_1.getApiDefinition)();
        this._getLogger().debug(`Using API definition: ${api} for platform: ${platform()}`);
        return api;
    }
    getState() {
        return this.state;
    }
    async load(..._args) {
        void _args;
        return this._withPocketLifecycle(() => this._loadModel());
    }
    async _loadModel() {
        if (this.state.destroyed) {
            throw new QvacErrorAddonTTSGgml({
                code: ERR_CODES.FAILED_TO_LOAD,
                adds: "instance was destroyed",
            });
        }
        if (this.state.configLoaded || this.state.weightsLoaded) {
            this._getLogger().info("Reload requested - unloading existing model first");
            await this._unloadModel();
        }
        await this._load();
        this.state.configLoaded = true;
        this.state.weightsLoaded = true;
    }
    async run(input) {
        // Only Pocket waits here, so the other engines queue in call order.
        if (this._pocket)
            await this._pocket.waitCancel();
        this._pocket?.checkReload();
        if (input?.streamOutput === true && this._setup.engineType !== engineIds_1.ENGINE_POCKET) {
            (0, streamingSupport_1.assertSentenceStreamingAllowed)(this._setup, "run with streamOutput");
            const text = (0, sentenceStream_1.requireStreamOutputText)(input.input);
            const jobFields = (0, jobFields_1.resolveJobFields)(this._setup, input, "run");
            const { locale, maxChunkScalars, signal } = input;
            return this._startExclusive(() => this._runStreamOrchestrator(text, { locale, maxChunkScalars, signal }, jobFields));
        }
        return this._startExclusive(() => this._runInternal(input));
    }
    /**
     * Chunked streaming synthesis. Equivalent to
     * `run({ input: text, streamOutput: true, ...options })`.
     */
    async runStream(text, options = {}) {
        // Only Pocket waits here, so the other engines queue in call order.
        if (this._pocket)
            await this._pocket.waitCancel();
        this._pocket?.checkReload();
        const normalized = options == null || typeof options !== "object" ? {} : options;
        (0, parler_1.assertNoPerCallParlerCoreml)(normalized, "runStream");
        (0, coreml_1.assertNoPerCallCoreml)(normalized, "runStream");
        if (this._setup.engineType === engineIds_1.ENGINE_POCKET) {
            return this._startExclusive(() => this._runStreamOrchestrator(text, normalized, (0, jobFields_1.resolveJobFields)(this._setup, normalized, "runStream")));
        }
        // The Parler and Audio8 pickers below turn a non-string into a string,
        // so Qwen3-TTS checks the caller's own values first, as run() does.
        if (this._setup.engineType === engineIds_1.ENGINE_QWEN3_TTS) {
            (0, jobFields_1.resolveJobFields)(this._setup, normalized, "runStream");
        }
        return this.run({
            input: text,
            streamOutput: true,
            locale: normalized.locale,
            maxChunkScalars: normalized.maxChunkScalars,
            signal: normalized.signal,
            ...((0, parler_1.pickParlerDescFields)(normalized) ?? {}),
            ...((0, audio8_1.pickAudio8VoiceFields)(normalized) ?? {}),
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
    async runStreaming(textStream, options = {}) {
        // Only Pocket waits here, so the other engines queue in call order.
        if (this._pocket)
            await this._pocket.waitCancel();
        this._pocket?.checkReload();
        (0, streamingSupport_1.assertSentenceStreamingAllowed)(this._setup, "runStreaming");
        const jobFields = (0, jobFields_1.resolveJobFields)(this._setup, options, "runStreaming");
        const streamOptions = (0, sentenceStream_1.resolveRunStreamingOptions)(textStream, options);
        let normalized = (0, sentenceStream_1.normalizeTextStream)(textStream);
        if (streamOptions.accumulateSentences) {
            normalized = (0, textStreamAccumulator_1.accumulateTextStream)(normalized, {
                sentenceDelimiterPreset: streamOptions.sentenceDelimiterPreset,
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
            return this._sentenceStream.streamText(normalized, jobFields, options?.signal);
        });
    }
    /**
     * Starts a request. Under `exclusiveRun` it waits for the slot and keeps it
     * until its response settles; otherwise it starts at once.
     */
    async _startExclusive(start) {
        if (!this.exclusiveRun)
            return start();
        return this._exclusive.enqueue(start);
    }
    /**
     * Opens the job's response. An abort fails it with the signal's reason and
     * stops the native work it started. An already-aborted request gets a
     * response of its own, so it never replaces the active one.
     */
    _startJob(signal) {
        if (signal?.aborted) {
            // Nothing native ever runs for it, so its cancel has nothing to stop.
            return new infer_base_1.QvacResponse({ cancelHandler: () => Promise.resolve(), signal });
        }
        if (!signal)
            return this._job.start();
        const opened = {};
        // Registered before the response's own listener, so it still sees the
        // response active; the cancel runs once the response has failed.
        const onAbort = () => {
            const { response } = opened;
            if (response === undefined || this._job.active !== response)
                return;
            const settling = Promise.resolve()
                .then(() => this.cancel())
                .catch((error) => this._getLogger().error("Cancelling an aborted request failed", error))
                .then(() => this._nativeJobs.idle())
                .then(() => {
                if (this._abortSettling === settling)
                    this._abortSettling = null;
            });
            this._abortSettling = settling;
        };
        signal.addEventListener("abort", onAbort, { once: true });
        const response = this._job.start({ signal });
        opened.response = response;
        void response
            .await()
            .catch(() => { })
            .finally(() => signal.removeEventListener("abort", onAbort));
        return response;
    }
    async _nativeIdle() {
        await this._abortSettled();
        await this._nativeJobs.idle();
    }
    /** Waits out every abort still cancelling its native job. */
    async _abortSettled() {
        while (this._abortSettling !== null)
            await this._abortSettling;
    }
    _runStreamOrchestrator(text, options, jobFields) {
        this._pocket?.checkRequest();
        const chunks = (0, sentenceStream_1.splitSentenceChunks)(text, options, this._setup.config.language);
        this._pocket?.checkRequest();
        return this._sentenceStream.streamChunks(chunks, jobFields, options.signal);
    }
    async _load() {
        this._getLogger().info("[TTSGgml] Language:", this._setup.config.language || "en");
        const addon = this._spawnAddon(this._buildTtsParams());
        this.addon = addon;
        try {
            await addon.activate();
        }
        catch (error) {
            try {
                await addon.destroyInstance();
            }
            catch { }
            if (this.addon === addon)
                this.addon = null;
            throw error;
        }
    }
    _buildTtsParams() {
        return (0, engineParams_1.buildNativeParams)(this._setup);
    }
    /** A native instance that reports through this wrapper's output callback. */
    _spawnAddon(configuration) {
        return this._createAddon(configuration, this._addonOutputCallback.bind(this));
    }
    _createAddon(configuration, outputCallback) {
        // eslint-disable-next-line @typescript-eslint/no-require-imports -- native binding is resolved lazily from package prebuilds.
        const binding = require("./binding");
        return new tts_1.TTSInterface(binding, configuration, outputCallback);
    }
    async unload() {
        if (this._pocket)
            return this._pocket.withLifecycle(() => this._unloadModel());
        return this._serializeLifecycle(() => this._unloadModel());
    }
    /**
     * Non-Pocket reload, unload and destroy run one at a time, in call order:
     * a teardown that overlapped a reload could otherwise finish first and let
     * the reload install a live addon on an unloaded or destroyed instance.
     */
    _serializeLifecycle(action) {
        const next = this._reloading.then(action);
        this._reloading = next.catch(() => { });
        return next;
    }
    async _unloadModel() {
        await this.cancel();
        this._sentenceStream.fail("Model was unloaded");
        await this._releaseAddon();
    }
    /** Destroys the native instance; the wrapper is unloaded from then on. */
    async _releaseAddon() {
        const addon = this._optionalAddon();
        try {
            if (addon)
                await addon.destroyInstance();
        }
        finally {
            if (this.addon === addon) {
                this.addon = null;
                this.state.configLoaded = false;
                this.state.weightsLoaded = false;
                this._nativeJobs.reset();
            }
        }
    }
    async destroy() {
        const teardown = async () => {
            await this._unloadModel();
            this.state.destroyed = true;
        };
        if (this._pocket)
            return this._pocket.withLifecycle(teardown);
        return this._serializeLifecycle(teardown);
    }
    async _withPocketLifecycle(action) {
        return this._pocket ? this._pocket.withLifecycle(action) : action();
    }
    async _runInternal(input) {
        await this._pocket?.waitCancel();
        this._pocket?.checkRequest();
        const jobFields = (0, jobFields_1.resolveJobFields)(this._setup, input, "run");
        const signal = input?.signal;
        if (signal?.aborted) {
            return this._startJob(signal);
        }
        // Pocket keeps the signal to itself: the abort fails the response with
        // the caller's reason and stops native work behind the completion barrier.
        const pocketSignal = this._pocket && signal && !signal.aborted ? signal : undefined;
        const response = (this._pocket
            ? this._job.start({ signal: pocketSignal ? undefined : signal })
            : this._startJob(signal));
        if (pocketSignal)
            this._pocket?.attachAbort(response, pocketSignal);
        try {
            await this._dispatchJob({
                type: input.type || "text",
                input: input.input,
                ...(jobFields ?? {}),
            }, () => signal?.aborted === true);
        }
        catch (error) {
            this._job.fail((0, sentenceStream_1.normalizeError)(error));
            throw error;
        }
        return response;
    }
    _addonOutputCallback(_addon, event, data, error) {
        this._pocket?.onNativeEvent(data, error);
        // While an abort settles, reports come from the aborted job, whose
        // response already failed with the abort's reason.
        if (this._abortSettling === null)
            this._events.route(event, data, error);
        this._nativeJobs.observe(data, error);
    }
    /**
     * Starts the native job unless `cancelled()` reports that its request was
     * aborted while it waited. Resolves to whether the job was started.
     */
    async _dispatchJob(input, cancelled = () => false) {
        // Without exclusiveRun a request can start before an earlier one's abort
        // has cancelled its native job; the cancel must not reach this job.
        if (this._abortSettling !== null) {
            const owner = this._job.active;
            await this._abortSettled();
            // The request may have been aborted during the wait: its abort found no
            // native job to cancel, so starting one now would run unstoppable. It
            // may also have been replaced by a later request, which owns the addon
            // now; dispatching would leave that one failing with "addon is busy".
            if (cancelled() || this._job.active !== owner)
                return false;
        }
        const addon = this._requireAddon();
        await this._nativeJobs.track(() => {
            // Audio8 and Qwen3-TTS hand back PCM as each codec window decodes.
            const streamsPcm = this._setup.engineType === engineIds_1.ENGINE_AUDIO8 ||
                this._setup.engineType === engineIds_1.ENGINE_QWEN3_TTS;
            if (streamsPcm && this._sentenceStream.ctx) {
                return addon.runJob({ ...input, streamOutput: true });
            }
            return this._pocket ? this._pocket.runJob(addon, input) : addon.runJob(input);
        });
        return true;
    }
    async warmUp(text) {
        if (this._setup.engineType !== engineIds_1.ENGINE_SUPERTONIC) {
            throw new Error("warmUp is supported by Supertonic only");
        }
        if (typeof text !== "string")
            throw new Error("warmUp text must be a string");
        const response = await this._startExclusive(async () => {
            await this._job.active?.await().catch(() => { });
            return this._runInternal({ input: text, type: "warmUp" });
        });
        await response.await();
    }
    async cancel() {
        if (this._pocket)
            return this._pocket.cancel();
        const addon = this._optionalAddon();
        if (addon?.cancel)
            await addon.cancel();
    }
    async reload(newConfig = {}) {
        this._getLogger().debug("Reloading addon with new configuration", newConfig);
        if (this._pocket)
            return this._pocket.reload(newConfig);
        // One reload at a time: each one releases the addon and installs its own,
        // and a failed one rolls the configuration back to its own snapshot, which
        // must not undo a reload that started after it.
        return this._serializeLifecycle(() => this._reloadModel(newConfig));
    }
    async _reloadModel(newConfig) {
        if (this.state.destroyed) {
            throw new QvacErrorAddonTTSGgml({
                code: ERR_CODES.FAILED_TO_LOAD,
                adds: "instance was destroyed",
            });
        }
        const { parameters, restore } = (0, reload_1.prepareReload)(this._setup, newConfig);
        try {
            await this.cancel();
            this._sentenceStream.fail("Model was reloaded");
            await this._releaseAddon();
            const addon = this._spawnAddon(parameters);
            this.addon = addon;
            try {
                await addon.activate();
            }
            catch (error) {
                if (this.addon === addon)
                    this.addon = null;
                try {
                    await addon.destroyInstance();
                }
                catch { }
                throw error;
            }
        }
        catch (error) {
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
    async getCoremlStatus() {
        if (this._pocket)
            return null;
        const addon = this._optionalAddon();
        if (!addon)
            return null;
        return (0, coreml_1.parseCoremlJson)(await addon.getCoremlStatus());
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
    async coremlPrewarm(scope = "minimal", wait = false) {
        (0, coreml_1.assertCoremlPrewarmArgs)(scope, wait);
        if (this._pocket)
            return null;
        if (this._job.active) {
            throw new Error("tts-ggml: coremlPrewarm: a synthesis is running; call it between syntheses");
        }
        const addon = this._requireAddon();
        return (0, coreml_1.parseCoremlJson)(await addon.coremlPrewarm(scope, wait));
    }
    static getModelKey(_params) {
        void _params;
        return "tts-ggml";
    }
    /**
     * tts-cpp's canonical emotion / pace vocabulary and each engine's supported
     * subset, read from the native library without loading a model. Engines are
     * keyed by engine type, so tts-cpp's `cosyvoice` appears as `cosyvoice3`;
     * an engine this package does not wrap keeps its tts-cpp name.
     */
    static getVoiceControls() {
        // eslint-disable-next-line @typescript-eslint/no-require-imports -- native binding is resolved lazily from package prebuilds.
        const binding = require("./binding");
        return (0, voiceControls_1.toVoiceControlsCatalog)(binding.getVoiceControls());
    }
    _requireAddon() {
        const addon = this._optionalAddon();
        if (!addon)
            throw new Error("TTS addon is not loaded");
        return addon;
    }
    _optionalAddon() {
        return this.addon || null;
    }
    _getLogger() {
        return this.logger;
    }
}
// eslint-disable-next-line @typescript-eslint/no-namespace -- declaration merging preserves the established class namespace API.
(function (TTSGgml) {
    TTSGgml.QvacErrorAddonTTSGgml = errorModule.QvacErrorAddonTTSGgml;
    TTSGgml.ERR_CODES = errorModule.ERR_CODES;
    TTSGgml.assessFit = fit_1.assessFit;
})(TTSGgml || (TTSGgml = {}));
module.exports.QvacErrorAddonTTSGgml =
    errorModule.QvacErrorAddonTTSGgml;
module.exports.ERR_CODES =
    errorModule.ERR_CODES;
module.exports = TTSGgml;
