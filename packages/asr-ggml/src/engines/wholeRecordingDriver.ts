import type { QvacResponse } from "@qvac/infer-base";

import {
  ParakeetInterface,
  type ParakeetBinding,
  type ParakeetConfigurationParams,
} from "./parakeet/parakeet";
import {
  ERR_CODES,
  ERR_CODES_PARAKEET,
  QvacErrorAddonASRGgml,
} from "../lib/error";
import { END_OF_INPUT } from "../lib/constants";
import { normalizeAudioStream } from "../lib/audio";
import type {
  ASRRunOutput,
  AudioInput,
  BackendInfo,
  MossTranscribeProgress,
} from "../lib/types";
import type {
  ASRRunOptions,
  AsrDriver,
  DriverContext,
  EngineType,
  NormalizedAudioStream,
  StreamingSession,
} from "./types";

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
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
 * Driver for the engines that transcribe a whole recording per request
 * (moss-transcribe and cohere-transcribe): one native job per `run()` through
 * the shared binding, no streaming and no native reload. An engine supplies
 * its config validation, its native configuration and its per-call job fields.
 */
export abstract class WholeRecordingDriver implements AsrDriver {
  abstract readonly engineType: EngineType;
  readonly supportsReload = false;

  addon?: ParakeetInterface;

  private progressFailed = false;
  /** Native cancellation started by a throwing progress callback. */
  private progressCancel: Promise<void> | null = null;
  private onProgress?: (progress: MossTranscribeProgress) => void;
  protected readonly ctx: DriverContext;

  constructor(ctx: DriverContext) {
    this.ctx = ctx;
  }

  abstract validateConfig(): void;
  abstract _buildConfigurationParams(): ParakeetConfigurationParams;
  /** Validates the per-call options and returns the fields the job reads. */
  protected abstract _jobFields(
    options: ASRRunOptions | null,
  ): Record<string, unknown>;

  normalizeAudio(input: AudioInput): NormalizedAudioStream {
    return normalizeAudioStream(input, "s16le");
  }

  async load(): Promise<void> {
    const configurationParams = this._buildConfigurationParams();
    this.ctx.logger.info(
      `Creating ${this.engineType} addon with configuration:`,
      configurationParams,
    );
    this.addon = this._createAddon(configurationParams);
    await this.addon.activate();
  }

  async unload(): Promise<void> {
    if (this.addon) await this.addon.destroyInstance();
  }

  reload(): Promise<void> {
    return Promise.reject(
      new QvacErrorAddonASRGgml({
        code: ERR_CODES.NOT_SUPPORTED,
        adds: `reload (${this.engineType})`,
      }),
    );
  }

  async cancelActive(jobId?: number): Promise<void> {
    this.onProgress = undefined;
    if (this.addon?.cancel) await this.addon.cancel(jobId);
    if (this.ctx.job.active) {
      this.ctx.job.fail(
        new QvacErrorAddonASRGgml(ERR_CODES_PARAKEET.JOB_CANCELLED),
      );
    }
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

  async run(
    audio: NormalizedAudioStream,
    options: ASRRunOptions = {},
  ): Promise<QvacResponse<ASRRunOutput>> {
    const job = this._jobFields(options);
    // A throwing progress callback cancels its native job asynchronously.
    // A request that started before that cancel landed would have its own
    // native job cancelled (or refused as busy), so wait for it first.
    if (this.progressCancel) await this.progressCancel;
    // A replaced request (`exclusiveRun: false`) may have buffered audio
    // that never reached native; it must not ride along with this one.
    if (this.ctx.job.active) this.addon?.discardBufferedAudio();
    const response = this.ctx.job.start() as QvacResponse<ASRRunOutput>;
    this.onProgress = options?.onProgress;
    this.progressFailed = false;
    void this._pumpBatchAudio(audio, response, job).catch((error: unknown) => {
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
    this.onProgress = undefined;
    this.addon?.discardBufferedAudio();
    this.ctx.job.fail(asError(error));
  }

  createStreamingSession(): Promise<StreamingSession> {
    return Promise.reject(
      new QvacErrorAddonASRGgml({
        code: ERR_CODES.NOT_SUPPORTED,
        adds: `runStreaming (${this.engineType} transcribes whole recordings; use run())`,
      }),
    );
  }

  async _pumpBatchAudio(
    audio: NormalizedAudioStream,
    response: QvacResponse<ASRRunOutput>,
    job: Record<string, unknown>,
  ): Promise<void> {
    const addon = this._requireAddon();
    for await (const chunk of audio) {
      // A cancelled, failed or replaced request's source must not feed the
      // buffer of the job that is current now.
      if (!this._owns(response)) return;
      await addon.append({ type: "audio", data: chunkBuffer(chunk) });
    }
    if (!this._owns(response)) return;
    await addon.append({ type: END_OF_INPUT, job });
  }

  _createAddon(
    configurationParams: ParakeetConfigurationParams,
  ): ParakeetInterface {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- native binding is resolved lazily from package prebuilds.
    const binding = require("../binding.js") as ParakeetBinding;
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
    if (event === "Progress") {
      const response = this.ctx.job.active;
      if (!response || !this.onProgress) return;
      try {
        this.onProgress(data as MossTranscribeProgress);
      } catch (callbackError) {
        this.progressFailed = true;
        this.onProgress = undefined;
        const cancelling = this._failProgress(response, callbackError);
        this.progressCancel = cancelling;
        void cancelling.finally(() => {
          if (this.progressCancel === cancelling) this.progressCancel = null;
        });
      }
      return;
    }
    if (event === "Error") {
      this.onProgress = undefined;
      this.ctx.job.fail(asError(error));
      return;
    }
    if (event === "Output") {
      if (this.progressFailed) return;
      this.ctx.job.output(data);
      return;
    }
    if (event === "JobEnded") {
      this.onProgress = undefined;
      if (this.ctx.enableStats) this.ctx.job.end(data);
      else this.ctx.job.end();
    }
  }

  private async _failProgress(
    response: QvacResponse<unknown>,
    error: unknown,
  ): Promise<void> {
    try {
      await this.addon?.cancel();
    } catch {
      // Preserve the consumer's callback error if cancellation also fails.
    } finally {
      // Cancellation is asynchronous: fail the request whose callback threw,
      // never one that started while it ran.
      if (this._owns(response)) this.ctx.job.fail(asError(error));
    }
  }

  private _requireAddon(): ParakeetInterface {
    if (!this.addon) {
      throw new Error(`${this.engineType} addon is not loaded`);
    }
    return this.addon;
  }
}
