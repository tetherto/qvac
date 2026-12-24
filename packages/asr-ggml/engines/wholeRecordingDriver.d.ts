import type { QvacResponse } from "@qvac/infer-base";
import { ParakeetInterface, type ParakeetConfigurationParams } from "./parakeet/parakeet";
import type { ASRRunOutput, AudioInput, BackendInfo } from "../lib/types";
import type { ASRRunOptions, AsrDriver, DriverContext, EngineType, NormalizedAudioStream, StreamingSession } from "./types";
/**
 * Driver for the engines that transcribe a whole recording per request
 * (moss-transcribe and cohere-transcribe): one native job per `run()` through
 * the shared binding, no streaming and no native reload. An engine supplies
 * its config validation, its native configuration and its per-call job fields.
 */
export declare abstract class WholeRecordingDriver implements AsrDriver {
    abstract readonly engineType: EngineType;
    readonly supportsReload = false;
    addon?: ParakeetInterface;
    private progressFailed;
    /** Native cancellation started by a throwing progress callback. */
    private progressCancel;
    private onProgress?;
    protected readonly ctx: DriverContext;
    constructor(ctx: DriverContext);
    abstract validateConfig(): void;
    abstract _buildConfigurationParams(): ParakeetConfigurationParams;
    /** Validates the per-call options and returns the fields the job reads. */
    protected abstract _jobFields(options: ASRRunOptions | null): Record<string, unknown>;
    normalizeAudio(input: AudioInput): NormalizedAudioStream;
    load(): Promise<void>;
    unload(): Promise<void>;
    reload(): Promise<void>;
    cancelActive(jobId?: number): Promise<void>;
    status(): Promise<string>;
    getBackendInfo(): BackendInfo | null;
    run(audio: NormalizedAudioStream, options?: ASRRunOptions): Promise<QvacResponse<ASRRunOutput>>;
    /**
     * True while `response` is still the job this driver is serving. A
     * caller's audio source outlives its request: once the request is
     * cancelled, failed or replaced by a newer run, its pump must not append
     * to, complete or fail whatever job is current now.
     */
    private _owns;
    /**
     * A batch source threw (or end-of-input was refused) before its audio
     * reached native. Drop what it buffered, then fail it: the queue slot it
     * releases on settle must not hand the next run a half-filled buffer. A
     * request that was already cancelled or replaced has settled, and the
     * current job belongs to someone else, so its late failure is ignored.
     */
    private _abandonBatch;
    createStreamingSession(): Promise<StreamingSession>;
    _pumpBatchAudio(audio: NormalizedAudioStream, response: QvacResponse<ASRRunOutput>, job: Record<string, unknown>): Promise<void>;
    _createAddon(configurationParams: ParakeetConfigurationParams): ParakeetInterface;
    private _outputCallback;
    private _failProgress;
    private _requireAddon;
}
