/* eslint-disable @typescript-eslint/no-require-imports -- Bare modules and @qvac/logging expose CommonJS export shapes. */
import fs = require("bare-fs");
import env = require("bare-env");
import QvacLogger = require("@qvac/logging");
/* eslint-enable @typescript-eslint/no-require-imports */
import { createJobHandler, exclusiveRunQueue, type JobHandler } from "@qvac/infer-base";
import { MegaLoc } from "./megaloc";
export { MegaLoc, type MegaLocOptions, type ImageEmbeddingOptions, type MegaLocRuntimeStats } from "./megaloc";
import { BridgeDepth } from "./bridgedepth";
import { RtmDetIns } from "./rtmdet-ins";
import { CleanPose } from "./cleanpose";
import { WorldGround3D } from "./worldground3d";
export { CleanPose, type CleanPoseInput, type CleanPoseResult } from "./cleanpose";
import { assessFit } from "./fit";
export {
  assessFit,
  type ClassificationFitRequest,
  type ClassificationFitWorkload,
  type ClassificationFitStatus,
  type ClassificationFitDevice,
  type ClassificationFitStats,
  type ClassificationFitResult,
} from "./fit";
export {
  BridgeDepth,
  type BridgeDepthOptions,
  type StereoImageOptions,
  type DisparityResult,
  type BridgeDepthRuntimeStats,
} from "./bridgedepth";
export {
  RtmDetIns,
  type SegmentationOptions,
  type SegmentationResult,
  type SegmentedInstance,
} from "./rtmdet-ins";
export {
  WorldGround3D,
  type WorldGround3DOptions,
  type WorldGround3DRuntimeStats,
  type Ground3DPrompt,
  type Ground3DQuery,
  type Ground3DOptions,
  type Ground3DDetection,
  type Ground3DResult,
} from "./worldground3d";
import {
  ClassificationInterface,
  mapAddonEvent,
  type ClassificationBinding,
  type ClassificationConfigurationParams,
  type ClassificationInterfaceOptions,
  type ClassificationJob,
} from "./addon";

/**
 * Canonical labels emitted by the default 3-class MobileNetV3-Small model.
 * Kept permissive for future fine-tunes that ship different class names
 * via the GGUF `mobilenet.class_N` metadata.
 */
export type ClassificationLabel = string;

export interface ClassificationResult {
  /** Human-readable class label, sourced from the GGUF metadata (`mobilenet.class_N`). */
  label: ClassificationLabel;
  /** Softmax probability in `[0, 1]`. Values across all classes sum to approximately 1. */
  confidence: number;
}

export interface ClassifyOptions {
  /** If set, limits the returned list to the top-K classes. Default: all classes. */
  topK?: number;
  /** Width (pixels). Required when passing raw RGB bytes. */
  width?: number;
  /** Height (pixels). Required when passing raw RGB bytes. */
  height?: number;
  /** Channel count. Must be `3` when passing raw RGB bytes. */
  channels?: 3;
}

export interface ImageClassifierLogger {
  error?: (...args: unknown[]) => void;
  warn?: (...args: unknown[]) => void;
  info?: (...args: unknown[]) => void;
  debug?: (...args: unknown[]) => void;
  getLevel?: () => string;
}

export interface ImageClassifierOptions {
  /**
   * Absolute path to the FP16 GGUF weights file. Required unless
   * `QVAC_CLASSIFICATION_MODEL_PATH` is set. Through `@qvac/inference`, pass
   * `modelSrc: MOBILENETV3_3CLASS_V3_FP16` to `loadModel` instead.
   */
  modelPath?: string;
  /** Optional logger compatible with `@qvac/logging`. */
  logger?: ImageClassifierLogger;
  /**
   * When true, forwards native C++ log messages (`QLOG(...)` calls inside
   * the addon) to the JS `logger`. Disabled by default: the underlying
   * shared native logger singleton is not safe across rapid
   * create/destroy cycles. JS-level logging (`load()` / `classify()` info
   * lines from `index.js`) is always routed to `logger` regardless of
   * this flag.
   */
  nativeLogger?: boolean;
}

export interface ImageClassifierState {
  configLoaded: boolean;
  destroyed: boolean;
}

type RunExclusive = <T>(fn: () => Promise<T>) => Promise<T>;

const RUN_BUSY_ERROR_MESSAGE =
  "Cannot set new job: a job is already set or being processed";
const MODEL_PATH_REQUIRED =
  "MobileNet GGUF modelPath is required. Pass modelPath or set QVAC_CLASSIFICATION_MODEL_PATH.";

function resolveConfiguredModelPath(): string | undefined {
  const fromEnv = env.QVAC_CLASSIFICATION_MODEL_PATH;
  return typeof fromEnv === "string" && fromEnv.length > 0 ? fromEnv : undefined;
}

function getErrorMessage(error: unknown, fallback: string): string {
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message) return message;
  }
  return typeof error === "string" ? error : fallback;
}

/**
 * High-level classifier for MobileNetV3-Small 3-class image triage.
 *
 * ```js
 * const classifier = new ImageClassifier({ modelPath })
 * await classifier.load()
 * const result = await classifier.classify(jpegBuffer)
 * // [ { label: 'food', confidence: 0.93 }, ... ]
 * await classifier.unload()
 * ```
 */
export class ImageClassifier {
  readonly logger: ImageClassifierLogger;

  private readonly modelPath: string;
  private readonly nativeLogger: boolean;
  private addon: ClassificationInterface | null;
  private readonly job: JobHandler;
  private readonly runExclusive: RunExclusive;
  private hasActiveResponse: boolean;
  private state: ImageClassifierState;

  constructor(opts: ImageClassifierOptions = {}) {
    const { modelPath, logger = undefined, nativeLogger = false } = opts;
    this.modelPath = modelPath ?? resolveConfiguredModelPath() ?? "";
    this.logger = new QvacLogger(logger as QvacLogger.LoggerInterface);
    // Off by default: see `addon.js::_ensureLoggerInstalled` for the
    // process-wide JsLogger lifecycle that opt-in unlocks.
    this.nativeLogger = nativeLogger === true;
    this.addon = null;
    this.job = createJobHandler({ cancel: () => this.addon?.cancel() });
    this.runExclusive = exclusiveRunQueue() as RunExclusive;
    this.hasActiveResponse = false;
    this.state = { configLoaded: false, destroyed: false };
  }

  getState(): ImageClassifierState {
    return { ...this.state };
  }

  /** Loads the model and native resources. Idempotent. */
  async load(): Promise<void> {
    return this.runExclusive(async () => {
      if (this.state.configLoaded) return;
      await this.loadInternal();
      this.state.configLoaded = true;
      this.logger.info?.("ImageClassifier loaded");
    });
  }

  private async loadInternal(): Promise<void> {
    if (!this.modelPath) {
      throw new Error(MODEL_PATH_REQUIRED);
    }
    if (!fs.existsSync(this.modelPath)) {
      throw new Error(`MobileNet GGUF weights not found at: ${this.modelPath}`);
    }

    // configurationParams is the C++ schema 1:1. Keep it free of any
    // JS-only flags. The native-logger gate lives in the JS-side opts arg.
    const configurationParams: ClassificationConfigurationParams = {
      path: this.modelPath,
      config: {},
    };

    const disableNativeLogger =
      !this.nativeLogger || env.QVAC_CLASSIFICATION_DISABLE_NATIVE_LOGGER === "1";

    try {
      this.addon = this.createAddon(configurationParams, { disableNativeLogger });
      await this.addon.activate();
    } catch (loadError) {
      this.logger.error?.("Error during model load:", loadError);
      try {
        await this.addon?.unload?.();
      } catch {}
      this.addon = null;
      throw loadError;
    }
  }

  private createAddon(
    configurationParams: ClassificationConfigurationParams,
    opts: ClassificationInterfaceOptions,
  ): ClassificationInterface {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- native binding is resolved lazily from package prebuilds.
    const binding = require("./binding") as ClassificationBinding;
    return new ClassificationInterface(
      binding,
      configurationParams,
      this.addonOutputCallback.bind(this),
      this.logger,
      opts,
    );
  }

  /**
   * Classifies one image.
   *
   * @param imageInput JPEG/PNG buffer, or raw RGB bytes with
   *                                `options.width`, `options.height`, `options.channels=3`.
   * @param options
   * @returns sorted by `confidence` descending. Always returns all classes
   *          unless `options.topK` is set.
   */
  async classify(
    imageInput: Uint8Array,
    options: ClassifyOptions | undefined = undefined,
  ): Promise<ClassificationResult[]> {
    return this.runExclusive(() => this.classifyInternal(imageInput, options));
  }

  private async classifyInternal(
    imageInput: Uint8Array,
    options: ClassifyOptions | undefined,
  ): Promise<ClassificationResult[]> {
    if (!this.addon || !this.state.configLoaded) {
      throw new Error("Classifier not loaded. Call load() first.");
    }
    if (this.hasActiveResponse) {
      throw new Error(RUN_BUSY_ERROR_MESSAGE);
    }

    const job: ClassificationJob = { type: "image", content: imageInput };
    if (options) {
      if (options.width !== undefined) job.width = options.width;
      if (options.height !== undefined) job.height = options.height;
      if (options.channels !== undefined) job.channels = options.channels;
      if (options.topK !== undefined) job.topK = options.topK;
    }

    const response = this.job.start();

    let accepted: boolean;
    try {
      accepted = await this.addon.runJob(job);
    } catch (err) {
      this.job.fail(err as Error);
      throw err;
    }
    if (!accepted) {
      const err = new Error("Classification job was rejected by the native runner");
      this.job.fail(err);
      throw err;
    }

    this.hasActiveResponse = true;
    const collected: unknown = await response.await().finally(() => {
      this.hasActiveResponse = false;
    });
    // QvacResponse collects each Output event into an array; classify
    // emits exactly one, so unwrap to preserve the public shape.
    return Array.isArray(collected) && Array.isArray(collected[0])
      ? (collected[0] as ClassificationResult[])
      : (collected as ClassificationResult[]);
  }

  private handleAddonOutputEvent(
    eventType: unknown,
    data: unknown,
    error: unknown,
  ): void {
    if (eventType === "LogMsg") {
      const msg =
        typeof data === "string"
          ? data
          : getErrorMessage(data, JSON.stringify(data));
      this.logger.info?.(msg);
      return;
    }
    if (eventType === "Error") {
      const err =
        error instanceof Error
          ? error
          : new Error(getErrorMessage(error, "Classification failed"));
      this.job.fail(err);
    } else if (eventType === "Output") {
      this.job.output(data);
    } else if (eventType === "JobEnded") {
      this.job.end();
    }
  }

  private addonOutputCallback(
    _addon: ClassificationInterface,
    event: unknown,
    data: unknown,
    error: unknown,
  ): void {
    const mapped = mapAddonEvent(event, data, error);
    if (mapped === null) return;
    this.handleAddonOutputEvent(mapped.type, mapped.data, mapped.error);
  }

  /** Idempotent. Cancels any in-flight job before destroying the handle. */
  async unload(): Promise<void> {
    return this.runExclusive(async () => {
      try {
        if (this.addon?.cancel) await this.addon.cancel();
      } catch {}
      if (this.job.active) {
        this.job.fail(new Error("Model was unloaded"));
      }
      this.hasActiveResponse = false;
      if (this.addon) {
        await this.addon.unload();
        this.addon = null;
      }
      this.state.configLoaded = false;
    });
  }

  /** Releases native resources and marks this instance as destroyed. */
  async destroy(): Promise<void> {
    await this.unload();
    this.state.destroyed = true;
  }
}

export default ImageClassifier;

const cjsExports = ImageClassifier as typeof ImageClassifier & {
  ImageClassifier?: typeof ImageClassifier;
  MegaLoc?: typeof MegaLoc;
  BridgeDepth?: typeof BridgeDepth;
  RtmDetIns?: typeof RtmDetIns;
  CleanPose?: typeof CleanPose;
  WorldGround3D?: typeof WorldGround3D;
  assessFit?: typeof assessFit;
};
cjsExports.ImageClassifier = ImageClassifier;
cjsExports.MegaLoc = MegaLoc;
cjsExports.BridgeDepth = BridgeDepth;
cjsExports.RtmDetIns = RtmDetIns;
cjsExports.CleanPose = CleanPose;
cjsExports.WorldGround3D = WorldGround3D;
cjsExports.assessFit = assessFit;
module.exports = cjsExports;

