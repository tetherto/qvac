export interface AddonLogger {
  error?: (message: string) => void;
  warn?: (message: string) => void;
  info?: (message: string) => void;
  debug?: (message: string) => void;
}

type NativeLoggerCallback = (priority: number, message: string) => void;

export interface ClassificationBinding {
  setLogger(callback: NativeLoggerCallback): void;
  createInstance(
    owner: ClassificationInterface,
    configurationParams: ClassificationConfigurationParams,
    outputCallback: ClassificationOutputCallback,
  ): object;
  activate(handle: unknown): void | Promise<void>;
  /**
   * False when rejected; true, or the job id under a job scheduler (WorldGround3D), when accepted.
   * The native addon returns the value at once; a stand-in may return a promise of it.
   */
  runJob(
    handle: unknown,
    input: ClassificationJob | ImageEmbeddingJob | StereoDepthJob | PoseJob | SegmentationJob | Ground3DJob,
  ): boolean | number | Promise<boolean | number>;
  cancel(handle: unknown): Promise<void>;
  destroyInstance(handle: unknown): void;
}

export interface ClassificationConfigurationParams {
  path: string;
  modelType?: "mobilenet" | "megaloc" | "bridgedepth" | "cleanpose" | "rtmdet-ins" | "worldground3d";
  /** WorldGround3D only: the bundle's text and mmproj GGUFs. */
  textModelPath?: string;
  mmprojPath?: string;
  config: {
    /** @deprecated Ignored. Native backend discovery is automatic. */
    backendsDir?: string;
    backend?: string;
    threads?: number;
  };
}

export interface ImageEmbeddingJob {
  type: "embedding";
  content: Uint8Array;
  width?: number;
  height?: number;
  channels?: 3;
}

export interface StereoDepthJob {
  type: "stereo";
  left: Uint8Array;
  right: Uint8Array;
  width?: number;
  height?: number;
  channels?: 3;
}

export interface ClassificationJob {
  type: "image";
  content: Uint8Array;
  width?: number;
  height?: number;
  channels?: 3;
  topK?: number;
}

export interface PoseJob {
  type: "pose";
  rgb: Float32Array;
  points: Float32Array;
  pixels: Int32Array;
  category: number;
  bankIndices?: Int32Array;
}

export interface SegmentationJob {
  type: "segment";
  content: Uint8Array;
  width?: number;
  height?: number;
  channels?: 3;
  scoreThreshold?: number;
  maxInstances?: number;
}

/**
 * One image and one WorldGround3D query. Visual prompts arrive flattened:
 * one type per prompt (0 point, 1 box) and its 2 or 4 coordinates in order.
 */
export interface Ground3DJob {
  type: "ground3d";
  content: Uint8Array;
  width?: number;
  height?: number;
  channels?: 3;
  queryKind: "category" | "referring" | "visual";
  text?: string;
  promptTypes?: Uint8Array;
  promptCoordinates?: Float64Array;
  units?: "norm1000" | "pixel";
  /** Row-major 3x3 K in source-image pixels. */
  intrinsics?: Float64Array;
  scoreThreshold?: number;
  topK?: number;
}

export type ClassificationOutputCallback = (
  addon: ClassificationInterface,
  event: unknown,
  data: unknown,
  error: unknown,
) => void;

export interface ClassificationInterfaceOptions {
  disableNativeLogger?: boolean;
}

export type MappedAddonEvent =
  | {
      type: "Error";
      data: unknown;
      error: unknown;
    }
  | {
      type: "LogMsg";
      data: unknown;
      error: null;
    }
  | {
      type: "JobEnded";
      data: unknown;
      error: null;
    }
  | {
      type: "Output";
      data: unknown[] | Float32Array;
      error: null;
    }
  | {
      type: string;
      data: unknown;
      error: unknown;
    };

// Native JsLogger is a process-wide singleton (static uv_async_t in
// addon-cpp); install its JS callback once, switch sinks per instance.
let loggerInstalled = false;
let activeLoggerSink: AddonLogger | null = null;

function ensureLoggerInstalled(binding: ClassificationBinding): void {
  if (loggerInstalled) return;
  const levels = ["error", "warn", "info", "debug"] as const;
  binding.setLogger((priority, message) => {
    const sink = activeLoggerSink;
    if (!sink) return;
    const level = levels[priority] || "info";
    // Invoke as a method on the sink — logger implementations such as
    // QvacLogger rely on `this` internally, so the call must not be
    // detached (a detached call would throw here and the log line would
    // be silently dropped by the catch).
    if (typeof sink[level] === "function") {
      try {
        sink[level](message);
      } catch {}
    }
  });
  loggerInstalled = true;
}

function setActiveLoggerSink(sink: AddonLogger): void {
  activeLoggerSink = sink;
}

function clearActiveLoggerSink(sink: AddonLogger): void {
  if (activeLoggerSink === sink) activeLoggerSink = null;
}

/**
 * Normalize a raw native event to `Output` / `Error` / `LogMsg` /
 * `JobEnded`, or `null` to drop. Keyed on payload shape because the
 * upstream JobRunner emits the stats trailer with a raw RTTI event
 * name (no `JobEnded` substring), so an array -> `Output` and a plain
 * object -> terminal `JobEnded`.
 */
export function mapAddonEvent(
  rawEvent: unknown,
  rawData: unknown,
  rawError: unknown,
): MappedAddonEvent | null {
  if (typeof rawEvent === "string") {
    if (rawEvent.includes("Error")) {
      return { type: "Error", data: rawData, error: rawError };
    }
    if (rawEvent.includes("LogMsg")) {
      return { type: "LogMsg", data: rawData, error: null };
    }
    if (rawEvent.includes("JobEnded")) {
      return { type: "JobEnded", data: rawData, error: null };
    }
    if (rawEvent.includes("JobStarted")) {
      return null;
    }
  }
  if (Array.isArray(rawData) || rawData instanceof Float32Array) {
    return { type: "Output", data: rawData, error: null };
  }
  if (rawData && typeof rawData === "object") {
    return { type: "JobEnded", data: rawData, error: null };
  }
  return {
    type: typeof rawEvent === "string" ? rawEvent : "Unknown",
    data: rawData,
    error: rawError,
  };
}

/**
 * Thin JS-to-native bridge owning one bare C++ instance handle. Lifecycle
 * lives in `index.js`, mirroring `LlamaInterface` / `LlmLlamacpp`.
 *
 * `opts.disableNativeLogger` controls whether the native LogMsg bridge is
 * armed for this instance; kept on a sibling arg so `configurationParams`
 * stays 1:1 with the C++ schema (no JS-only `__`-prefixed flags).
 */
export class ClassificationInterface {
  private readonly binding: ClassificationBinding;
  private handle: object | null;
  private readonly logger: AddonLogger | null;

  constructor(
    binding: ClassificationBinding,
    configurationParams: ClassificationConfigurationParams,
    outputCallback: ClassificationOutputCallback,
    logger: AddonLogger | null = null,
    opts: ClassificationInterfaceOptions = {},
  ) {
    this.binding = binding;
    this.handle = null;
    this.logger = logger;

    if (logger && typeof logger === "object" && !opts.disableNativeLogger) {
      ensureLoggerInstalled(binding);
      setActiveLoggerSink(logger);
    }

    this.handle = this.binding.createInstance(
      this,
      configurationParams,
      outputCallback,
    );
  }

  async activate(): Promise<void> {
    if (!this.handle) throw new Error("Classification addon is not initialized");
    await this.binding.activate(this.handle);
  }

  async runJob(input: ClassificationJob | ImageEmbeddingJob | StereoDepthJob | PoseJob | SegmentationJob | Ground3DJob): Promise<boolean> {
    if (!this.handle) throw new Error("Classification addon is not initialized");
    return Boolean(await this.binding.runJob(this.handle, input));
  }

  async cancel(): Promise<void> {
    if (!this.handle) return;
    await this.binding.cancel(this.handle);
  }

  unload(): Promise<void> {
    if (this.handle === null) return Promise.resolve();
    if (this.logger) clearActiveLoggerSink(this.logger);
    try {
      this.binding.destroyInstance(this.handle);
    } finally {
      this.handle = null;
    }
    return Promise.resolve();
  }
}

