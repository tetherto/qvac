"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ParakeetDriver = void 0;
exports.assertNoRunOptions = assertNoRunOptions;
const parakeet_1 = require("./parakeet");
const error_1 = require("../../lib/error");
const constants_1 = require("../../lib/constants");
const audio_1 = require("../../lib/audio");
const options_1 = require("./options");
const PARAKEET_CONFIG_KEYS = [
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
const PARAKEET_STREAMING_OPT_KEYS = [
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
function assertNoRunOptions(options, engine) {
    const keys = Object.keys(options ?? {});
    if (keys.length === 0)
        return;
    throw new error_1.QvacErrorAddonASRGgml({
        code: error_1.ERR_CODES_PARAKEET.INVALID_CONFIG,
        adds: `${keys.join(", ")}: run options are moss-transcribe only (engine is ${engine})`,
    });
}
function jobCancelled() {
    return new error_1.QvacErrorAddonASRGgml(error_1.ERR_CODES_PARAKEET.JOB_CANCELLED);
}
function asError(error) {
    return error instanceof Error ? error : new Error(String(error));
}
function isRecord(value) {
    return Boolean(value) && typeof value === "object";
}
/**
 * Returns the (last) transcription segment of an output payload, or null
 * when the payload is not segment-shaped.
 */
function lastSegmentOf(data) {
    const candidate = Array.isArray(data)
        ? data[data.length - 1]
        : data;
    if (isRecord(candidate) && typeof candidate.text === "string") {
        return candidate;
    }
    return null;
}
/**
 * Returns an ArrayBuffer covering exactly the chunk's samples. Guards
 * against Float32Array views whose backing buffer is larger than the view.
 */
function chunkBuffer(chunk) {
    if (chunk.byteOffset === 0 && chunk.byteLength === chunk.buffer.byteLength) {
        return chunk.buffer;
    }
    return chunk.buffer.slice(chunk.byteOffset, chunk.byteOffset + chunk.byteLength);
}
/**
 * Parakeet engine driver: owns the `ParakeetInterface`, the parakeet event
 * mapping, and the parakeet streaming lifecycle. Backed by
 * speech-cpp; accepts CTC, TDT, RNN-T, EOU, Nemotron, and Sortformer GGUF
 * checkpoints.
 */
class ParakeetDriver {
    engineType = "parakeet";
    supportsReload = true;
    addon;
    params;
    ctx;
    _files;
    // The response a cancel() is ending. While the cancel is in flight its
    // stream stops feeding audio and fails with "Job cancelled" as soon as its
    // source yields, ends or fails. It does not wait for the cancel itself
    // (natively a live session's cancel() does not return), and it does not
    // end the session, which the cancel is already tearing down.
    _cancelling = null;
    // The open streaming session, until it is done: a cancel marks it closing,
    // so a run started after the cancel waits for it instead of being refused,
    // and, once the cancel has torn the session down, abandons it, so that wait
    // does not hang on a source that never yields again. Kept here, not looked
    // up by the active job, because unload() and destroy() fail the job before
    // they cancel. `cancel` is the addon cancel tearing the session down: the
    // session is not done until it returns, because the addon refuses a new
    // session while it runs, even after the response has failed.
    _liveSession = null;
    constructor(ctx, files, config) {
        this.ctx = ctx;
        this._files = { model: files.model };
        this.params = config.parakeetConfig || {};
    }
    validateConfig(params = this.params) {
        (0, options_1.validateParakeetBackend)(params.backend);
        (0, options_1.validateSpeakerAttribution)(params.speakerAttribution);
        if (params.speakerAttribution && params.streaming) {
            throw new error_1.QvacErrorAddonASRGgml({
                code: error_1.ERR_CODES_PARAKEET.INVALID_CONFIG,
                adds: "speakerAttribution uses batch run(), not streaming mode",
            });
        }
        for (const key of Object.keys(params)) {
            if (!PARAKEET_CONFIG_KEYS.includes(key)) {
                throw new error_1.QvacErrorAddonASRGgml({
                    code: error_1.ERR_CODES_PARAKEET.INVALID_CONFIG,
                    adds: `${key} is not a valid parameter for parakeetConfig`,
                });
            }
        }
    }
    normalizeAudio(input) {
        return (0, audio_1.normalizeAudioStream)(input, "s16le");
    }
    async load() {
        const configurationParams = this._buildConfigurationParams();
        this.ctx.logger.info("Creating Parakeet addon with configuration:", configurationParams);
        this.addon = this._createAddon(configurationParams);
        await this.addon.activate();
        this.ctx.logger.debug("Addon activated");
    }
    async unload() {
        if (this.addon)
            await this.addon.destroyInstance();
    }
    async reload(newConfig = {}) {
        const overrides = newConfig;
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
    async cancelActive(jobId) {
        const cancelling = this.ctx.job.active;
        this._cancelling = cancelling;
        const session = this._liveSession;
        session?.close();
        try {
            if (this.addon?.cancel) {
                const cancel = this.addon.cancel(jobId);
                if (session)
                    session.cancel = cancel.catch(() => { });
                await cancel;
            }
        }
        finally {
            if (this._cancelling === cancelling)
                this._cancelling = null;
        }
        session?.abandon();
        if (this.ctx.job.active)
            this.ctx.job.fail(jobCancelled());
    }
    async status() {
        if (!this.addon?.status) {
            throw new error_1.QvacErrorAddonASRGgml({
                code: error_1.ERR_CODES_PARAKEET.FAILED_TO_GET_STATUS,
                adds: "addon is not loaded",
            });
        }
        return await this.addon.status();
    }
    getBackendInfo() {
        return this.addon?.getBackendInfo?.() ?? null;
    }
    run(audio, options = {}) {
        const { includeSpeakerProbabilities, ...other } = options ?? {};
        assertNoRunOptions(other, "parakeet");
        if (includeSpeakerProbabilities !== undefined &&
            typeof includeSpeakerProbabilities !== "boolean") {
            throw new error_1.QvacErrorAddonASRGgml({
                code: error_1.ERR_CODES_PARAKEET.INVALID_CONFIG,
                adds: "includeSpeakerProbabilities must be a boolean",
            });
        }
        // A replaced request (`exclusiveRun: false`) may have buffered audio
        // that never reached native; it must not ride along with this one.
        if (this.ctx.job.active)
            this.addon?.discardBufferedAudio();
        const response = this.ctx.job.start();
        void this._pumpBatchAudio(audio, response, includeSpeakerProbabilities).catch((error) => {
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
    _owns(response) {
        return this.ctx.job.active === response;
    }
    /**
     * A batch source threw (or end-of-input was refused) before its audio
     * reached native. Drop what it buffered, then fail it: the queue slot it
     * releases on settle must not hand the next run a half-filled buffer. A
     * request that was already cancelled or replaced has settled, and the
     * current job belongs to someone else, so its late failure is ignored.
     */
    _abandonBatch(response, error) {
        if (!this._owns(response))
            return;
        this.addon?.discardBufferedAudio();
        this.ctx.job.fail(asError(error));
    }
    async createStreamingSession(audio, opts = {}) {
        if (this.params.speakerAttribution) {
            throw new error_1.QvacErrorAddonASRGgml({
                code: error_1.ERR_CODES_PARAKEET.INVALID_CONFIG,
                adds: "speakerAttribution uses batch run(), not runStreaming()",
            });
        }
        const streamingOpts = this._validateStreamingOptions(opts);
        const addon = this._requireAddon();
        this._assertNemotronChunkMs(this._effectiveStreamingChunkMs(streamingOpts.chunkMs));
        const response = this.ctx.job.start();
        let closing = false;
        const markClosing = () => {
            closing = true;
        };
        let abandon = () => { };
        const abandoned = new Promise((resolve) => {
            abandon = resolve;
        });
        const liveSession = {
            close: markClosing,
            abandon,
            cancel: null,
        };
        this._liveSession = liveSession;
        try {
            await addon.startStreaming(streamingOpts);
        }
        catch (error) {
            if (this._liveSession === liveSession)
                this._liveSession = null;
            this.ctx.job.fail(asError(error));
            throw error;
        }
        const pumpDone = this._pumpStreamingAudio(audio, response, markClosing).catch(async (error) => {
            // A source that fails after its session was cancelled must not tear
            // down, or fail, a session opened since.
            if (!this._owns(response))
                return;
            markClosing();
            if (this._cancelling === response) {
                this.ctx.job.fail(jobCancelled());
                return;
            }
            const teardown = this.addon?.endStreaming().catch(() => { });
            this.ctx.job.fail(asError(error));
            await teardown;
        });
        const responseDone = response.await();
        const done = Promise.race([
            Promise.allSettled([responseDone, pumpDone]).then(() => { }),
            abandoned,
        ])
            .then(() => liveSession.cancel)
            .then(() => {
            if (this._liveSession === liveSession)
                this._liveSession = null;
        });
        return {
            response,
            done,
            get closing() {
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
    _effectiveStreamingChunkMs(runChunkMs) {
        if (runChunkMs !== undefined && runChunkMs > 0)
            return runChunkMs;
        const loadChunkMs = this.params.streamingChunkMs;
        if (loadChunkMs !== undefined && loadChunkMs > 0)
            return loadChunkMs;
        return undefined;
    }
    /**
     * Nemotron's cache-aware encoder only runs at its trained chunk cadences;
     * the engine rejects any other `chunkMs` when the session opens. Reject it
     * here first, before a response is started, so the run settles with a
     * configuration error instead of a failed session start.
     */
    _assertNemotronChunkMs(chunkMs) {
        if (chunkMs === undefined)
            return;
        if (this.getBackendInfo()?.modelType !== "nemotron")
            return;
        if (constants_1.NEMOTRON_STREAMING_CHUNK_MS.includes(chunkMs))
            return;
        throw new error_1.QvacErrorAddonASRGgml({
            code: error_1.ERR_CODES_PARAKEET.INVALID_CONFIG,
            adds: `chunkMs ${chunkMs} is not supported by Nemotron streaming; use one of ${constants_1.NEMOTRON_STREAMING_CHUNK_MS.join(", ")} ms`,
        });
    }
    _validateStreamingOptions(opts) {
        for (const key of Object.keys(opts)) {
            if (!PARAKEET_STREAMING_OPT_KEYS.includes(key)) {
                throw new error_1.QvacErrorAddonASRGgml({
                    code: error_1.ERR_CODES_PARAKEET.INVALID_CONFIG,
                    adds: `${key} is not a valid parakeet streaming option`,
                });
            }
        }
        return opts;
    }
    async _pumpBatchAudio(audio, response, includeSpeakerProbabilities) {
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
        if (!this._owns(response))
            return;
        this.ctx.logger.debug("Sending end-of-input signal");
        await addon.append({
            type: constants_1.END_OF_INPUT,
            job: includeSpeakerProbabilities === undefined
                ? {}
                : { includeSpeakerProbabilities },
        });
    }
    async _pumpStreamingAudio(audio, response, markClosing) {
        const addon = this._requireAddon();
        this.ctx.logger.debug("Start pumping audio into duplex streaming session");
        for await (const chunk of audio) {
            // A cancelled session's source must not feed, or end, the next one.
            if (!this._owns(response))
                return;
            if (this._cancelling === response) {
                markClosing();
                this.ctx.job.fail(jobCancelled());
                return;
            }
            if (chunk.length === 0)
                continue;
            await addon.appendStreamingAudio(chunk);
        }
        markClosing();
        if (!this._owns(response))
            return;
        if (this._cancelling === response) {
            this.ctx.job.fail(jobCancelled());
            return;
        }
        this.ctx.logger.debug("Audio stream completed; closing duplex streaming session");
        await addon.endStreaming();
    }
    _buildConfigurationParams() {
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
    _createAddon(configurationParams) {
        this.ctx.logger.info("Creating Parakeet interface with configuration:", configurationParams);
        // eslint-disable-next-line @typescript-eslint/no-require-imports -- native binding is resolved lazily from package prebuilds.
        const binding = require("../../binding.js");
        return new parakeet_1.ParakeetInterface(binding, configurationParams, this._outputCallback.bind(this), this.ctx.logger.info.bind(this.ctx.logger));
    }
    _outputCallback(_addon, event, _jobId, data, error) {
        if (event === "Error") {
            this.ctx.job.fail(asError(error));
            return;
        }
        if (event === "Output") {
            if (Array.isArray(data) && data.length === 0)
                return;
            // The segment payload passes through untouched; a typed endOfTurn
            // event is additionally synthesized when the (last) segment carries
            // the model's end-of-utterance flag (double-signal).
            this.ctx.job.output(data);
            const segment = lastSegmentOf(data);
            if (segment?.isEndOfTurn === true &&
                segment.eotConfidence === undefined) {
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
            if (this.ctx.enableStats)
                this.ctx.job.end(data);
            else
                this.ctx.job.end();
        }
    }
    _requireAddon() {
        if (!this.addon) {
            throw new Error("Parakeet addon is not loaded");
        }
        return this.addon;
    }
}
exports.ParakeetDriver = ParakeetDriver;
