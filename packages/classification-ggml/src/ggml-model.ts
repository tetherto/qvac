/* eslint-disable @typescript-eslint/no-require-imports -- Bare modules expose CommonJS exports. */
import fs = require("bare-fs");
import QvacLogger = require("@qvac/logging");
/* eslint-enable @typescript-eslint/no-require-imports */
import { createJobHandler, exclusiveRunQueue } from "@qvac/infer-base";
import {
  ClassificationInterface,
  mapAddonEvent,
  type ClassificationBinding,
  type Ground3DJob,
  type ImageEmbeddingJob,
  type PoseJob,
  type SegmentationJob,
  type StereoDepthJob,
} from "./addon";
import type { ImageClassifierLogger } from "./index";

/** Options shared by the GGUF models loaded through the native addon. */
export interface GgmlModelOptions {
  /** Local GGUF weights. Weights are not bundled. */
  modelPath: string;
  /** Exact GGML device name, such as CPU, CUDA0 or Vulkan0. Default: GPU, then CPU. */
  backend?: string;
  threads?: number;
  /** @deprecated Ignored. Native backend discovery is automatic. */
  backendsDir?: string;
  logger?: ImageClassifierLogger;
}

/** Raw RGB dimensions of an input. Omit for JPEG/PNG input. */
export interface RawRgbOptions {
  width: number;
  height: number;
  channels: 3;
}

export interface GgmlRuntimeStats {
  total_time_ms?: number;
  /** CPU=0, Metal=1, CUDA=2, Vulkan=3, OpenCL=4, other=99. */
  backend_id?: number;
  cpu_fallback_nodes?: number;
  weight_bytes?: number;
  compute_bytes?: number;
}

// The last four are WorldGround3D's; other models do not report them.
const STAT_KEYS = [
  "total_time_ms", "backend_id", "cpu_fallback_nodes", "weight_bytes", "compute_bytes",
  "prompt_tokens", "head_weight_bytes", "image_reused", "kept_image_bytes",
] as const;
// Keep in sync with GGML_MAX_N_THREADS in ggml.h and the fit.ts limit.
const MAX_THREADS = 512;

/**
 * Lifecycle shared by MegaLoc and BridgeDepth: option checks, lazy native load,
 * one job at a time, runtime stats, unload and destroy. A subclass names the
 * model and implements its own inference call on top of `runJob()`.
 */
export abstract class GgmlModel {
  readonly logger: ImageClassifierLogger;
  private addon: ClassificationInterface | null = null;
  private readonly job = createJobHandler({ cancel: () => this.addon?.cancel() });
  private readonly exclusive = exclusiveRunQueue();
  /** Settles once every cancel() issued so far has reached the native model. */
  private cancelling: Promise<void> | null = null;
  private destroyed = false;
  private stats: Partial<Record<(typeof STAT_KEYS)[number], number>> = {};
  private readonly options: GgmlModelOptions;

  /**
   * `name` starts every error message; `modelType` selects the native model;
   * `companionPaths` names the other GGUFs of a multi-file model, each passed
   * to the addon under its key.
   */
  protected constructor(
    private readonly name: string,
    private readonly modelType: "megaloc" | "bridgedepth" | "cleanpose" | "rtmdet-ins" | "worldground3d",
    options: GgmlModelOptions,
    private readonly companionPaths: Readonly<Record<string, string>> = {},
  ) {
    if (!options || typeof options.modelPath !== "string" || !options.modelPath) {
      throw new TypeError(`${name} modelPath is required`);
    }
    if (options.threads !== undefined &&
        (!Number.isInteger(options.threads) || options.threads < 1 || options.threads > MAX_THREADS)) {
      throw new RangeError(`${name} threads must be an integer between 1 and ${MAX_THREADS}`);
    }
    this.options = { ...options };
    this.logger = new QvacLogger(options.logger as QvacLogger.LoggerInterface);
  }

  getState() {
    return { configLoaded: this.addon !== null, destroyed: this.destroyed };
  }

  getRuntimeStats(): GgmlRuntimeStats {
    return { ...this.stats };
  }

  load(): Promise<void> {
    return this.exclusive(async () => {
      if (this.destroyed) throw new Error(`${this.name} has been destroyed`);
      if (this.addon) return;
      for (const path of [this.options.modelPath, ...Object.values(this.companionPaths)]) {
        if (!fs.existsSync(path)) {
          throw new Error(`${this.name} GGUF weights not found at: ${path}`);
        }
      }
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- native binding is loaded lazily.
      const binding = require("./binding") as ClassificationBinding;
      let addon: ClassificationInterface | null = null;
      try {
        addon = new ClassificationInterface(
          binding,
          { path: this.options.modelPath, modelType: this.modelType, ...this.companionPaths, config: {
            backend: this.options.backend,
            threads: this.options.threads,
            backendsDir: this.options.backendsDir,
          } },
          (_owner, event, data, error) => this.onEvent(event, data, error),
          this.logger,
          { disableNativeLogger: true },
        );
        await addon.activate();
        this.addon = addon;
      } catch (error) {
        await addon?.unload();
        throw error;
      }
    });
  }

  /**
   * Runs one job and returns `extract()` of what the addon emitted.
   * `jobName` names the job in the rejection message; `extract` returns null
   * for an output of the wrong shape, which rejects with `invalidMessage`.
   */
  protected runJob<T>(
    input: ImageEmbeddingJob | StereoDepthJob | PoseJob | SegmentationJob | Ground3DJob,
    jobName: string,
    extract: (collected: unknown) => T | null,
    invalidMessage: string,
  ): Promise<T> {
    return this.exclusive(async () => {
      if (!this.addon) throw new Error(`${this.name} is not loaded. Call load() first.`);
      // The native cancel targets the job slot, not a job: one still in
      // flight when this job is admitted would cancel it instead.
      while (this.cancelling) {
        await this.cancelling;
      }
      this.stats = {};
      const response = this.job.start();
      const pending = response.await();
      try {
        const accepted = await this.addon.runJob(input);
        if (!accepted) throw new Error(`${jobName} was rejected`);
      } catch (error) {
        this.job.fail(error as Error);
      }
      const result = extract(await pending);
      if (result === null) throw new Error(invalidMessage);
      return result;
    });
  }

  /**
   * Asks the native model to stop the job it is running; the job's promise
   * then rejects. Runs outside the job queue, so it is not held up by the
   * job it cancels; the next queued job starts only after the cancel has
   * reached the native model. A no-op when nothing is loaded or running.
   */
  protected cancelNative(): Promise<void> {
    if (!this.addon) {
      return Promise.resolve();
    }
    const cancel = this.addon.cancel();
    const settled = cancel.then(() => undefined, () => undefined);
    const all = this.cancelling ? Promise.all([this.cancelling, settled]).then(() => undefined) : settled;
    this.cancelling = all;
    void all.then(() => {
      if (this.cancelling === all) {
        this.cancelling = null;
      }
    });
    return cancel;
  }

  private onEvent(event: unknown, data: unknown, error: unknown) {
    const mapped = mapAddonEvent(event, data, error);
    if (!mapped) return;
    if (mapped.type === "Error") {
      this.job.fail(error instanceof Error ? error : new Error(String(error)));
    } else if (mapped.type === "Output") {
      this.job.output(mapped.data);
    } else if (mapped.type === "JobEnded") {
      if (data && typeof data === "object") {
        const values = data as Record<string, unknown>;
        this.stats = {};
        for (const key of STAT_KEYS) {
          if (typeof values[key] === "number") this.stats[key] = values[key];
        }
      }
      this.job.end();
    }
  }

  private async release() {
    if (this.addon) {
      await this.addon.cancel();
      await this.addon.unload();
      this.addon = null;
    }
    this.stats = {};
  }

  unload(): Promise<void> {
    return this.exclusive(() => this.release());
  }

  destroy(): Promise<void> {
    return this.exclusive(async () => {
      await this.release();
      this.destroyed = true;
    });
  }
}

/** Copies the raw RGB dimensions onto a job; JPEG/PNG input passes none. */
export function withRawRgb<J extends ImageEmbeddingJob | StereoDepthJob | SegmentationJob | Ground3DJob>(input: J, options?: RawRgbOptions): J {
  if (options) {
    if (options.width !== undefined) input.width = options.width;
    if (options.height !== undefined) input.height = options.height;
    if (options.channels !== undefined) input.channels = options.channels;
  }
  return input;
}
