/* eslint-disable @typescript-eslint/no-require-imports -- Bare modules and @qvac/logging expose CommonJS export shapes. */
import QvacLogger = require("@qvac/logging");
/* eslint-enable @typescript-eslint/no-require-imports */
import {
  QvacResponse,
  createJobHandler,
  exclusiveRunQueue,
  type JobHandler,
} from "@qvac/infer-base";

import {
  TranslationInterface,
  errorMessage,
  type TranslationConfigurationParams,
} from "./marian";
import { IndicProcessor } from "./third-party/indic-processor";

/**
 * Opus-MT-style target-language tokens for specific Bergamot language pairs,
 * passed to the addon as its `target_prefix`. The Firefox Translations en→pt
 * model is a multi-variant export that expects an explicit `>>por<<` token
 * selecting Portuguese output; without it the model can mistranslate or echo a
 * variant token. The addon puts the token on every sentence and wrapped
 * segment it decodes and strips an echoed one from the output. Keyed by
 * `"srcLang:dstLang"`.
 */
const BERGAMOT_TARGET_TOKEN_BY_PAIR: Record<string, string> = {
  "en:pt": ">>por<<",
};

function isAbsoluteModelPath(modelPath: string): boolean {
  return (
    modelPath.startsWith("/") ||
    /^[A-Za-z]:[\\/]/.test(modelPath) ||
    modelPath.startsWith("\\\\")
  );
}

/**
 * Accepts `targetPrefix` as an alias of `target_prefix`; the snake_case key
 * wins when both are set, like the GPU keys.
 */
function normalizeTargetPrefixAlias(config: Record<string, unknown>): void {
  if (config.target_prefix === undefined && config.targetPrefix !== undefined) {
    config.target_prefix = config.targetPrefix;
  }
  delete config.targetPrefix;
  if (config.target_prefix !== undefined && typeof config.target_prefix !== "string") {
    throw new TypeError("target_prefix must be a string");
  }
}

function normalizeGpuAliases(config: Record<string, unknown>): void {
  for (const [canonical, alias] of [
    ["use_gpu", "useGPU"],
    ["gpu_backend", "gpuBackend"],
    ["gpu_device", "gpuDevice"],
    ["op_offload_min_batch", "opOffloadMinBatch"],
  ]) {
    if (config[canonical] === undefined && config[alias] !== undefined) {
      config[canonical] = config[alias];
    }
    delete config[alias];
  }
}

interface QvacResponseHandlers {
  cancelHandler: () => Promise<void>;
  signal?: AbortSignal;
}

class QvacIndicTransResponse extends QvacResponse<string> {
  private readonly processor: IndicProcessor;
  private readonly dstLang: string;

  /**
   * Creates an instance of QvacIndicTransResponse.
   */
  constructor(
    processor: IndicProcessor,
    dstLang: string,
    handlers: QvacResponseHandlers,
  ) {
    super(handlers);
    this.processor = processor;
    this.dstLang = dstLang;
  }

  onCancel(callback: () => void) {
    return super.onCancel(callback);
  }

  onError(callback: (error: Error) => void) {
    return super.onError(callback);
  }

  onFinish(callback?: (result: string[]) => void) {
    return super.onFinish(callback);
  }

  onUpdate(callback: (data: string) => void) {
    return super.onUpdate((data) => {
      const [postProcessedText] = this.processor.postprocessBatch(
        [data],
        this.dstLang,
      );
      return callback(postProcessedText);
    });
  }

  async *iterate(): AsyncIterableIterator<string> {
    for await (const output of super.iterate()) {
      const [postProcessedText] = this.processor.postprocessBatch(
        [output],
        this.dstLang,
      );
      yield postProcessedText;
    }
  }
}

// Aliases for the namespace types: the class expression's inner name shadows
// the outer `TranslationNmtcpp` binding, so the body cannot qualify them.
type TranslationNmtcppArgs = TranslationNmtcpp.TranslationNmtcppArgs;
type TranslationNmtcppConfig = TranslationNmtcpp.TranslationNmtcppConfig;
type TranslationNmtcppFiles = TranslationNmtcpp.TranslationNmtcppFiles;
type TranslationNmtcppParams = TranslationNmtcpp.TranslationNmtcppParams;
type TranslationNmtcppModelTypes = TranslationNmtcpp.TranslationNmtcppModelTypes;
type InferenceClientState = TranslationNmtcpp.InferenceClientState;
type TranslationResponse = TranslationNmtcpp.TranslationResponse;

/**
 * Public instance surface of a translation model. Kept as an interface (public
 * members only) so the published type stays structural — emitting the class
 * type would leak private fields and reject consumer mocks.
 */
interface TranslationNmtcpp {
  /**
   * Returns the current state of the inference client.
   */
  getState(): InferenceClientState;
  /**
   * Loads the model. If already loaded, unloads first. Rejects after
   * `destroy()` — destruction is permanent; create a new instance instead.
   */
  load(): Promise<void>;
  /**
   * Runs inference on the given input. Serialized through completion — the
   * next `run()`/`runBatch()` job starts only after the returned response
   * has settled (finished, failed, or been cancelled).
   */
  run(input: string): Promise<TranslationResponse>;
  /**
   * Translates multiple texts in a single batch for better performance.
   * Serialized with `run()` through the same queue.
   */
  runBatch(texts: string[]): Promise<string[]>;
  /**
   * Unloads the model and frees resources.
   */
  unload(): Promise<void>;
  /**
   * Destroys the model permanently.
   */
  destroy(): Promise<void>;
  /**
   * Returns the name of the compute backend that load() actually selected,
   * or one of the sentinels "Unloaded", "Bergamot-CPU", "CPU". Open-ended
   * device names like "Vulkan0", "OpenCL", "Metal" are also possible.
   *
   * Return-type note: `(string & {})` keeps the literal sentinels
   * IDE-completable. Plain `'Unloaded' | ... | string` collapses to `string`
   * via TypeScript's union absorption rule.
   */
  getActiveBackendName(): "Unloaded" | "Bergamot-CPU" | "CPU" | (string & {});
  /**
   * Returns the human-readable device description for the active GPU backend
   * (e.g. 'NVIDIA GeForce RTX 5070', 'Intel(R) UHD Graphics').
   * Returns '' when no GPU backend is loaded or model is unloaded.
   */
  getActiveBackendDescription(): string;
}

/**
 * Static/constructor surface — what `module.exports` itself provides.
 */
interface TranslationNmtcppConstructor {
  new (args: TranslationNmtcppArgs): TranslationNmtcpp;
  /**
   * Assess a model before loading it, using current device memory. Concurrent
   * calls run one at a time. A model or vocabulary that cannot be read, no
   * usable device, or a malformed request rejects.
   */
  assessFit(request: TranslationNmtcpp.FitRequest): Promise<TranslationNmtcpp.FitResult>;
  /**
   * Available model types for translation
   */
  readonly ModelTypes: TranslationNmtcppModelTypes;
}

/**
 * TranslationNmtcpp implementation for Marian/IndicTrans/Bergamot translation models
 */
const TranslationNmtcpp: TranslationNmtcppConstructor = class TranslationNmtcpp {
  /**
   * Available model types for translation
   */
  static readonly ModelTypes: TranslationNmtcppModelTypes = {
    IndicTrans: "IndicTrans",
    Bergamot: "Bergamot",
  };

  static async assessFit(
    request: TranslationNmtcpp.FitRequest,
  ): Promise<TranslationNmtcpp.FitResult> {
    if (
      !request ||
      !request.files ||
      typeof request.files.model !== "string" ||
      !isAbsoluteModelPath(request.files.model)
    ) {
      throw new TypeError("files.model must be an absolute path");
    }
    if (request.files.pivotModel && !isAbsoluteModelPath(request.files.pivotModel)) {
      throw new TypeError("files.pivotModel must be an absolute path");
    }
    const modelType = request.config?.modelType;
    if (modelType !== "IndicTrans" && modelType !== "Bergamot") {
      throw new TypeError("config.modelType must be IndicTrans or Bergamot");
    }
    if (
      modelType === "IndicTrans" &&
      (request.config["main-gpu"] !== undefined ||
        request.config.main_gpu !== undefined)
    ) {
      // The fitter cannot follow a main-gpu selection.
      return { status: "unknown", devices: [], stats: {} };
    }
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- native binding is resolved lazily.
    const binding = require("./binding") as {
      assessFit?: (input: TranslationNmtcpp.FitRequest) => Promise<TranslationNmtcpp.FitResult>;
    };
    if (typeof binding.assessFit !== "function") {
      throw new Error("the translation-nmtcpp prebuild does not expose assessFit");
    }
    const config = { ...request.config };
    normalizeGpuAliases(config);
    return await binding.assessFit({
      ...request,
      config,
    });
  }

  private readonly opts: { stats?: boolean };
  readonly logger: QvacLogger;
  private addon: TranslationInterface | null;
  private state: InferenceClientState;
  private readonly _modelType: string | undefined;
  private readonly _files: TranslationNmtcppFiles;
  private readonly _config: Record<string, unknown>;
  private readonly _params: TranslationNmtcppParams;
  private readonly _pivotConfig: Record<string, unknown>;
  private readonly _job: JobHandler;
  private readonly _run: ReturnType<typeof exclusiveRunQueue>;

  /**
   * Creates an instance of TranslationNmtcpp.
   */
  constructor({
    files,
    params,
    config = {} as TranslationNmtcppConfig,
    logger = null,
    opts = {},
  }: TranslationNmtcppArgs) {
    this.opts = opts;
    this.logger = new QvacLogger(logger as QvacLogger.LoggerInterface);
    this.addon = null;

    this.state = {
      configLoaded: false,
      weightsLoaded: false,
      destroyed: false,
    };

    const { modelType, pivotConfig, ...additionalConfig } = config;

    this._modelType = modelType;

    if (this._modelType === "Opus") {
      throw new Error(
        "ModelTypes.Opus has been deprecated. Use ModelTypes.Bergamot instead. " +
          "Bergamot covers European language pairs and supports pivot translation for non-English pairs via PivotTranslationModel.",
      );
    }

    this._files = files;
    this._config = additionalConfig;
    this._params = params;
    this._pivotConfig = pivotConfig || {};
    this._job = createJobHandler({ cancel: () => this.addon!.cancel() });
    this._run = exclusiveRunQueue();
  }

  /**
   * Returns the current state of the inference client.
   */
  getState(): InferenceClientState {
    return this.state;
  }

  /**
   * Loads the model. If already loaded, unloads first. Rejects after
   * `destroy()` — destruction is permanent; create a new instance instead.
   */
  async load(): Promise<void> {
    if (this.state.destroyed) {
      throw new Error(
        "Model has been destroyed. Create a new instance to load again.",
      );
    }

    if (this.state.configLoaded || this.state.weightsLoaded) {
      this.logger.info("Reload requested - unloading existing model first");
      await this.unload();
    }

    await this._load();
  }

  /**
   * Runs inference on the given input. Serialized through completion — the
   * queue slot is held until the returned response settles, so a following
   * `run()`/`runBatch()` cannot replace an in-flight job.
   * @param input - Text to translate
   */
  async run(input: string): Promise<TranslationResponse> {
    return new Promise<TranslationResponse>((resolve, reject) => {
      void this._run(async () => {
        let response: TranslationResponse;
        try {
          response = await this._runInternal(input);
        } catch (err) {
          reject(err instanceof Error ? err : new Error(errorMessage(err)));
          return;
        }
        resolve(response);
        await (response.await() as Promise<unknown>).catch(() => {});
      });
    });
  }

  /**
   * Unloads the model and frees resources.
   */
  async unload(): Promise<void> {
    if (this.addon) {
      await this.addon.destroy();
      this.addon = null;
    }
    this.state.configLoaded = false;
    this.state.weightsLoaded = false;
  }

  /**
   * Destroys the model permanently.
   */
  async destroy(): Promise<void> {
    await this.unload();
    this.state.destroyed = true;
  }

  /**
   * Returns the name of the currently-loaded non-CPU backend (e.g. 'Vulkan0',
   * 'OpenCL', 'Metal'), or a sentinel:
   *   - 'Unloaded'     — model is not loaded
   *   - 'Bergamot-CPU' — Bergamot model (CPU-only by design)
   *   - 'CPU'          — GGML backend loaded, only CPU backend registered
   */
  getActiveBackendName(): "Unloaded" | "Bergamot-CPU" | "CPU" | (string & {}) {
    if (!this.addon) {
      return "Unloaded";
    }
    return this.addon.getActiveBackendName();
  }

  /**
   * Returns the human-readable device description for the active GPU backend
   * (e.g. 'NVIDIA GeForce RTX 5070', 'Intel(R) UHD Graphics').
   * Returns '' when no GPU backend is loaded or model is unloaded.
   */
  getActiveBackendDescription(): string {
    if (!this.addon) {
      return "";
    }
    return this.addon.getActiveBackendDescription();
  }

  /**
   * Checks if this is a Bergamot model
   */
  private _isBergamotModel(): boolean {
    return this._modelType === TranslationNmtcpp.ModelTypes.Bergamot;
  }

  /**
   * Configures Bergamot-specific parameters
   */
  private _configureBergamotModel(
    configurationParams: TranslationConfigurationParams,
  ): void {
    if (!this._isBergamotModel()) return;

    const vocabConfig: Record<string, unknown> = {};
    if (this._files.srcVocab) {
      vocabConfig.src_vocab = this._files.srcVocab;
    }
    if (this._files.dstVocab) {
      vocabConfig.dst_vocab = this._files.dstVocab;
    }

    if (Object.keys(vocabConfig).length > 0) {
      configurationParams.config = {
        ...configurationParams.config,
        ...vocabConfig,
      };
    }

    if (this._files.pivotModel) {
      const pivotConfig: { path: string; config: Record<string, unknown> } = {
        path: this._files.pivotModel,
        config: { ...this._pivotConfig },
      };
      normalizeTargetPrefixAlias(pivotConfig.config);

      if (this._files.pivotSrcVocab) {
        pivotConfig.config.src_vocab = this._files.pivotSrcVocab;
      }
      if (this._files.pivotDstVocab) {
        pivotConfig.config.dst_vocab = this._files.pivotDstVocab;
      }

      configurationParams.config = {
        ...configurationParams.config,
        pivotModel: pivotConfig,
      };
    }
  }

  private _createAddon(
    configurationParams: TranslationConfigurationParams,
  ): TranslationInterface {
    return new TranslationInterface(
      configurationParams,
      this._addonOutputCallback.bind(this),
      this.logger,
    );
  }

  private async _load(): Promise<void> {
    const otherConfig: Record<string, unknown> = { ...this._config };
    let mainGpu = otherConfig["main-gpu"] ?? otherConfig.main_gpu;
    if (
      otherConfig["main-gpu"] !== undefined &&
      otherConfig.main_gpu !== undefined
    ) {
      throw new TypeError("Use only one of main-gpu and main_gpu");
    }
    if (
      otherConfig["main-gpu"] !== undefined ||
      otherConfig.main_gpu !== undefined
    ) {
      if (typeof mainGpu === "string") {
        mainGpu = /^[+-]?\d+$/.test(mainGpu)
          ? Number(mainGpu)
          : mainGpu.toLowerCase();
      }
      if (
        mainGpu !== "dedicated" &&
        mainGpu !== "integrated" &&
        !(
          typeof mainGpu === "number" &&
          Number.isInteger(mainGpu) &&
          mainGpu >= -2147483648 &&
          mainGpu <= 2147483647
        )
      ) {
        throw new TypeError(
          "main-gpu must be a 32-bit integer registry index, 'dedicated', or 'integrated'",
        );
      }
      if (
        ["gpu_backend", "gpuBackend", "gpu_device", "gpuDevice"].some(
          (key) => otherConfig[key] !== undefined,
        )
      ) {
        throw new TypeError(
          "main-gpu cannot be combined with legacy GPU selectors",
        );
      }
      otherConfig["main-gpu"] = mainGpu;
      delete otherConfig.main_gpu;
    }

    // Accept camelCase aliases for the GPU keys so the config object can
    // stay consistent with backendsDir/openclCacheDir. The C++ binding
    // expects snake_case (mirrors nmt_context_params field names), so we
    // translate camelCase → snake_case here. snake_case takes precedence
    // when both are present (explicit user choice wins over alias).
    normalizeGpuAliases(otherConfig);
    normalizeTargetPrefixAlias(otherConfig);
    if (this._isBergamotModel() && otherConfig.target_prefix === undefined) {
      const targetToken =
        BERGAMOT_TARGET_TOKEN_BY_PAIR[
          `${this._params.srcLang}:${this._params.dstLang}`
        ];
      if (targetToken) {
        otherConfig.target_prefix = targetToken;
      }
    }

    const configurationParams: TranslationConfigurationParams = {
      path: this._files.model,
      config: otherConfig,
    };

    this._configureBergamotModel(configurationParams);

    this.addon = this._createAddon(configurationParams);
    try {
      await this.addon.activate();
    } catch (err) {
      // A failed activation must not leak the native instance or keep the
      // global C++ → JS logger bridge registered; destroy() releases both.
      try {
        await this.addon.destroy();
      } catch (cleanupErr) {
        this.logger.warn(
          "translation-nmtcpp: cleanup after failed activation failed: " +
            errorMessage(cleanupErr),
        );
      }
      this.addon = null;
      throw err;
    }
    this.state.configLoaded = true;
    this.state.weightsLoaded = true;
  }

  /**
   * Handles IndicTrans model translation
   */
  private async _runIndicTrans(input: string): Promise<TranslationResponse> {
    const processor = new IndicProcessor();
    const [processedText] = processor.preprocessBatch(
      [input],
      this._params.srcLang,
      this._params.dstLang,
    );

    const response = new QvacIndicTransResponse(processor, this._params.dstLang, {
      cancelHandler: () => this.addon!.cancel(),
    });
    this._job.startWith(response);

    try {
      await this.addon!.runJob({
        type: "text",
        input: processedText,
      });
    } catch (err) {
      this._job.fail(err as Error);
      throw err;
    }

    return response as unknown as TranslationResponse;
  }

  /**
   * Creates a response with output post-processing for language prefixes
   */
  private _createStandardResponse(): QvacResponse<string> {
    const response = new QvacResponse<string>({
      cancelHandler: () => this.addon!.cancel(),
    });

    const originalOnUpdate = response.onUpdate.bind(response);
    response.onUpdate = function (callback: (data: string) => void) {
      return originalOnUpdate((data) => {
        const cleanedData = data.replace(/^>>[a-z]+\s*<<\s*/i, "");
        return callback(cleanedData);
      });
    };

    return response;
  }

  /**
   * Handles standard model translation (Bergamot)
   */
  private async _runStandardTranslation(
    input: string,
  ): Promise<TranslationResponse> {
    const response = this._createStandardResponse();
    this._job.startWith(response);

    try {
      await this.addon!.runJob({ type: "text", input });
    } catch (err) {
      this._job.fail(err as Error);
      throw err;
    }

    return response as unknown as TranslationResponse;
  }

  private async _runInternal(input: string): Promise<TranslationResponse> {
    if (!this.addon) {
      throw new Error("Model not loaded. Call load() first.");
    }
    if (this._modelType === TranslationNmtcpp.ModelTypes.IndicTrans) {
      return this._runIndicTrans(input);
    }
    return this._runStandardTranslation(input);
  }

  /**
   * Translates multiple texts in a single batch for better performance.
   * Serialized with `run()` through the same exclusive queue — the batch
   * holds the queue slot until its results are delivered.
   *
   * @param texts - Array of texts to translate
   * @returns Array of translated texts (same order as input)
   */
  async runBatch(texts: string[]): Promise<string[]> {
    return this._run(() => this._runBatchInternal(texts)) as Promise<string[]>;
  }

  private async _runBatchInternal(texts: string[]): Promise<string[]> {
    if (!this.addon) {
      throw new Error("Model not loaded. Call load() first.");
    }

    if (!Array.isArray(texts)) {
      throw new Error("Input must be an array of strings");
    }

    let processedTexts = texts;
    let processor: IndicProcessor | null = null;

    if (this._modelType === TranslationNmtcpp.ModelTypes.IndicTrans) {
      processor = new IndicProcessor();
      processedTexts = processor.preprocessBatch(
        texts,
        this._params.srcLang,
        this._params.dstLang,
      );
    }

    const response = this._job.start();

    const resultPromise = new Promise<string[]>((resolve, reject) => {
      response
        .onFinish((result: string[][]) => {
          const [batchResults] = result;
          if (
            this._modelType === TranslationNmtcpp.ModelTypes.IndicTrans &&
            processor
          ) {
            resolve(processor.postprocessBatch(batchResults, this._params.dstLang));
          } else {
            const cleanedResults = batchResults.map((text) =>
              text.replace(/^>>[a-z]+\s*<<\s*/i, ""),
            );
            resolve(cleanedResults);
          }
        })
        .onError((error) => {
          reject(error);
        });
    });

    try {
      await this.addon.runJob({ type: "sequences", input: processedTexts });
    } catch (err) {
      // Fails the active response; resultPromise rejects via its onError.
      this._job.fail(err as Error);
    }

    return resultPromise;
  }

  private _addonOutputCallback(
    _addon: unknown,
    event: string,
    data: unknown,
    error: unknown,
  ): void {
    const isStatsObject =
      typeof data === "object" &&
      data !== null &&
      !Array.isArray(data) &&
      Object.keys(data).some((k) => k.endsWith("TPS"));

    if (isStatsObject) {
      this._job.end(this.opts?.stats ? data : null);
      return;
    }

    if (event.includes("Error")) {
      this._job.fail(error as Error);
      return;
    }

    if (typeof data === "string" || Array.isArray(data)) {
      this._job.output(data);
    }
  }
};

/**
 * Public types, merged with the `TranslationNmtcpp` value for the `export =`
 * consumers. Must stay types-only so tsc emits no runtime code for it and
 * `module.exports` remains the bare class.
 */
// eslint-disable-next-line @typescript-eslint/no-namespace -- class/namespace merging is the only way to type a constructor-first CommonJS export.
namespace TranslationNmtcpp {
  export interface FitRequest {
    files: TranslationNmtcppFiles;
    config: TranslationNmtcppConfig;
    /** Additional free memory to reserve, in bytes. */
    marginBytes?: number;
  }

  /**
   * `unknown` is a load with no reliable verdict: a `main-gpu` selection,
   * memory that cannot be read, no CPU device for the host row, or a load
   * between the allowance and the source bytes.
   */
  export type FitStatus = "fits" | "does-not-fit" | "unknown";

  export interface FitDevice {
    /** The PCI bus ID when the backend reports one, the device name otherwise. */
    id: string;
    name: string;
    /** Memory the host owns: the host CPU, and a GPU that shares the host's memory. */
    unified: boolean;
    /** The weight-load allowance on the selected device; the staged source bytes on the host. */
    usedBytes: number;
    freeBytes: number;
    totalBytes: number;
  }

  export type FitStats = Record<string, never>;

  export interface FitResult {
    status: FitStatus;
    /**
     * The selected GPU, then the host CPU, which stages a discrete GPU's source
     * bytes. One CPU row for a load on the CPU, and none for `unknown`.
     */
    devices: FitDevice[];
    stats: FitStats;
  }

  export interface TranslationNmtcppFiles {
    model: string;
    srcVocab?: string;
    dstVocab?: string;
    pivotModel?: string;
    pivotSrcVocab?: string;
    pivotDstVocab?: string;
  }

  export interface TranslationNmtcppParams {
    dstLang: string;
    srcLang: string;
    [key: string]: unknown;
  }

  export interface TranslationNmtcppArgs {
    files: TranslationNmtcppFiles;
    params: TranslationNmtcppParams;
    config?: TranslationNmtcppConfig;
    logger?: unknown;
    opts?: { stats?: boolean };
    [key: string]: unknown;
  }

  export interface TranslationNmtcppModelTypes {
    readonly IndicTrans: "IndicTrans";
    readonly Bergamot: "Bergamot";
  }

  export interface TranslationNmtcppConfig {
    modelType: TranslationNmtcppModelTypes[keyof TranslationNmtcppModelTypes];
    pivotConfig?: Record<string, unknown>;

    /**
     * Enable an eligible Vulkan, Metal, OpenCL, or CUDA compute backend.
     * Bergamot is CPU-only by design — this flag is a no-op for that backend.
     *
     * `use_gpu` mirrors the C-struct field (`nmt_context_params::use_gpu`)
     * and is the primary key. `useGPU` is the camelCase alias matching the
     * sibling-addon convention (caps acronym). Both forms are accepted; if
     * both are set, `use_gpu` takes precedence.
     * @default false
     */
    use_gpu?: boolean;
    useGPU?: boolean;

    /**
     * Case-insensitive substring filter over eligible ggml device names when selecting
     * a compute backend (e.g. "vulkan", "vulkan0", "opencl", "metal"). When set,
     * replaces the default gated selector with a single explicit pass.
     * Any explicit selector resolving to OpenCL bypasses the build-time USE_OPENCL guard.
     *
     * `gpu_backend` mirrors the C-struct field and is the primary key.
     * `gpuBackend` is the camelCase alias matching the sibling-addon convention.
     * Both forms are accepted; if both are set, `gpu_backend` takes precedence.
     */
    gpu_backend?: string;
    gpuBackend?: string;

    /** Raw ggml registry index or GPU class. Requires use_gpu/useGPU.
     * Unsupported devices fall back to CPU; out-of-range indices warn and auto-select.
     * Cannot be combined with gpu_backend/gpu_device or their camelCase aliases.
     */
    "main-gpu"?: number | string;
    /** Alias for main-gpu; specifying both keys is rejected. */
    main_gpu?: number | string;

    /**
     * Ordinal within the matching compute devices. Defaults to 0.
     * Example: { gpu_backend: "vulkan", gpu_device: 1 } → second Vulkan adapter.
     *
     * `gpu_device` mirrors the C struct and is the primary key.
     * `gpuDevice` is the camelCase alias.
     * If both are set, `gpu_device` takes precedence.
     */
    gpu_device?: number;
    gpuDevice?: number;

    /**
     * Path to the directory containing backend shared libraries
     * (libqvac-ggml-vulkan.so, etc.). Defaults to the ones @qvac/fabric ships,
     * which it locates itself next to its runtime.
     */
    backendsDir?: string;

    /**
     * Android-only. Writable directory for the OpenCL JIT kernel cache.
     * Forwarded to the backend via GGML_OPENCL_CACHE_DIR. Always provide an
     * app-writable path when exercising OpenCL on Android.
     */
    openclCacheDir?: string;

    /**
     * Bergamot only. Target-language tag the model picks its output language
     * from, such as `"##PT"` for a TranslatePsy Nano en-xx pack. Bergamot
     * decodes each sentence, and each 127-token segment of a long sentence,
     * on its own, so the addon splits and wraps every input the same way and
     * puts the tag on each piece; a tag written once at the start of an input
     * would only reach its first sentence. An input that starts with its own
     * tag of the same form (`##XX`, or `>>xxx<<`) keeps that tag on all of
     * its pieces instead. A tag the model echoes is stripped from the output.
     * Set automatically to `">>por<<"` for en→pt. Read once at `load()`.
     *
     * `targetPrefix` is the camelCase alias; `target_prefix` wins when both
     * are set.
     */
    target_prefix?: string;
    targetPrefix?: string;

    [key: string]: unknown;
  }

  export interface InferenceClientState {
    configLoaded: boolean;
    weightsLoaded: boolean;
    destroyed: boolean;
  }

  /**
   * Stats returned via `response.stats` when the addon is constructed with
   * `opts.stats = true`. Field set differs by backend:
   *
   * - Bergamot emits: `totalTokens`, `totalTime`, `decodeTime`, `TPS`.
   * - GGML/IndicTrans emits the above plus `encodeTime` and `TTFT`.
   *
   * Units:
   * - `totalTime`, `encodeTime`, `decodeTime` — seconds (double).
   * - `TTFT` (Time-To-First-Token) — milliseconds (double).
   * - `TPS` (Tokens-Per-Second) — tokens / second (double).
   * - `totalTokens` — integer count.
   *
   * Note: pivot translations may emit keys prefixed with the model name
   * (e.g. `"BERGAMOT : ->TPS"`). This interface models the non-pivot shape.
   */
  export interface RuntimeStats {
    totalTokens: number;
    totalTime: number;
    decodeTime: number;
    TPS: number;
    encodeTime?: number;
    TTFT?: number;
  }

  /**
   * Response returned by `run()`: the public `QvacResponse<string>` surface
   * plus typed access to `stats`. `stats` is `{}` until the run finishes and
   * is only populated when the model was constructed with `opts.stats = true`
   * (narrow with e.g. `'TPS' in response.stats`).
   */
  export type TranslationResponse = Omit<QvacResponse<string>, never> & {
    readonly stats: RuntimeStats | Record<string, never>;
  };
}

export = TranslationNmtcpp;
