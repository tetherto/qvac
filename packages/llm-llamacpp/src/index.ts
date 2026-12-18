/* eslint-disable @typescript-eslint/no-require-imports -- Bare modules and @qvac/logging expose CommonJS export shapes. */
import fs = require("bare-fs");
import path = require("bare-path");
import QvacLogger = require("@qvac/logging");
import BatchHandler = require("./batchHandler");
/* eslint-enable @typescript-eslint/no-require-imports */
import { createJobHandler, exclusiveRunQueue, QvacResponse, type JobHandler } from "@qvac/infer-base";
import { LlamaInterface, mapAddonEvent } from "./addon";
import {
  assessFit as assessFitImpl,
  type LlamaFitDevice,
  type LlamaFitRequest,
  type LlamaFitResult,
  type LlamaFitStats,
  type LlamaFitStatus,
  type LlamaFitUnknownReason
} from "./fit";
import type * as AddonModule from "./addon";

const { runBusyError } = BatchHandler;

type BareEventMap = Record<string | symbol, unknown[]>;

/** Aliases: inside the namespace, `QvacResponse` resolves to its own member. */
type InferQvacResponse = QvacResponse;
type InferQvacResponseOf<Output> = QvacResponse<Output>;

/** Aliases so the class expression's body can name the namespace types below. */
type BatchPrompt = LlmLlamacpp.BatchPrompt;
type BatchResponse = LlmLlamacpp.BatchResponse;
type CalcTokensInput = LlmLlamacpp.CalcTokensInput;
type TokenLogprobs = LlmLlamacpp.TokenLogprobs;
type RunResponse = LlmLlamacpp.RunResponse;
type FinetuneHandle = LlmLlamacpp.FinetuneHandle;
type FinetuneOptions = LlmLlamacpp.FinetuneOptions;
type FinetuneProgressStats = LlmLlamacpp.FinetuneProgressStats;
type GenerationParams = LlmLlamacpp.GenerationParams;
type LlamaConfig = LlmLlamacpp.LlamaConfig;
type LlmLlamacppArgs = LlmLlamacpp.LlmLlamacppArgs;
type Message = LlmLlamacpp.Message;
type RunOptions = LlmLlamacpp.RunOptions;
type UserMediaMessage = LlmLlamacpp.UserMediaMessage;
type UserTextMessage = LlmLlamacpp.UserTextMessage;

/** `exclusiveRunQueue()` is published as `Promise<any>`; keep it generic here. */
type RunExclusive = <T>(fn: () => Promise<T>) => Promise<T>;

interface NormalizedRunOptions {
  prefill: boolean;
  generationParams: GenerationParams | undefined;
  cacheKey: string | undefined;
  ephemeral: boolean;
  baseCacheKey: string | undefined;
  rejectWhenBusy: boolean | undefined;
}

type FinetuneParamsPayload = Omit<FinetuneOptions, "validation"> & {
  validation?: LlmLlamacpp.FinetuneValidation;
  validationSplit?: number;
  useEvalDatasetForValidation?: boolean;
  evalDatasetPath?: string;
};

/** Destination for a job's tagged native events; `finetune` marks the adapter. */
interface JobSink {
  finetune?: boolean;
  updateOutput(data: unknown): void;
  updateStats(stats: unknown): void;
  emit?(event: string, data: unknown): boolean;
  logprobs?: unknown[];
  ended(result?: unknown): void;
  failed(error: Error): void;
}

function normalizeRunOptions(runOptions: unknown): NormalizedRunOptions {
  if (runOptions === undefined) {
    return {
      prefill: false,
      generationParams: undefined,
      cacheKey: undefined,
      ephemeral: false,
      baseCacheKey: undefined,
      rejectWhenBusy: undefined,
    };
  }

  if (!runOptions || typeof runOptions !== "object" || Array.isArray(runOptions)) {
    throw new TypeError("Run options must be an object when provided");
  }

  const options = runOptions as RunOptions;

  if (options.prefill !== undefined && typeof options.prefill !== "boolean") {
    throw new TypeError("prefill must be a boolean when provided");
  }

  if (
    options.generationParams !== undefined &&
    (typeof options.generationParams !== "object" ||
      options.generationParams === null ||
      Array.isArray(options.generationParams))
  ) {
    throw new TypeError("generationParams must be a plain object when provided");
  }

  if (options.cacheKey !== undefined && typeof options.cacheKey !== "string") {
    throw new TypeError("cacheKey must be a string when provided");
  }

  if ((options as { saveCacheToDisk?: unknown }).saveCacheToDisk !== undefined) {
    throw new TypeError(
      "saveCacheToDisk was removed: a cached conversation stays in memory and is written to " +
        "its cacheKey file when it is set aside, evicted or the model unloads; call " +
        "saveCache(cacheKey) to write it now, or set ephemeral: true to never write it",
    );
  }

  if (options.ephemeral !== undefined && typeof options.ephemeral !== "boolean") {
    throw new TypeError("ephemeral must be a boolean when provided");
  }

  if (options.baseCacheKey !== undefined && typeof options.baseCacheKey !== "string") {
    throw new TypeError("baseCacheKey must be a string when provided");
  }

  if (options.rejectWhenBusy !== undefined && typeof options.rejectWhenBusy !== "boolean") {
    throw new TypeError("rejectWhenBusy must be a boolean when provided");
  }

  return {
    prefill: options.prefill === true,
    generationParams: normalizeGenerationParams(options.generationParams),
    cacheKey: options.cacheKey,
    ephemeral: options.ephemeral === true,
    baseCacheKey: options.baseCacheKey,
    // Left undefined when unset so admission falls back to the instance default.
    rejectWhenBusy: options.rejectWhenBusy,
  };
}

// Malformed parts (null, non-objects) are not byte media: they pass through
// untouched so the native validator rejects them with `InvalidInputFormat`.
function isByteMediaPart(
  part: unknown,
): part is { type: "media"; content: Uint8Array } {
  const candidate = part as { type?: unknown; content?: unknown } | null;
  return (
    candidate !== null &&
    typeof candidate === "object" &&
    candidate.type === "media" &&
    candidate.content instanceof Uint8Array
  );
}

function promptToAddonMessages(
  prompt: Message[],
  runOptions?: RunOptions,
): AddonModule.AddonRunJobMessage[] {
  if (!Array.isArray(prompt)) {
    throw new TypeError("Prompt input must be Message[]");
  }

  const { prefill, generationParams, cacheKey, ephemeral, baseCacheKey } =
    normalizeRunOptions(runOptions);

  if (generationParams?.continue_final_message === true) {
    const turns = prompt.filter((message) => message?.type !== "function");
    const last = turns.at(-1) as UserTextMessage | undefined;
    if (last?.role !== "assistant") {
      throw new TypeError(
        "generationParams.continue_final_message requires the last message to be an assistant message",
      );
    }
    // A native refusal would reset the resident KV state of a request without a cacheKey.
    if (Array.isArray(last.tool_calls) && last.tool_calls.length > 0) {
      throw new TypeError("generationParams.continue_final_message cannot continue a message with tool_calls");
    }
    const hasText = Array.isArray(last.content)
      ? last.content.some((part) => part?.type === "text" && typeof part.text === "string" && part.text !== "")
      : typeof last.content === "string" && last.content.length > 0;
    if (!hasText) {
      throw new TypeError("generationParams.continue_final_message cannot continue a message with empty content");
    }
  }

  // Only ever JSON-serialized into the addon's text message: a byte-buffer
  // media part reaches the native side path-less, bound to the hoisted buffer
  // by position, so the wire shape is wider than the public `Message` type.
  const textMessages: unknown[] = [];
  const mediaItems: Uint8Array[] = [];

  for (const message of prompt) {
    const media = message as UserMediaMessage;
    if (media.role === "user" && media.type === "media" && media.content instanceof Uint8Array) {
      mediaItems.push(media.content);
      textMessages.push({ ...media, content: "" });
      continue;
    }

    // Ordered parts: hoist each media part's bytes next to the other media
    // messages and leave a path-less part behind. The native side records the
    // plan in marker order, so the bytes still bind to the right markers.
    const text = message as UserTextMessage;
    if (Array.isArray(text.content)) {
      textMessages.push({
        ...text,
        content: text.content.map((part) => {
          if (isByteMediaPart(part)) {
            mediaItems.push(part.content);
            return { type: "media" };
          }
          return part;
        }),
      });
      continue;
    }

    textMessages.push(message);
  }

  const promptMessages: AddonModule.AddonRunJobMessage[] = [];

  for (const mediaData of mediaItems) {
    promptMessages.push({ type: "media", content: mediaData });
  }

  promptMessages.push({
    type: "text",
    input: JSON.stringify(textMessages),
    prefill,
    generationParams,
    cacheKey,
    ephemeral,
    baseCacheKey,
  });

  return promptMessages;
}

// Every key the addon binding reads. Mirrors GENERATION_PARAM_HANDLERS in
// `addon/src/handlers/GenerationParamHandlers.cpp`, which pulls each key it
// knows by name and ignores the rest of the object. Keep the two in sync when
// a param is added.
const GENERATION_PARAM_KEYS: ReadonlySet<string> = new Set([
  "temp",
  "top_p",
  "top_k",
  "predict",
  "seed",
  "frequency_penalty",
  "presence_penalty",
  "repeat_penalty",
  "grammar",
  "json_schema",
  "tool_choice",
  "parallel_tool_calls",
  "reasoning_budget",
  "reasoning_effort",
  "continue_final_message",
  "top_logprobs",
]);

const REASONING_EFFORT_LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
// Mirrors K_MAX_TOP_LOGPROBS in `addon/src/model-interface/TokenLogprobs.hpp`.
const MAX_TOP_LOGPROBS = 50;

// Normalizes the per-request `generationParams.json_schema` field. The
// addon binding expects a string; callers commonly pass a plain object
// (a JSON Schema literal) for ergonomics, so we stringify it here. Also
// validates the mutual exclusion with `grammar`, since enforcing it at
// the JS boundary gives a clearer error than letting the C++ throw.
function normalizeGenerationParams(
  generationParams: GenerationParams | undefined,
): GenerationParams | undefined {
  if (generationParams === undefined) return undefined;

  // TypeScript rejects an unknown key on an object literal, so this only ever
  // fires for JavaScript callers and for objects built up dynamically. Those
  // used to be dropped in silence: a near miss like `n_predict` for `predict`
  // ran with the load-time default and looked like the override had applied.
  //
  // `Reflect.ownKeys`, not `Object.keys`: the addon reads each parameter with
  // a named get that walks the prototype chain, so a non-enumerable own key
  // would pass an `Object.keys` check and still be applied. Symbol keys are
  // skipped because a named get cannot reach them.
  const source = generationParams as Record<string, unknown>;
  const unknownKeys = Reflect.ownKeys(source).filter(
    (key): key is string => typeof key === "string" && !GENERATION_PARAM_KEYS.has(key),
  );
  if (unknownKeys.length > 0) {
    throw new TypeError(
      `generationParams has unknown ${unknownKeys.length === 1 ? "key" : "keys"}: ` +
        `${unknownKeys.join(", ")}. Valid keys are ` +
        `${[...GENERATION_PARAM_KEYS].join(", ")}`,
    );
  }

  // Hand the addon a null-prototype copy carrying only own known keys. Both
  // halves matter: copying own keys only means a polluted `Object.prototype`
  // cannot smuggle a value past the check above, and the null prototype means
  // the addon's named get has nowhere else to look.
  const params = Object.create(null) as Record<string, unknown>;
  for (const key of GENERATION_PARAM_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
    const value = source[key];
    if (value !== undefined) params[key] = value;
  }
  const sanitized = params as GenerationParams;

  if (
    sanitized.tool_choice !== undefined &&
    (typeof sanitized.tool_choice !== "string" || sanitized.tool_choice.length === 0)
  ) {
    throw new TypeError(
      'generationParams.tool_choice must be "auto", "none", "required" or a declared function name',
    );
  }

  if (
    sanitized.parallel_tool_calls !== undefined &&
    typeof sanitized.parallel_tool_calls !== "boolean"
  ) {
    throw new TypeError("generationParams.parallel_tool_calls must be a boolean when provided");
  }

  if (
    sanitized.reasoning_effort !== undefined &&
    !REASONING_EFFORT_LEVELS.includes(sanitized.reasoning_effort)
  ) {
    throw new TypeError(
      `generationParams.reasoning_effort must be one of: ${REASONING_EFFORT_LEVELS.join(", ")}`,
    );
  }

  if (
    sanitized.continue_final_message !== undefined &&
    typeof sanitized.continue_final_message !== "boolean"
  ) {
    throw new TypeError("generationParams.continue_final_message must be a boolean when provided");
  }

  if (
    sanitized.top_logprobs !== undefined &&
    (!Number.isInteger(sanitized.top_logprobs) ||
      sanitized.top_logprobs < 1 ||
      sanitized.top_logprobs > MAX_TOP_LOGPROBS)
  ) {
    throw new TypeError(
      `generationParams.top_logprobs must be an integer from 1 to ${MAX_TOP_LOGPROBS}`,
    );
  }

  const hasGrammar = typeof sanitized.grammar === "string" && sanitized.grammar.length > 0;
  const hasJsonSchema =
    sanitized.json_schema !== undefined &&
    sanitized.json_schema !== null &&
    !(typeof sanitized.json_schema === "string" && sanitized.json_schema.length === 0);

  if (hasGrammar && hasJsonSchema) {
    throw new TypeError(
      "generationParams.grammar and generationParams.json_schema are mutually exclusive",
    );
  }

  // A caller grammar takes precedence over the template's tool-call grammar, so
  // demanding a tool call while also constraining the output to something else
  // can never be satisfied. The addon does reject it, but only from inside the
  // prefill, where the failure also discards the active KV cache session — so
  // reject it here, alongside the analogous grammar/json_schema pair.
  const demandsToolCall =
    typeof sanitized.tool_choice === "string" &&
    sanitized.tool_choice !== "auto" &&
    sanitized.tool_choice !== "none";

  if (demandsToolCall && (hasGrammar || hasJsonSchema)) {
    throw new TypeError(
      'generationParams.tool_choice "required" or a function name cannot be combined with ' +
        "generationParams.grammar or generationParams.json_schema",
    );
  }

  // The grammar would constrain the continuation from its start, not from after the kept text.
  if (sanitized.continue_final_message === true && (hasGrammar || hasJsonSchema || demandsToolCall)) {
    throw new TypeError(
      "generationParams.continue_final_message cannot be combined with generationParams.grammar, " +
        'generationParams.json_schema or a tool_choice of "required" or a function name',
    );
  }

  if (!hasJsonSchema) return sanitized;

  let jsonSchemaString: string;
  if (typeof sanitized.json_schema === "string") {
    jsonSchemaString = sanitized.json_schema;
  } else if (typeof sanitized.json_schema === "object" && !Array.isArray(sanitized.json_schema)) {
    try {
      jsonSchemaString = JSON.stringify(sanitized.json_schema);
    } catch (err) {
      throw new TypeError(
        "generationParams.json_schema is not JSON-serializable: " + (err as Error).message,
      );
    }
  } else {
    throw new TypeError(
      "generationParams.json_schema must be a JSON Schema object or a JSON Schema string",
    );
  }

  params.json_schema = jsonSchemaString;
  return sanitized;
}

const VALIDATION_TYPES = ["none", "split", "dataset"];
const DEFAULT_VALIDATION_FRACTION = 0.05;
/// Upper bound for `parallel`, mirroring K_MAX_PARALLEL_WORKERS in
/// addon/src/addon/AddonJs.hpp — the engine's own n_seq_max ceiling
/// (LLAMA_MAX_SEQ in qvac-fabric). Keep the two in sync.
const MAX_PARALLEL = 256;

function normalizeFinetuneParams(opts: FinetuneOptions): FinetuneParamsPayload {
  const validation = opts.validation;
  if (Object.prototype.hasOwnProperty.call(opts, "evalDatasetPath")) {
    throw new Error(
      "Top-level evalDatasetPath is no longer supported. Use validation.path with validation.type set to 'dataset'.",
    );
  }
  if (
    validation === null ||
    validation === undefined ||
    typeof validation !== "object" ||
    !("type" in validation)
  ) {
    throw new Error(
      "Finetuning options must include validation: { type: 'none' | 'split' | 'dataset'[, fraction?: number][, path?: string] }. " +
        "Example: validation: { type: 'split', fraction: 0.05 }, validation: { type: 'dataset', path: './eval.jsonl' }, or validation: { type: 'none' }.",
    );
  }
  const out: FinetuneParamsPayload = { ...opts };
  const type = validation.type;
  if (!VALIDATION_TYPES.includes(type)) {
    throw new Error(`validation.type must be one of ${VALIDATION_TYPES.join(", ")}; got: ${type}`);
  }
  if (type === "none") {
    out.validationSplit = 0;
    out.useEvalDatasetForValidation = false;
    delete out.evalDatasetPath;
  } else if (type === "split") {
    const fraction = validation.fraction ?? DEFAULT_VALIDATION_FRACTION;
    out.validationSplit = Math.max(0, Math.min(1, Number(fraction)));
    out.useEvalDatasetForValidation = false;
    delete out.evalDatasetPath;
  } else {
    const evalPath = validation.path;
    if (!evalPath || typeof evalPath !== "string" || evalPath.trim() === "") {
      throw new Error(
        "validation.type is 'dataset' but no path is provided. Set validation.path to the eval dataset file path (e.g. validation: { type: 'dataset', path: './eval.jsonl' }).",
      );
    }
    if (evalPath === opts.trainDatasetDir) {
      throw new Error(
        "validation.type is 'dataset' but validation.path is the same as trainDatasetDir. Provide a separate eval dataset path.",
      );
    }
    out.evalDatasetPath = evalPath;
    out.validationSplit = 0;
    out.useEvalDatasetForValidation = true;
  }
  delete out.validation;
  return out;
}

/**
 * Validates the single model path. For a sharded GGUF, pass only the first
 * shard; Fabric discovers the remaining shards. Weight streaming is unsupported.
 */
function validateModelPath(files: string[]): string {
  if (!Array.isArray(files) || files.length === 0) {
    throw new TypeError("files.model must contain one absolute model path");
  }
  if (files.length !== 1) {
    throw new TypeError(
      "Weight streaming is no longer supported. Pass only one path in files.model; " +
        "for a sharded model, pass only the first shard path. Do not pass a tensor-name file.",
    );
  }
  if (typeof files[0] !== "string" || files[0].length === 0 || !path.isAbsolute(files[0])) {
    throw new TypeError("files.model[0] must be an absolute path string; weight buffers are not supported");
  }
  if (files[0].endsWith(".tensors.txt")) {
    throw new TypeError("Weight streaming is no longer supported. Pass the first GGUF shard path, not a tensor-name file.");
  }
  return files[0];
}

// Replace media Uint8Array contents with a small summary so the logger never
// asks V8 to JSON.stringify multi-MB binary blobs.
function sanitizePromptForLog(prompt: Message[]): unknown {
  if (!Array.isArray(prompt)) return prompt;
  return prompt.map((msg) => {
    const media = msg as UserMediaMessage;
    if (media && media.type === "media" && media.content instanceof Uint8Array) {
      return { ...media, content: `[Uint8Array byteLength=${media.content.byteLength}]` };
    }
    const text = msg as UserTextMessage;
    if (Array.isArray(text?.content)) {
      return {
        ...text,
        content: text.content.map((part) =>
          isByteMediaPart(part)
            ? { ...part, content: `[Uint8Array byteLength=${part.content.byteLength}]` }
            : part,
        ),
      };
    }
    return msg;
  });
}

// An interface rather than the class type, so private fields stay out of the
// generated declarations.
interface LlmLlamacpp {
  /** The engine interface, or `null` before `load()` and after `unload()`. Advanced/test access only. */
  addon: LlmLlamacpp.Addon | null;
  opts: { stats?: boolean };
  logger: QvacLogger;
  state: { configLoaded: boolean };

  load(): Promise<void>;
  /**
   * Run inference. When the model was loaded with `config.parallel >= 2`,
   * multiple `run()` calls may be concurrently in flight (continuous
   * batching): separate top-level calls are decoded together across slots,
   * and each call returns an independent `QvacResponse` that receives only
   * its own output tokens and stats. A call at capacity throws an `Error` with `code === 'RUN_BUSY'`
   * when the effective `rejectWhenBusy` policy is `true` (the default for
   * `parallel: 1`), and queues until a slot frees when it is `false` (the
   * default for `parallel >= 2`). Use `response.cancel()` to cancel just
   * that call's job or batch group.
   */
  run(prompt: Message[], runOptions?: RunOptions): Promise<LlmLlamacpp.RunResponse>;
  run(prompt: (Message[] | BatchPrompt)[]): Promise<BatchResponse>;
  finetune(finetuningOptions: FinetuneOptions): Promise<FinetuneHandle>;
  /**
   * Global cancel: stops every job live at the moment of the call — in-flight
   * and queued, across all concurrent `run()` calls — plus any finetuning in
   * progress (its pause checkpoint is removed so the next `finetune()` starts
   * fresh). For cancelling a single request or batch group, use
   * `response.cancel()` on that call's response instead. Resolves once the
   * cancelled work has stopped, so a following `run()` is not refused as busy.
   */
  cancel(): Promise<void>;
  pause(): Promise<void>;
  unload(): Promise<void>;
  /**
   * Write the conversation kept in memory for `cacheKey` to that file now.
   * Waits for a request running on that key, not one still queued, so read a
   * response to the end first. Writes only when the file lacks turns, and
   * rejects when nothing is cached under the key or the write fails (the
   * conversation then stays in memory, still unsaved).
   */
  saveCache(cacheKey: string): Promise<void>;
  /**
   * Drop the conversation kept in memory for `cacheKey` without writing it,
   * so no later eviction or unload writes it. Waits for a request running on
   * that key. The file, if one was written, is left alone: delete it too to
   * remove the conversation from disk.
   */
  discardCache(cacheKey: string): Promise<void>;
  /**
   * Tokens `input` takes on the loaded model, without running it. `text`
   * alone is counted raw, with no chat template and no BOS. With `history` or
   * `tools` the conversation, `text` (even empty) appended as the last user
   * turn, is rendered by the chat template as the opening request of a fresh
   * conversation, with BOS and the generation prompt, as `run()` renders it.
   * Tools the template leaves out are not counted. `tools` alone has no
   * message to render and rejects, as `run()` does. Never queues behind
   * `run()`: it reads only load-time state. A wrong-typed argument rejects
   * with `TypeError`, and before `load()` it rejects with `Model is not
   * loaded`. Other invalid input, a media message included, rejects with code
   * `InvalidArgument`; a conversation the chat template cannot render fails
   * as it would in `run()`.
   */
  calcTokens(input: CalcTokensInput): Promise<number>;
  getState(): { configLoaded: boolean };
}

interface LlmLlamacppConstructor {
  new (args: LlmLlamacppArgs): LlmLlamacpp;
  readonly prototype: LlmLlamacpp;
  /** Validates and returns the single absolute model path; split models require the first shard. */
  readonly validateModelPath: typeof validateModelPath;
  readonly assessFit: typeof assessFitImpl;
}

/** LLM client wrapping LlamaInterface for inference, finetuning, and pause/resume. */
const LlmLlamacpp: LlmLlamacppConstructor = class LlmLlamacpp {
  static readonly validateModelPath = validateModelPath;
  static readonly assessFit = assessFitImpl;
  // Attached for tests; untyped because `typeof QvacResponse` is not nameable by consumers.
  static readonly QvacResponse = QvacResponse;

  addon: LlamaInterface | null;
  opts: { stats?: boolean; rejectWhenBusy?: boolean };
  logger: QvacLogger;
  state: { configLoaded: boolean };

  private readonly _modelPath: string;
  private readonly _projectionModelPath: string;
  private readonly _config: LlamaConfig | undefined;
  private readonly _finetuneJob: JobHandler;
  private readonly _run: RunExclusive;
  private readonly _maxConcurrency: number;
  private readonly _rejectWhenBusy: boolean;
  private readonly _jobSinks: Map<number, JobSink>;
  private readonly _batchHandler: BatchHandler;
  private readonly _pendingCleanup: Set<LlamaInterface>;
  private _checkpointSaveDir: string | null;

  constructor({ files, config, logger = null, opts = {} }: LlmLlamacppArgs) {
    this._modelPath = validateModelPath(files?.model);
    if (files.projectionModel !== undefined) {
      if (typeof files.projectionModel !== "string" || files.projectionModel.length === 0) {
        throw new TypeError("files.projectionModel must be an absolute path string");
      }
      if (!path.isAbsolute(files.projectionModel)) {
        throw new TypeError(
          `files.projectionModel must be an absolute path (got: ${files.projectionModel})`,
        );
      }
    }
    this._projectionModelPath = files.projectionModel || "";
    this._config = config;
    this.logger = new QvacLogger(logger as QvacLogger.LoggerInterface);
    this.opts = opts;
    // Finetune-only response holder. Tagged finetune events reach it through
    // the _finetuneSink adapter registered in _jobSinks under the exclusive
    // job's native id; inference never touches this handler.
    // Lazy deref + optional chain: safe before `_load()` and after `unload()`.
    this._finetuneJob = createJobHandler({ cancel: () => this.addon?.cancel() });
    this._run = exclusiveRunQueue() as RunExclusive;
    this.addon = null;
    this._pendingCleanup = new Set();
    this._checkpointSaveDir = null;
    // Concurrency is the caller's configured `parallel` (n_seq_max); values
    // >= 2 enable multi-job routing. Fixed for the model's lifetime, so it is
    // derived once here rather than queried from the loaded model. The 1..256
    // range mirrors the native K_MAX_PARALLEL_WORKERS contract in createInstance
    // (addon/src/addon/AddonJs.hpp) — keep the two in sync. 256 is the
    // engine's own n_seq_max ceiling (LLAMA_MAX_SEQ in qvac-fabric).
    if (config?.parallel !== undefined) {
      const parallel = Number(config.parallel);
      if (
        !/^[0-9]+$/.test(String(config.parallel)) ||
        !Number.isSafeInteger(parallel) ||
        parallel < 1 ||
        parallel > MAX_PARALLEL
      ) {
        throw new TypeError(`parallel must be an integer between 1 and ${MAX_PARALLEL}`);
      }
      this._maxConcurrency = parallel;
    } else {
      this._maxConcurrency = 1;
    }
    /// Admission policy when at capacity: true throws RUN_BUSY, false lets the
    /// native multi-job scheduler admit/queue it. Overridable per call via
    /// `runOptions.rejectWhenBusy` (batch runs derive one group policy from
    /// their items' runOptions). Defaults to throwing on the sequential
    /// path (`parallel: 1`, backward compat) and to queueing when the
    /// multi-job scheduler is active (`parallel >= 2`).
    if (opts?.rejectWhenBusy !== undefined && typeof opts.rejectWhenBusy !== "boolean") {
      throw new TypeError("opts.rejectWhenBusy must be a boolean when provided");
    }
    this._rejectWhenBusy = opts?.rejectWhenBusy ?? this._maxConcurrency === 1;
    /// Maps the native-assigned jobId → response for active concurrent requests.
    this._jobSinks = new Map();
    this._batchHandler = new BatchHandler({
      parsePrompt: (prompt, runOptions) => {
        // Own keys only, as a single run reads them.
        if (normalizeGenerationParams(runOptions?.generationParams)?.top_logprobs !== undefined) {
          throw new TypeError("generationParams.top_logprobs is not supported in a batch run()");
        }
        return promptToAddonMessages(prompt, runOptions);
      },
      cancelHandler: (jobId: number | null) => this.addon?.cancelJob(jobId as number),
      runJob: (items) => (this.addon as LlamaInterface).runJob(items),
    });
    this.state = { configLoaded: false };
  }

  load(): Promise<void> {
    return this._run(async () => {
      if (this.state.configLoaded) return;
      await this._load();
      this.state.configLoaded = true;
    });
  }

  private async _load(): Promise<void> {
    this.logger.info("Starting model load");
    const configurationParams = {
      path: this._modelPath,
      projectionPath: this._projectionModelPath,
      config: { ...this._config } as Record<string, unknown>,
    };

    this.logger.info("Creating addon with configuration:", configurationParams);

    try {
      this.addon = this._createAddon(configurationParams);
      this.logger.info("Activating addon");
      await this.addon.activate();
    } catch (loadError) {
      this.logger.error("Error during model load:", loadError);
      // Best-effort cleanup of the partially-initialized addon so a subsequent
      // load() does not leak a zombie native instance.
      const partialAddon = this.addon;
      try {
        await partialAddon?.unload?.();
      } catch {
        if (partialAddon) this._pendingCleanup.add(partialAddon);
      }
      if (this.addon === partialAddon) this.addon = null;
      throw loadError;
    }
    this.logger.info("Model load completed successfully");
  }

  run(prompt: Message[], runOptions?: RunOptions): Promise<RunResponse>;
  run(prompt: (Message[] | BatchPrompt)[]): Promise<BatchResponse>;
  run(
    prompt: Message[] | (Message[] | BatchPrompt)[],
    runOptions?: RunOptions,
  ): Promise<RunResponse | BatchResponse> {
    if (BatchHandler.isBatchInput(prompt)) {
      if (runOptions !== undefined) {
        throw new TypeError("Batch run options must be set per BatchPrompt item");
      }
      return this._run(() => this._runBatchInternal(prompt));
    }
    return this._run(() => this._runInternal(prompt, runOptions));
  }

  /**
   * True when the pool has no room for another request right now — the
   * fast-fail condition behind `rejectWhenBusy: true`.
   *
   * Capacity is consumed in scheduler slots, but a batch run of N prompts is
   * ONE job, so `activeJobs()` alone reports a full pool as `1` and would let
   * a caller who asked to fail fast be admitted and then block behind the
   * batch. `activeSlots()` measures the resource that actually runs out; the
   * job count still matters where slots are not the currency — `parallel: 1`
   * (no batch scheduler, slots always 0) and the window between admission and
   * slot enqueue — so capacity is the max of the two. Optional call so an
   * older/stubbed binding keeps working.
   *
   * A finetune needs its own check: it is exclusive, so it saturates the model
   * at any `parallel`, yet it occupies no slot and counts as a single job — so
   * neither counter reports a full pool for `parallel >= 2`.
   *
   * Fast-fail hint only, like the finetune check below: the native scheduler
   * is the authority, and slot state can change right after this read.
   */
  private _atCapacity(): boolean {
    // An exclusive finetune holds the whole model however idle the counters
    // look. The response handler is live exactly while that job is queued or
    // running — it settles on the finetune's terminal event, on a submission
    // failure, and on unload — so it mirrors the scheduler's exclusiveActive_
    // flag on the JS side, without a binding round-trip.
    if (this._finetuneJob.active) {
      return true;
    }
    const addon = this.addon as LlamaInterface;
    const jobs = addon.activeJobs();
    const slots = addon.activeSlots?.() ?? 0;
    return Math.max(jobs, slots) >= this._maxConcurrency;
  }

  private async _runBatchInternal(batchInput: (Message[] | BatchPrompt)[]): Promise<BatchResponse> {
    if (!this.addon) {
      throw new Error("Addon not initialized. Call load() first.");
    }
    // Same fast-fail pre-check as the single path, with the group policy
    // derived from the items' runOptions (they must agree — a batch is one
    // native job). Evaluated before the capacity check so a conflicting
    // batch is refused even when slots are free.
    if (
      (BatchHandler.groupRejectWhenBusy(batchInput) ?? this._rejectWhenBusy) &&
      this._atCapacity()
    ) {
      throw runBusyError();
    }

    // Group state is dropped by the handler itself when the group's terminal
    // event (JobEnded / Error) lands, so concurrent batch runs stay isolated.
    const response = (await this._batchHandler.run(batchInput)) as unknown as BatchResponse;

    const finalized = response.await();
    finalized.catch((err: unknown) => {
      this.logger?.warn?.("Batch inference response rejected:", (err as Error)?.message || err);
    });
    response.await = () => finalized;

    return response;
  }

  private async _runInternal(
    prompt: Message[],
    runOptions: RunOptions = {},
  ): Promise<RunResponse> {
    if (!this.addon) {
      throw new Error("Addon not initialized. Call load() first.");
    }
    // Validated BEFORE the capacity pre-check so malformed options (null, a
    // truthy string, ...) fail as TypeErrors instead of steering admission.
    const { rejectWhenBusy } = normalizeRunOptions(runOptions);
    // rejectWhenBusy gates only this fast-fail pre-check: true rejects the moment
    // the pool is full (never queues); false falls through to the scheduler's
    // nearly unbounded queue, so it's only refused (below) under a runaway backlog.
    const effectiveRejectWhenBusy = rejectWhenBusy ?? this._rejectWhenBusy;
    if (effectiveRejectWhenBusy && this._atCapacity()) {
      throw runBusyError();
    }

    this.logger.info("Starting inference with prompt:", sanitizePromptForLog(prompt));
    const promptMessages = promptToAddonMessages(prompt, runOptions);

    let jobId: number | null = null;
    // Cast like BatchResponse: the emitter types every event's payload as unknown.
    const response = Object.assign(
      new QvacResponse({
        cancelHandler: () => this.addon?.cancelJob(jobId as number) as Promise<void>,
      }),
      { logprobs: [] as TokenLogprobs[] },
    ) as unknown as RunResponse;

    /// The native addon mints the jobId and hands it back here. Single-threaded
    /// JS guarantees this resolves before any tagged output callback runs, so
    /// registering the sink afterwards never races the first chunk.
    let admission: AddonModule.AddonRunJobResult;
    try {
      admission = await this.addon.runJob(promptMessages, effectiveRejectWhenBusy);
    } catch (error) {
      response.failed(error as Error);
      throw error;
    }
    // Unconditional even when rejectWhenBusy is false: a rejected job never runs
    // — the pool and queue are full, or an exclusive finetune holds the model —
    // so there is no response to return.
    if (!admission.accepted) {
      response.failed(runBusyError());
      throw runBusyError();
    }
    jobId = admission.id;
    this._jobSinks.set(jobId, response);

    const finalized = response.await().finally(() => {
      this._jobSinks.delete(jobId);
    });
    finalized.catch((err: unknown) => {
      this.logger?.warn?.("Inference response rejected:", (err as Error)?.message || err);
    });
    response.await = () => finalized;

    this.logger.info("Inference job started successfully");
    return response;
  }

  finetune(finetuningOptions?: FinetuneOptions): Promise<FinetuneHandle> {
    if (!finetuningOptions) {
      throw new Error("Finetuning parameters are required.");
    }
    const paramsToSend = normalizeFinetuneParams(finetuningOptions);
    this.logger.info("finetune() called");
    this.logger.info("Finetuning parameters:", finetuningOptions);

    return this._run(async () => {
      if (!this.addon) {
        throw new Error("Addon not initialized. Call load() first.");
      }
      // Refused while ANY job is active (not just at full concurrency): finetune
      // needs the model to itself. Fast-fail hint only — the native scheduler is
      // the authority via exclusive-job admission.
      if (this.addon.activeJobs() > 0) {
        throw runBusyError();
      }
      if (finetuningOptions.checkpointSaveDir) {
        this._checkpointSaveDir = finetuningOptions.checkpointSaveDir;
      }

      const response = this._finetuneJob.start();
      let accepted: number | false;
      try {
        accepted = await this.addon.finetune(paramsToSend as unknown as FinetuneOptions);
      } catch (err) {
        this._finetuneJob.fail(err as Error);
        throw err;
      }

      if (!accepted) {
        this._finetuneJob.fail(runBusyError());
        throw runBusyError();
      }

      // Native tags finetune events with the exclusive job's id (the
      // admission value): route them through _jobSinks like any other job.
      // Boolean stubs and legacy bindings skip registration.
      if (typeof accepted === "number") {
        this._jobSinks.set(accepted, this._finetuneSink(accepted));
      }

      const finalized = response.await();
      finalized.catch((err: unknown) => {
        this.logger?.warn?.("Finetune response rejected:", (err as Error)?.message || err);
      });
      response.await = () => finalized;
      return response as unknown as FinetuneHandle;
    });
  }

  /// Sink adapter registered under the finetune job's native id: tagged
  /// finetune events route here like any inference job's and forward to the
  /// finetune-only handler, whose idle no-ops make double settlement (e.g.
  /// unload) safe.
  private _finetuneSink(jobId: number): JobSink {
    return {
      finetune: true,
      updateOutput: (data: unknown) => this._finetuneJob.output(data),
      // The finetune terminal is payload-routed (op/status) and the trailing
      // scheduler stats snapshot is not a finetune result: both no-op here.
      updateStats: () => {},
      ended: () => {
        this._jobSinks.delete(jobId);
      },
      failed: (error: Error) => {
        this._jobSinks.delete(jobId);
        this._finetuneJob.fail(error);
      },
    };
  }

  /// Route an output event to the correct sink. A tagged event owned by an
  /// in-flight batch group goes to that group's response; other tagged events
  /// go to the per-job sink stored in _jobSinks (finetune registers an
  /// adapter under its native id). An event with no registered destination is
  /// dropped with a warning — never reinterpreted as belonging to another
  /// job. Streamed batch chunks stay untagged and route by their per-prompt
  /// string id; the finetune terminal is identified by its payload.
  private _handleAddonOutputEvent(
    eventType: string,
    data: unknown,
    error: unknown,
    jobId: unknown,
  ): void {
    if (eventType === "LogMsg") {
      const logMsg =
        typeof data === "string"
          ? data
          : (data as { message?: string })?.message || JSON.stringify(data);
      this.logger?.info?.(logMsg);
      return;
    }

    // A tagged event owned by an in-flight batch group routes to that group:
    // its terminal BatchResult / JobEnded (per-group stats) / Error settle the
    // group's own response, so concurrent batch runs never cross.
    if (this._batchHandler.owns(jobId)) {
      if (eventType === "Error") {
        this.logger.error("Batch job failed with error:", error);
        this._batchHandler.onError(jobId, error as Error);
      } else if (eventType === "BatchResult") {
        this._batchHandler.onResult(jobId, data as string[]);
      } else if (eventType === "JobEnded") {
        this.logger.info("Batch job completed");
        this._batchHandler.onJobEnded(jobId, this.opts.stats ? data : null);
      }
      return;
    }

    const sink = typeof jobId === "number" ? this._jobSinks.get(jobId) : null;
    // Untagged (legacy bindings) stays payload-routed; tagged must own the sink.
    const ownsFinetune = typeof jobId === "number" ? sink?.finetune === true : true;

    if (eventType === "Error") {
      this.logger.error("Job failed with error:", error);
      if (sink) {
        sink.failed(error as Error);
      } else {
        this.logger?.warn?.("Dropped Error event with no registered job:", jobId);
      }
    } else if (eventType === "BatchOutput") {
      // Streaming chunks are untagged; the handler routes them by their
      // per-prompt string id.
      this._batchHandler.onOutput(data as { id: string; output: string });
    } else if (eventType === "Output") {
      if (sink) {
        sink.updateOutput(data);
      } else {
        this.logger?.warn?.("Dropped Output event with no registered job:", jobId);
      }
    } else if (eventType === "Logprobs") {
      if (sink?.logprobs) {
        sink.logprobs.push(data);
        sink.emit?.("logprobs", data);
      } else {
        this.logger?.warn?.("Dropped Logprobs event with no registered job:", jobId);
      }
    } else if (eventType === "FinetuneProgress") {
      const progress = data as { stats?: FinetuneProgressStats } | null;
      if (!ownsFinetune) {
        this.logger?.warn?.("Dropped FinetuneProgress event with no registered finetune job:", jobId);
      } else if (this.opts.stats && progress && progress.stats) {
        this._finetuneJob.active?.updateStats(progress.stats);
      }
    } else if (eventType === "JobEnded") {
      this.logger.info("Job completed");
      const terminal = data as { op?: string; status?: string } | null;
      const isFinetuneTerminal =
        !!terminal &&
        typeof terminal === "object" &&
        terminal.op === "finetune" &&
        typeof terminal.status === "string";
      if (isFinetuneTerminal) {
        if (ownsFinetune) {
          // The sink stays registered so the scheduler's trailing jobEnded
          // stats snapshot is consumed (and deregisters it) instead of
          // surfacing as an unknown tagged event.
          this._finetuneJob.end(null, data);
        } else {
          this.logger?.warn?.(
            "Dropped finetune JobEnded event with no registered finetune job:",
            jobId,
          );
        }
      } else if (sink) {
        try {
          if (this.opts.stats && data !== null) sink.updateStats(data);
        } finally {
          sink.ended();
        }
      } else {
        this.logger?.warn?.("Dropped JobEnded event with no registered job:", jobId);
      }
    }
  }

  /// Native output callback. The 5th arg carries the numeric jobId minted
  /// natively for single runs, batch groups, and finetune; only streamed
  /// batch chunks arrive untagged (routed by their per-prompt string id).
  private _addonOutputCallback(
    addon: unknown,
    event: unknown,
    data: unknown,
    error: unknown,
    jobId: unknown,
  ): void {
    const mapped = mapAddonEvent(event, data, error);
    if (mapped === null) return;
    this._handleAddonOutputEvent(mapped.type, mapped.data, mapped.error, jobId);
  }

  /** Instantiate the selected engine binding with the given parameters. */
  private _createAddon(
    configurationParams: AddonModule.AddonConfigurationParams,
  ): LlamaInterface {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- resolved lazily so this module loads without prebuilds.
    const binding = require("./binding") as unknown;
    return new LlamaInterface(binding, configurationParams, this._addonOutputCallback.bind(this));
  }

  /**
   * Pause finetuning, saving a checkpoint so training can resume later.
   * Also cancels any inference job in flight.
   */
  async pause(): Promise<void> {
    if (this.addon?.cancel) {
      await this.addon.cancel(1);
    }
  }

  /**
   * Cancel finetuning and remove the pause checkpoint so the next
   * `finetune()` call starts fresh instead of resuming. Also cancels
   * any inference job in flight. Resolves once the cancelled work has
   * stopped, so a following `run()` is not refused as busy.
   */
  async cancel(): Promise<void> {
    if (this.addon?.cancel) {
      await this.addon.cancel(0);
    }
    if (!this.addon?.clearsPauseCheckpoints) this._clearPauseCheckpoints();
  }

  private _clearPauseCheckpoints(): void {
    const checkpointDir = this._checkpointSaveDir;
    if (!checkpointDir) return;
    try {
      // bare-fs types the `withFileTypes` overload as `Dir[]`; it yields entries.
      const entries = fs.readdirSync(checkpointDir, {
        withFileTypes: true,
      }) as unknown as fs.Dirent<string>[];
      for (const entry of entries) {
        if (entry.isDirectory() && entry.name.startsWith("pause_checkpoint_step_")) {
          fs.rmSync(path.join(checkpointDir, entry.name), { recursive: true, force: true });
        }
      }
    } catch (err) {
      this.logger.error("Failed to clear pause checkpoints:", err);
    }
  }

  /**
   * Unload the model safely by cancelling the in-flight job and releasing
   * native resources. Subsequent calls to `run()` / `finetune()` / `cancel()`
   * are safe; they hit the `!this.addon` guard and throw or no-op.
   */
  unload(): Promise<void> {
    return this._run(async () => {
      try {
        await this.pause();
      } catch {}
      // QvacResponse settlement emits to user listeners synchronously before
      // resolving/rejecting its finish promise, so a throwing listener unwinds
      // out of failed()/ended(). Isolate each settlement so one bad listener
      // cannot strand the remaining sinks or abort unload.
      const settleSafely = (fail: () => void) => {
        try {
          fail();
        } catch (err) {
          this.logger?.warn?.("Response listener threw during unload:", (err as Error)?.message || err);
        }
      };
      try {
        if (this._finetuneJob.active) {
          settleSafely(() => this._finetuneJob.fail(new Error("Model was unloaded")));
        }
        /// Settle every in-flight concurrent response before dropping it, or its
        /// awaiting run() caller would hang forever.
        for (const sink of this._jobSinks.values()) {
          settleSafely(() => sink.failed(new Error("Model was unloaded")));
        }
        settleSafely(() => this._batchHandler.failAll(new Error("Model was unloaded")));
      } finally {
        // Native cleanup is unconditional: whatever settlement does, the
        // addon must be released and the instance left cleanly unloaded.
        this._jobSinks.clear();
        const currentAddon = this.addon;
        const cleanup = new Set(this._pendingCleanup);
        if (currentAddon) cleanup.add(currentAddon);
        this._pendingCleanup.clear();
        let cleanupError: Error | null = null;
        try {
          for (const addon of cleanup) {
            try {
              await addon.unload();
            } catch (error) {
              this._pendingCleanup.add(addon);
              cleanupError ??= error instanceof Error ? error : new Error(String(error));
            }
          }
        } finally {
          // Reset JavaScript state even when native cleanup reports an error.
          // A later load must create a new addon instead of reusing a disposed
          // or partially destroyed handle.
          if (this.addon === currentAddon) this.addon = null;
          this.state.configLoaded = false;
        }
        if (cleanupError) throw cleanupError;
      }
    });
  }

  /// Backward-compatible accessor: true when the scheduler has an active job.
  /// Sourced from the native scheduler's activeJobs() — no JS-side counter.
  private get _hasActiveResponse(): boolean {
    return (this.addon ? this.addon.activeJobs() : 0) > 0;
  }

  /**
   * Write the conversation kept in memory for `cacheKey` to that file now:
   * the active single-prompt conversation, a batch conversation kept in its
   * slot, or one in the RAM tier. Resolves once the file is written. When a
   * request on that key is running it waits for it to finish, so the file
   * always holds a committed state. A request still queued is not waited
   * for: `run()` resolves when the request is accepted, so read its response
   * to the end before saving when the file must hold that turn. Resolves without writing when the file
   * already holds the conversation. Rejects when nothing is cached under the
   * key and no file exists, or when the write fails (the conversation then
   * stays in memory, still unsaved, so the call can be retried). Writes
   * ephemeral conversations too.
   */
  async saveCache(cacheKey: string): Promise<void> {
    if (typeof cacheKey !== "string" || cacheKey.length === 0) {
      throw new TypeError("saveCache(cacheKey) requires a non-empty string");
    }
    if (!this.addon) {
      throw new Error("Model is not loaded");
    }
    await this.addon.saveCache(cacheKey);
  }

  /**
   * Drop the conversation kept in memory for `cacheKey` — the active
   * single-prompt conversation, a batch conversation kept in its slot, its
   * RAM-tier entry and its checkpoints — without writing it, so no later
   * eviction or unload writes it. When a request on that key is running it
   * waits for it to finish. The file, if one was written, is left alone:
   * delete it as well to remove the conversation from disk. Resolves when
   * nothing is kept for the key.
   */
  async discardCache(cacheKey: string): Promise<void> {
    if (typeof cacheKey !== "string" || cacheKey.length === 0) {
      throw new TypeError("discardCache(cacheKey) requires a non-empty string");
    }
    if (!this.addon) {
      throw new Error("Model is not loaded");
    }
    await this.addon.discardCache(cacheKey);
  }

  /**
   * Tokens `input` takes on the loaded model, without running it. `text`
   * alone is counted raw, with no chat template and no BOS. With `history` or
   * `tools` the conversation, `text` (even empty) appended as the last user
   * turn, is rendered by the chat template as the opening request of a fresh
   * conversation, with BOS and the generation prompt, as `run()` renders it.
   * Tools the template leaves out are not counted. `tools` alone has no
   * message to render and rejects, as `run()` does. Never queues behind
   * `run()`: it reads only load-time state. A wrong-typed argument rejects
   * with `TypeError`, and before `load()` it rejects with `Model is not
   * loaded`. Other invalid input, a media message included, rejects with code
   * `InvalidArgument`; a conversation the chat template cannot render fails
   * as it would in `run()`.
   */
  async calcTokens(input: CalcTokensInput): Promise<number> {
    if (input === null || typeof input !== "object") {
      throw new TypeError("calcTokens(input) requires an object");
    }
    const text = input.text ?? undefined;
    const history = input.history ?? undefined;
    const tools = input.tools ?? undefined;
    if (text !== undefined && typeof text !== "string") {
      throw new TypeError("calcTokens: text must be a string");
    }
    if (history !== undefined && !Array.isArray(history)) {
      throw new TypeError("calcTokens: history must be a Message[]");
    }
    if (tools !== undefined && !Array.isArray(tools)) {
      throw new TypeError("calcTokens: tools must be an array of function definitions");
    }
    if (!this.addon) {
      throw new Error("Model is not loaded");
    }
    const params: AddonModule.AddonCalcTokensParams = {};
    if (text !== undefined) params.text = text;
    // Media bytes are dropped rather than serialized: the native side rejects
    // any media message or ordered media part by its type.
    if (history !== undefined) {
      params.history = JSON.stringify(
        history.map((message) => {
          if ((message as UserMediaMessage)?.type === "media") return { ...message, content: "" };
          const textMessage = message as UserTextMessage;
          if (Array.isArray(textMessage?.content)) {
            return {
              ...message,
              content: textMessage.content.map((part) =>
                isByteMediaPart(part) ? { type: "media" } : part,
              ),
            };
          }
          return message;
        }),
      );
    }
    if (tools !== undefined) params.tools = JSON.stringify(tools);
    return this.addon.calcTokens(params);
  }

  getState(): { configLoaded: boolean } {
    return this.state;
  }
};

// Types-only: a value member here would stop the namespace merging with the const above.
// eslint-disable-next-line @typescript-eslint/no-namespace -- the only way to type a constructor-first CommonJS export.
namespace LlmLlamacpp {
  export type NumericLike = number | `${number}`;

  export type AddonMessage = AddonModule.AddonMessage;
  export type AddonMediaMessage = AddonModule.AddonMediaMessage;
  export type AddonRunJobMessage = AddonModule.AddonRunJobMessage;
  /**
   * Discriminated admission result: the binding only sets `id` when a job was
   * accepted.
   */
  export type AdmissionResult = AddonModule.AdmissionResult;
  export type AddonRunJobResult = AddonModule.AddonRunJobResult;
  export type AddonBatchRunItem = AddonModule.AddonBatchRunItem;
  /**
   * Batch admission result. The per-sequence `ids` are reported on both
   * branches (they are assigned while parsing the batch input); the native
   * group id used to route the batch's terminal events exists only when the
   * batch was accepted.
   */
  export type AddonBatchRunResult = AddonModule.AddonBatchRunResult;

  export interface Addon {
    activate(): Promise<void>;
    /** Single-request admission: resolves the accepted flag plus the binding-assigned job id. */
    runJob(data: AddonRunJobMessage[]): Promise<AddonRunJobResult>;
    /** Batch admission: resolves the accepted flag plus the assigned sequence ids. */
    runJob(data: AddonBatchRunItem[]): Promise<AddonBatchRunResult>;
    cancel(): Promise<void>;
    /** Cancel a single job by its binding-assigned id, leaving other jobs running. */
    cancelJob(id: number): Promise<void>;
    /** Active jobs (in-flight + queued) reported by the selected binding. */
    activeJobs(): number;
    /**
     * Requests occupying or waiting for a continuous-batching slot
     * (active + pending). Capacity is consumed in slots, not jobs — one batch
     * job of N prompts takes up to N — so admission compares the max of this and
     * `activeJobs()` against `parallel`. 0 when no batch scheduler is active
     * (`parallel: 1`). Optional: an older binding may not export it.
     */
    activeSlots?(): number;
    /** Resolves the scheduler-minted exclusive-job id when admitted, `false` when rejected. */
    finetune?(params: FinetuneOptions): Promise<number | false>;
    unload(): Promise<void>;
  }

  export interface LlamaConfig {
    /**
     * Device class to run on: `'gpu'`, `'cpu'` or `'npu'`. `'npu'` selects the
     * first NPU fabric lists, the AMD XDNA NPU on Linux x64, falls back to the
     * GPU order and then the CPU when there is none, and
     * cannot be combined with `backend`, `devices`, `split-mode`, `main-gpu`,
     * `rpc-servers` or finetuning. Only the defaults `backend: 'auto'`,
     * `devices: ''` and `split-mode: 'none'` are accepted with it. GPU
     * selection never picks the NPU.
     */
    device?: string;
    /**
     * Comma-separated GPU backend priority list, e.g. `'cuda,vulkan'`.
     * Accepted names: cuda, vulkan, metal, opencl, webgpu, plus
     * `auto` for no preference. An unrecognised name is rejected; a recognised
     * one with no device present is skipped. Use `device: 'cpu'` to run on CPU.
     * Use `device: 'npu'` for the AMD XDNA NPU.
     */
    backend?: string;
    gpu_layers?: NumericLike;
    ctx_size?: NumericLike;
    /**
     * Main GGML threadpool busy-wait level, from 0 (sleep while idle) to 100
     * (maximum polling). Defaults to 0. Values above 0 can reduce worker wake
     * latency for CPU-heavy workloads, but consume CPU while GPU work runs.
     */
    poll?: NumericLike;
    /**
     * Batch GGML threadpool busy-wait level. Defaults to `poll`, or 0 when
     * neither option is set.
     */
    "poll-batch"?: NumericLike;
    system_prompt?: string;
    lora?: string;
    temp?: NumericLike;
    top_p?: NumericLike;
    top_k?: NumericLike;
    predict?: NumericLike;
    seed?: NumericLike;
    load_mode?: "auto" | "none" | "mmap" | "mlock" | "mmap+mlock" | "dio";
    reverse_prompt?: string;
    repeat_penalty?: NumericLike;
    presence_penalty?: NumericLike;
    frequency_penalty?: NumericLike;
    tools?: boolean | string;
    verbosity?: NumericLike;
    // eslint-disable-next-line @typescript-eslint/no-redundant-type-constituents -- `NumericLike` documents the expected form; any string is accepted.
    "main-gpu"?: NumericLike | string;
    /**
     * How to split the model across devices: local GPUs, plus remote ones
     * registered with `rpc-servers`.
     *
     * - 'none' (default) — pin the whole model to a single GPU.
     * - 'layer' — pipeline parallelism; each GPU holds a contiguous slice of
     *   layers. The compatible choice, effective on every backend shipped here.
     * - 'tensor' — EXPERIMENTAL tensor parallelism via qvac-fabric's meta
     *   device; weights *and* KV cache are split across the eligible devices
     *   the addon pins.
     *   Desktop only (rejected on Android/iOS). Requires flash attention, so
     *   'flash-attn': 'off' is rejected with InvalidArgument. Disables auto-fit
     *   — gpu_layers then defaults to every layer and ctx_size to the model's
     *   trained context, so set ctx_size explicitly for large models. Not
     *   available for every architecture; unsupported ones are rejected up
     *   front with the architecture named.
     *
     * 'row' (llama.cpp's legacy split-buffer tensor parallelism) is rejected
     * with InvalidArgument: it never took effect on any shipped backend. Use
     * 'layer' or 'tensor'. See docs/multi-gpu.md.
     */
    "split-mode"?: "none" | "layer" | "tensor";
    /**
     * Flash attention. Defaults to `'on'`, except when finetuning or on a
     * BitNet model, where it is forced off. `'auto'` lets qvac-fabric decide.
     *
     * qvac-fabric treats `'on'`, `'enabled'`, `'true'` and `'1'` as
     * equivalent, and likewise `'off'`, `'disabled'`, `'false'` and `'0'`;
     * `'auto'` is a third state, not a synonym for either. All spellings are
     * lower-case — matching is case-sensitive, and any other value is rejected
     * with `InvalidArgument` naming the accepted spellings.
     *
     * **`'auto'` and the KV-cache default.** On a GPU backend the addon
     * defaults `cache-type-k`/`-v` to q8_0 when flash attention is on, roughly
     * halving KV-cache memory. `'auto'` deliberately does *not* trigger that
     * default and keeps f16: a quantized V cache forces qvac-fabric to promote
     * AUTO to ENABLED, which would skip the runtime capability probe that
     * `'auto'` exists to run. Set `cache-type-k`/`-v` explicitly alongside
     * `'auto'`, or use `'on'`, to get both. The exception is
     * `split-mode: 'tensor'`, where qvac-fabric promotes AUTO unconditionally
     * so there is no probe to preserve — `'auto'` takes the q8_0 default there
     * exactly as `'on'` does.
     *
     * Required by `split-mode: 'tensor'` — combining the two with a falsey
     * value is rejected with `InvalidArgument` rather than surfacing as an
     * opaque native failure. All four falsey spellings are rejected; `'auto'`
     * is accepted, since qvac-fabric promotes it to ENABLED for that mode.
     *
     * The `flash_attn` spelling is also accepted at runtime and reaches the
     * addon through the index signature below, matching how `main-gpu` and
     * `split-mode` type only their hyphen form. Supplying both is an error and
     * is rejected with `InvalidArgument`: both are dispatched to qvac-fabric
     * and which one wins is unspecified.
     */
    "flash-attn"?: "on" | "off" | "auto" | "enabled" | "disabled" | "true" | "false" | "0" | "1";
    /** Proportions for distributing layers/rows across GPUs (e.g. '1,1' for equal split, '3,1' for 75/25). */
    "tensor-split"?: string;
    /**
     * Comma-separated `host:port` endpoints of remote `ggml-rpc-server`
     * processes, e.g. `'10.0.0.1:50052,10.0.0.2:50052'`. Their devices join the
     * local ones and can then be selected with `devices`, letting a single
     * model run split across several machines.
     *
     * Only the machine loading the model needs the model file. Every endpoint
     * must be reachable at load time — an unreachable one fails the load rather
     * than being skipped. Endpoints must run a server built from the same
     * qvac-fabric revision as this addon, since the RPC wire protocol is
     * versioned and mismatched builds refuse to connect.
     * With the default `split-mode: 'none'`, `devices` must name one device;
     * automatic single-device selection never picks an RPC device.
     * A load also fails if its final device selection uses none of the devices
     * registered by these endpoints.
     *
     * The channel is unauthenticated: use it only on a trusted private network.
     */
    "rpc-servers"?: string;
    /**
     * Explicit ggml device list, e.g. `'RPC0,RPC1'`. Overrides automatic
     * placement, including the multi-GPU behaviour of spreading across every
     * visible device — which is rarely what you want once remote devices are
     * registered, since the list then mixes local and remote. Names come from
     * the ggml registry (`RPC0`, `RPC1`, … for remote devices, in the order
     * given to `rpc-servers`). Multiple names require `split-mode: 'layer'`
     * or `'tensor'`; the default `'none'` accepts only one device.
     */
    devices?: string;
    "cache-type-k"?: string;
    "cache-type-v"?: string;
    /** Maximum reported image pixel count in megapixels before decoding. Default: 50. */
    "image-max-megapixels"?: string;
    /** Alias for image-max-megapixels. Set only one spelling. */
    image_max_megapixels?: string;
    /**
     * Run the multimodal projector (mmproj / vision encoder) on the GPU. Accepts
     * 'true'/'on'/'1' or 'false'/'off'/'0'. When unset, the backend is auto-selected
     * per device class: GPU on desktop/iOS and Android Adreno 800+; CPU on all other
     * Android GPUs (Arm Mali, Adreno <800, and GPUs whose Adreno tier can't be
     * detected) — the LLM layers still run on the GPU while the projector stays on
     * CPU. On an NPU load it defaults to a GPU beside the NPU, else the CPU; `true`
     * with no GPU runs it on the NPU. Only honoured when a GPU or NPU backend is
     * selected (ignored with a warning on CPU).
     */
    "mmproj-use-gpu"?: string;
    /**
     * Run part of the vision encoder's FFN through a Core ML sidecar on
     * macOS arm64 and iOS, as `--coreml-ffn-vision`: Qwen3.5-2B and 4B
     * projectors, for images of 256 or more patches. `''`, `'true'`,
     * `'on'`, `'enabled'` or `'1'` turns it on; `'false'`, `'off'`,
     * `'disabled'` or `'0'` (default) keeps it off, lower-case only. Other
     * vision encoders and builds keep the normal FFN, with a warning. The
     * compiled programs go to `coreml-ffn-cache`. Also accepted as
     * `coreml_ffn_vision`, and negated as `no-coreml-ffn-vision` /
     * `no_coreml_ffn_vision`, where `''` or a true value turns it off;
     * supplying more than one spelling is an error.
     */
    "coreml-ffn-vision"?: string;
    /** Writable directory for OpenCL kernel binary cache. Required on Android for fast GPU startup. */
    openclCacheDir?: string;
    /**
     * Pass `''` to run part of each FFN through a Core ML sidecar on Apple
     * Silicon (macOS and iOS) while Metal runs the rest. Supported for
     * Qwen3.5-0.8B/2B/4B/9B and Qwen3.8-27B; other models, builds and
     * contexts log a warning and run on Metal. On Qwen3.5, every batch of 32
     * or more tokens (64 on 0.8B) uses it. That includes decode steps under
     * `parallel` with that many active sequences, so continuous batching gains
     * as well as prompt processing. Qwen3.8-27B uses it for batches of 256 or
     * more tokens. The first load exports and compiles the programs into
     * `coreml-ffn-cache`; later loads reuse them. `assessFit` does not count
     * the sidecar's memory.
     */
    "coreml-ffn"?: string;
    /**
     * Writable directory for the compiled programs of `coreml-ffn` and
     * `coreml-ffn-vision`, private to the app: programs already in it are
     * loaded without verification. Defaults to `$LLAMA_CACHE/coreml-ffn`,
     * else `~/Library/Caches/llama.cpp/coreml-ffn`.
     */
    "coreml-ffn-cache"?: string;
    /**
     * Smallest batch, in tokens, that runs part of its FFN through Core ML,
     * `2` to `512`. Defaults to 32 on Qwen3.5-2B/4B/9B, 64 on 0.8B and 256
     * otherwise. With `parallel`, it is also the number of active sequences
     * from which decode steps use Core ML.
     */
    "coreml-ffn-min-tokens"?: NumericLike;
    /**
     * Reasoning channel budget. `-1` (default) leaves the model's reasoning
     * channel on; `0` disables it; any positive integer caps the reasoning
     * channel at that many tokens (the sampler force-emits `</think>` once
     * the budget is exhausted).
     */
    reasoning_budget?: number | `${number}`;
    /**
     * Number of concurrent sequence slots for continuous-batching (`--parallel` /
     * `n_parallel` in llama.cpp). Values `>= 2` activate the continuous-batch
     * scheduler: the prompts of a single batch-array `run()` call and separate
     * concurrent top-level `run()` calls are both decoded together across slots,
     * so multiple responses can be active at once. Default `1` (sequential, a
     * single response active at a time, batching disabled).
     *
     * Cost: `parallel` is a real resource commitment, sized upfront so a busy
     * server is ready to serve at full concurrency with no warm-up. The KV
     * cache is split evenly across the slots (each gets `ctx_size / parallel`
     * tokens). Native builds create an eager `parallel`-sized admission worker
     * pool and a scheduler worker; the no-thread browser build advances the
     * scheduler cooperatively between event-loop turns. On MiniMax-M3,
     * `parallel >= 2` turns sparse attention off; DeepSeek V4
     * and long-RoPE models have known issues with it
     * (docs/continuous-batching.md). Size it to the concurrency you actually
     * intend to serve, not to a generous upper bound.
     *
     * Range `1..256`. The upper bound is the engine's own sequence limit
     * (`LLAMA_MAX_SEQ`): a larger value is rejected up front rather than
     * allocating an invalid slot layout and then failing the model load with a
     * generic error. `ctx_size / parallel` must also leave at least one token
     * per slot, so a `parallel` too large for the context is refused as an
     * `InvalidArgument` naming both knobs.
     */
    parallel?: NumericLike;
    /**
     * Per-sequence cap on the process-local full-state checkpoints kept for
     * cached requests on hybrid / recurrent models (Qwen3.5, Jamba,
     * Granite-Hybrid, DeepSeek V4, ...). Such models cannot trim a KV tail,
     * so a diverging history is served by restoring the longest checkpoint
     * that is still a prefix of the new prompt. A committed cached request
     * adds one, at the end of its history, holding only the state a tail
     * trim cannot rebuild. The default is 1: the last one, which an ordinary
     * next turn and a regenerate restore. `2` also keeps the one before it,
     * which an edit of the last user message restores. Changing the user
     * message k-th from the end (1 = the last) without reprocessing the whole
     * conversation needs at least k + 1; with the default 1, editing the last
     * user message reprocesses everything. `0` keeps and takes none (every
     * divergent turn is a cold prefill), the maximum is 1024.
     * Sliding-window models (Gemma 3/4, gpt-oss, without `swa_full`) take
     * them too: their checkpoints hold the window cells, restored when a
     * turn diverges behind the window. Ignored on other pure-attention
     * models, which never take checkpoints.
     * Also accepted as `cache-checkpoints`; supplying both is an error.
     */
    cache_checkpoints?: NumericLike;
    /**
     * Byte budget for the checkpoints kept per sequence, enforced before
     * `cache_checkpoints`: the oldest checkpoints are dropped until the total
     * payload fits. `0` (default) is unlimited. When set, the model load fails
     * with `InvalidArgument` if the budget cannot hold `cache_checkpoints`
     * checkpoints of the largest size the context allows (on a sliding-window
     * model, a full window), so a misconfigured budget is reported up front
     * rather than discovered mid-conversation.
     * Also accepted as `cache-checkpoints-max-bytes`.
     */
    cache_checkpoints_max_bytes?: NumericLike;
    /**
     * Where checkpoints and the per-request rollback snapshot live:
     * `'memory'` (default) keeps them in host RAM so a cached chat never
     * touches the disk, `'disk'` writes them to files in
     * `cache_checkpoint_dir`, which it requires. Each snapshot holds only the
     * state a tail trim cannot rebuild, a size fixed by the model (about 20 MB
     * on Qwen3.5-0.8B; on sliding-window models the window cells, which reach
     * hundreds of MB on larger ones). Also accepted as
     * `cache-checkpoint-storage`.
     */
    cache_checkpoint_storage?: "disk" | "memory";
    /**
     * Required with `cache_checkpoint_storage: 'disk'`, and refused without
     * it: where checkpoint files go, inside a private directory the addon
     * creates in it (mode 0700; on Windows, the directory itself). There is
     * no default, because the OS temp directory is not usable on every
     * platform (Android); on mobile, pass the app's cache directory. The load
     * fails with `InvalidArgument` when it is missing, empty, or unusable.
     * Also accepted as `cache-checkpoint-dir`.
     */
    cache_checkpoint_dir?: string;
    /**
     * Host-RAM budget, in MiB, for conversations that are not running: a
     * `cacheKey` switch (single prompt) or a slot eviction (batch) moves the
     * conversation there instead of writing its file, and the next request on
     * that key restores it from there. A write-back cache: unsaved turns reach
     * the file on `saveCache()`, when the budget pushes the entry out, or at
     * unload; ephemeral entries are dropped instead. `0` (default) is off; the
     * maximum is 1048576 (1 TiB). Also accepted as `cache-ram-mib`.
     */
    cache_ram_mib?: NumericLike;
    /**
     * Whether a request on a decoder-only model may start from state another
     * conversation left: the memory a request without a `cacheKey` keeps,
     * another key's state in a sequence or the RAM tier, or a `cacheKey` file
     * the model has used. `'true'` (default) shares it, as llama-server's
     * prompt cache does. `'false'` keeps every request to its own key's state,
     * for a model serving callers who must not learn through `cacheTokens` or
     * timing whether another conversation shares their prompt: a request
     * without a key starts cold and is reset afterwards, a new key starts cold,
     * and `baseCacheKey` has no effect. Also accepted as
     * `cache-share-across-keys`.
     */
    cache_share_across_keys?: "true" | "false" | "on" | "off" | "1" | "0";
    /**
     * Speculative decoding, as llama-server's `--spec-type`. `'draft-mtp'`
     * drafts with the model's own multi-token-prediction (MTP / NextN) head,
     * or with the external MTP head given as `spec_draft_model`; the model or
     * the head must ship MTP layers (`blk.N.nextn.*`), or the load fails.
     * `'draft-dflash'` drafts with the DFlash model given as
     * `spec_draft_model`, and `'draft-dspark'` with the DSpark model (a
     * DFlash model with a Markov head) given as `spec_draft_model`. `'auto'`
     * reads which of the three from the `spec_draft_model` header, as
     * llama-server does for `-md` without `--spec-type`: a `dflash` model is
     * DSpark with a Markov head and DFlash without, and MTP is detected only
     * by the last block's `blk.N.nextn.eh_proj` tensor, so a Gemma 4
     * assistant needs `'draft-mtp'` given explicitly. It fails the load for
     * a model none of them fits. Either way the
     * model verifies the draft, so the output keeps the distribution of plain
     * decoding. `'none'` (default) decodes one token per step. Works on single
     * prompts, multimodal prompts and continuous batching. Also accepted as
     * `spec-type`.
     */
    spec_type?: "none" | "draft-mtp" | "draft-dflash" | "draft-dspark" | "auto";
    /**
     * Absolute path of the draft model, as llama-server's
     * `--spec-draft-model` (`-md`): the DFlash or DSpark model, required by
     * `spec_type: 'draft-dflash'` and `'draft-dspark'`, or an external MTP
     * head for `spec_type: 'draft-mtp'`. The draft model is placed like the
     * model (`device`, `gpu_layers`). Also accepted as `spec-draft-model`.
     */
    spec_draft_model?: string;
    /**
     * Longest draft per step (default 3, or 5 for `draft-dflash`; maximum 64),
     * as `--spec-draft-n-max`. Requires `spec_type`. Also accepted as
     * `spec-draft-n-max`.
     */
    spec_draft_n_max?: NumericLike;
    /**
     * Shortest draft worth verifying (default 0); shorter drafts are
     * dropped. As `--spec-draft-n-min`. Also accepted as `spec-draft-n-min`.
     */
    spec_draft_n_min?: NumericLike;
    /**
     * Minimum draft-head probability for a token to extend the draft
     * (default 0, between 0 and 1), as `--spec-draft-p-min`. With
     * `'draft-dspark'` it is the confidence head's threshold: the draft stops
     * at the first token below it. With a DSpark model that has no confidence
     * head, a value above 0 makes fabric refuse to draft, and the model
     * decodes without speculation, as llama-server does. Also accepted as
     * `spec-draft-p-min`.
     */
    spec_draft_p_min?: NumericLike;
    /**
     * Lattice drafters only (DFlash2, DSpine and LiliCorr drafts, run by
     * `'draft-dflash'` or `'auto'`): keep this many drafted tokens unless
     * the full draft's expected accepted tokens pay for
     * `spec_draft_long_cost`, as `--spec-draft-n-short`. `0` (default)
     * keeps the whole draft; otherwise at least `spec_draft_n_min`, maximum
     * 64. Greedy drafts only. A nonzero value fails the load with
     * `InvalidArgument` when the type, including the one `'auto'` detects,
     * is not `'draft-dflash'` (`assessFit` rejects it too), and when fabric
     * throws while initializing the speculative state, such as for a draft
     * that is not a lattice drafter, where llama-server logs it and decodes
     * without speculation. A model whose context cannot remove sequence
     * tails still loads without speculation, with a warning. Also accepted
     * as `spec-draft-n-short`.
     */
    spec_draft_n_short?: NumericLike;
    /**
     * The cost of a step that verifies the full draft relative to one that
     * verifies `spec_draft_n_short` tokens (default 1, above 0), as
     * `--spec-draft-long-cost`. Also accepted as `spec-draft-long-cost`.
     */
    spec_draft_long_cost?: NumericLike;
    [key: string]: string | number | boolean | string[] | undefined;
  }

  export interface LlmLlamacppArgs {
    /** One absolute model path, or only the first shard path. Weight buffers, multiple paths and tensor-name files are unsupported. */
    files: { model: [string]; projectionModel?: string };
    config: LlamaConfig;
    logger?: QvacLogger | Console | null;
    /**
     * `rejectWhenBusy` is the instance-level admission policy when the worker
     * pool is full; defaults to `true` for `parallel: 1` and `false` for
     * `parallel >= 2`, and can be overridden per call via
     * `RunOptions.rejectWhenBusy` (see its doc for the full contract).
     */
    opts?: { stats?: boolean; rejectWhenBusy?: boolean };
  }

  /**
   * One ordered piece of a message's `content`. Media parts keep their place in
   * the turn: a single user message can interleave text and media, which a
   * string `content` plus separate `type: "media"` messages cannot express
   * without splitting the turn.
   */
  export type UserContentPart =
    | { type: "text"; text: string }
    | {
        type: "media";
        /**
         * Either an absolute path to the media file (`string`) or its raw bytes
         * (`Uint8Array`), the same two forms a `type: "media"` message accepts.
         */
        content: string | Uint8Array;
      };

  export interface UserTextMessage {
    // eslint-disable-next-line @typescript-eslint/no-redundant-type-constituents -- the literals document the known roles; any string is accepted.
    role: "system" | "assistant" | "user" | "tool" | "session" | string;
    /**
     * Plain text, or ordered text/media parts rendered as one turn. Media parts
     * are only valid on user messages.
     */
    content: string | UserContentPart[];
    /**
     * An assistant turn's reasoning, separate from its answer in `content`, as
     * in OpenAI-compatible APIs. Optional: an answer sent back with its
     * reasoning inline (`<think>…</think>` first, as the model streamed it) is
     * split into the two, using the reasoning markers the chat template
     * reports, so the template can drop or place it. Ignored on other roles.
     */
    reasoning_content?: string;
    type?: undefined;
    /**
     * Tool calls this assistant turn made, rendered by the chat template in
     * the model's own tool-call format. `arguments` is an object or the text
     * of a JSON object. `content` may be empty on such a turn.
     */
    tool_calls?: ToolCallTurn[];
    /** On a `tool` turn: the id of the call this result answers. */
    tool_call_id?: string;
    /** On a `tool` turn: the name of the tool that produced the result. */
    name?: string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- arbitrary caller-supplied fields ride along to the chat template.
    [key: string]: any;
  }

  export interface ToolCallTurn {
    id?: string;
    name: string;
    arguments?: string | Record<string, unknown>;
  }

  export interface UserMediaMessage {
    role: "user";
    type: "media";
    /**
     * Either the raw bytes of an image/audio/video file (`Uint8Array`) or an
     * absolute path to a file on disk (`string`). Path-mode is handled by the
     * C++ layer via `loadMedia()`; byte-mode takes the `parseMedia` path.
     */
    content: Uint8Array | string;
  }

  export interface ChatFunctionDefinition {
    type: "function";
    name: string;
    description?: string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- an arbitrary JSON Schema.
    parameters?: Record<string, any>;
  }

  export type Message = UserTextMessage | UserMediaMessage | ChatFunctionDefinition;

  /** What `calcTokens` counts. At least one field is required; `tools` needs `text` or `history`. */
  export interface CalcTokensInput {
    /** Counted raw on its own; with `history` or `tools`, the last user turn. */
    text?: string;
    /** A conversation in `run()`'s `Message[]` shape, tool definitions allowed. */
    history?: Message[];
    /** Tool definitions, as `run()` takes them. A name also in `history` rejects. */
    tools?: ChatFunctionDefinition[];
  }

  /** One token and its log-probability (natural log). */
  export interface TokenLogprob {
    id: number;
    /**
     * The token's text, special tokens rendered. Each token is decoded on its
     * own, so a character split across tokens arrives as U+FFFD; compare `id`
     * when an exact match matters.
     */
    text: string;
    logprob: number;
  }

  /**
   * Emitted as `response.on("logprobs", cb)` for each sampled token when
   * `generationParams.top_logprobs` is set, before any text that token adds,
   * and kept in `response.logprobs`. Entries and output chunks do not match
   * one to one: an end-of-generation token has an entry but no text, an
   * incomplete UTF-8 character's text is held back until it completes, and a
   * reasoning opener the template forces open is text with no entry.
   * Computed from the raw logits (log-softmax over the whole vocabulary),
   * before temperature, grammar or any other sampler.
   */
  export interface TokenLogprobs extends TokenLogprob {
    type: "token_logprobs";
    /** The `top_logprobs` most likely tokens, most likely first. */
    topLogprobs: TokenLogprob[];
  }

  export interface GenerationParams {
    temp?: number;
    top_p?: number;
    top_k?: number;
    predict?: number;
    seed?: number;
    frequency_penalty?: number;
    presence_penalty?: number;
    repeat_penalty?: number;
    /**
     * GBNF grammar applied per request to constrain sampling. Equivalent to
     * the load-time `--grammar` config but scoped to a single `run()` call;
     * the sampler is re-initialized with this grammar for the request and
     * the prior grammar is restored afterwards.
     *
     * `undefined` or an empty string is treated as "no override" and falls
     * through to whatever grammar was set at load time (typically none).
     *
     * Mutually exclusive with `json_schema` — passing both throws.
     */
    grammar?: string;
    /**
     * JSON Schema applied per request to constrain sampling to valid JSON
     * matching the schema. Equivalent to the load-time `--json-schema`
     * config but scoped to a single `run()` call; the schema is converted
     * to GBNF natively (via llama.cpp's `json_schema_to_grammar()`) and
     * applied identically to `grammar`.
     *
     * Accepts either a JSON Schema object literal or a pre-stringified
     * JSON Schema. Mutually exclusive with `grammar` — passing both throws.
     *
     * On Inkling the JSON comes inside the template's text block, as every
     * other Inkling reply does: `<|message_model|><|content_text|>` JSON
     * `<|end_message|>`, after a thinking block when reasoning is on. Strip
     * that framing before `JSON.parse`; `@qvac/sdk` does it for you.
     */
    json_schema?: string | Record<string, unknown>;
    /**
     * Tool choice for a request whose prompt declares `function` tools, in the
     * OpenAI style: `"auto"` (default) lets the model decide and constrains a
     * call only once it starts one; `"required"` forces a tool call;
     * `"none"` disables the tool-call grammar while leaving the tool
     * definitions in the prompt; any other string names one declared function
     * and forces a call to it. Ignored when the prompt carries no tools;
     * `"required"` or a function name without tools throws.
     */
    // `string & {}` keeps the three literals visible to autocomplete without
    // the union collapsing to plain `string`.
    tool_choice?: "auto" | "none" | "required" | (string & {});
    /**
     * Whether one response may carry more than one tool call. `true` lets the
     * template and the tool-call grammar accept several; unset or `false`
     * keeps one. Ignored when the prompt carries no tools.
     */
    parallel_tool_calls?: boolean;
    /**
     * Per-request reasoning channel budget. `-1` keeps the model's reasoning
     * channel on; `0` disables it for this request; any positive integer caps
     * the reasoning channel at that many tokens. Equivalent to the load-time
     * `reasoning_budget` config but scoped to a single `run()` call; the prior
     * value is restored afterwards.
     */
    reasoning_budget?: number;
    /**
     * Named effort for this request. The loaded chat template determines
     * which levels are supported. Omit to use its default.
     */
    reasoning_effort?: (typeof REASONING_EFFORT_LEVELS)[number];
    /**
     * Leave the last message, which must be an assistant message, open and
     * generate its continuation right after its `content`, like Hugging
     * Face's `continue_final_message`. The output holds only the new text.
     * Rejected on a message with `tool_calls`, with empty `content` (also
     * once an inline reasoning block is moved out of it) or with a reasoning
     * block it opens and does not close, when only the legacy (non-Jinja)
     * renderer can render the conversation, together with `grammar`,
     * `json_schema` or a `tool_choice` that demands a call, and under a
     * grammar or JSON schema set at load.
     * With reasoning on, the kept text follows a closed reasoning block, so
     * the model does not reason before continuing.
     */
    continue_final_message?: boolean;
    /**
     * Report, for each generated token, the sampled token and this many most
     * likely tokens (1 to 50) as `"logprobs"` events on the response (see
     * `TokenLogprobs`). Not supported in a batch `run()`, with speculative
     * decoding or with backend sampling.
     */
    top_logprobs?: number;
  }

  export interface RunOptions {
    /**
     * Run prefill only (cache warming): the prompt is evaluated but no tokens
     * are generated. On a model loaded with `parallel >= 2` a prefill needs a
     * `cacheKey` (the warmed conversation stays in its slot for the next
     * request on that key) — a keyless prefill warms state no later request
     * can count on and is rejected with `InvalidArgument`; run keyless
     * prefills on a `parallel: 1` model. The same rule applies per batch item.
     */
    prefill?: boolean;
    generationParams?: GenerationParams;
    /**
     * Enables addon-owned prompt caching at this path. Every cached request
     * must resend the complete authoritative message history and tool list;
     * delta-only continuations are not supported. The addon renders once and
     * decodes only the suffix after the longest matching token/media prefix.
     */
    cacheKey?: string;
    /**
     * Keep this conversation in memory only. By default a cached
     * conversation is written to its `cacheKey` file whenever it would
     * otherwise be lost with turns the file lacks: when it is set aside for
     * another key, evicted from its batch slot or from the RAM tier, or the
     * model is reloaded or unloaded. With `ephemeral: true` each of those
     * drops it instead, so its next request finds no state of its own (it
     * still reuses any prefix it shares with what the model holds, except on
     * encoder-decoder models). It still loads an existing file, and an
     * explicit `saveCache(cacheKey)` still writes it.
     * The flag belongs to the conversation's latest request.
     */
    ephemeral?: boolean;
    /**
     * A `cacheKey` file to start from when nothing in memory serves more of
     * the prompt, such as a system prompt and tools primed with `prefill`.
     * It is read, never written: the request's own state goes to its
     * `cacheKey`. A file that is missing or shares no prefix with the prompt
     * is skipped. Once named, the file stays a source for later requests on
     * this model, as any `cacheKey` file it used does, until files named
     * or picked as a prompt's closest match more recently push it out (the
     * model keeps the 256 most recent, as far as 64 MiB of memory holds
     * their prompt records). No effect with `cache_share_across_keys:
     * 'false'`.
     */
    baseCacheKey?: string;
    /**
     * Admission policy when the worker pool is full. `true` rejects before
     * submitting with an `Error` carrying `code === 'RUN_BUSY'` — branch on the
     * code, not the message. `false` submits to the native multi-job
     * scheduler, which queues the job in a nearly unbounded waiting room beyond
     * the pool (queued jobs start as slots free); under any realistic backlog it
     * is queued rather than rejected. Overrides the instance-level
     * `opts.rejectWhenBusy`, whose default is `true` for `parallel: 1` and
     * `false` for `parallel >= 2`.
     */
    rejectWhenBusy?: boolean;
  }

  export interface BatchPrompt {
    /**
     * Correlates streamed chunks and results to this prompt. Auto-minted
     * (`batch-N`) when omitted; the `batch-` prefix is reserved for those
     * mints, so a provided id must not start with it.
     */
    id?: string;
    prompt: Message[];
    /**
     * Per-item options. `rejectWhenBusy` is a group policy — a batch is
     * admitted as one native job, so items that set it must agree (a conflict
     * throws `TypeError` before admission) and the agreed value gates the
     * whole group.
     */
    runOptions?: RunOptions;
  }

  export interface BatchOutputChunk {
    id: string;
    chunk: string;
  }

  export interface BatchResult {
    id: string;
    output: string;
  }

  /** What a single `run()` resolves to. */
  export interface RunResponse extends InferQvacResponse {
    /**
     * Every `"logprobs"` event of this run so far, in order, so they can be
     * read after `await()`. Empty without `generationParams.top_logprobs`.
     * Every entry is kept for the life of the response, listener or not:
     * `top_logprobs` + 1 tokens per generated token.
     */
    logprobs: TokenLogprobs[];
    on(event: "logprobs", cb: (entry: TokenLogprobs) => void): this;
    on<E extends keyof BareEventMap, R>(
      name: E,
      fn: (...args: BareEventMap[E]) => R,
    ): this;
  }

  export interface BatchResponse extends InferQvacResponse {
    ids: string[];
    /** Streamed chunks arrive on the `"output"` event. */
    on(event: "output", cb: (chunk: BatchOutputChunk) => void): this;
    on<E extends keyof BareEventMap, R>(
      name: E,
      fn: (...args: BareEventMap[E]) => R,
    ): this;
    onUpdate(cb: (chunk: BatchOutputChunk) => void): this;
    await(): Promise<BatchResult[]>;
  }

  export interface RuntimeStats {
    TTFT: number;
    TPS: number;
    ppTPS: number;
    /** Final cache tokens for single requests, or the sum across completed batch slots. */
    CacheTokens: number;
    generatedTokens: number;
    promptTokens: number;
    /**
     * Number of prompt renders in this request that provably left the tool
     * definitions out — the template either rejected them, or supplying them
     * did not change the rendered prompt at all. Such a render has its tool
     * list stripped, so no tool grammar constrains it.
     *
     * Read this in one direction only. Non-zero means definitions were dropped
     * and the model did not see them. **0 is not a guarantee that the model saw
     * every definition**: a template that renders only some of the supplied
     * tools changes the render and so reports no drop. Closing that needs the
     * renderer to report what it consumed.
     *
     * Per-inference for single requests; summed across completed slots for
     * batch requests. 0 when no tools were sent.
     */
    toolDefinitionsDropped: number;
    /**
     * How busy the shared backend was, not a property of your request: the
     * mean number of sequences decoded together, weighted by the tokens each
     * engine step carried so the figure tracks how much traffic shared the
     * backend rather than how finely the scheduler sliced its work. Includes
     * overlapping requests from other callers (capped by the `parallel`
     * configuration). 1.0 = the model was effectively yours alone; ~N = your
     * tokens shared compute with N-1 others, so this request's observed `TPS`
     * is roughly the backend's aggregate rate divided by N. Even on a single
     * request it tells apart "slow model" from "busy backend". Always
     * model-level — never per-job.
     */
    avgConcurrentSeq: number;
    backendDevice: "cpu" | "gpu" | "npu";
    /**
     * Draft tokens proposed by speculative decoding, and how many of them
     * the model accepted (llama-server's `draft_n` / `draft_n_accepted`).
     * Present only when the model was loaded with `spec_type`.
     */
    draftTokens?: number;
    draftAcceptedTokens?: number;
    /**
     * Why generation stopped. Per-sequence, so it is reported for a single
     * request on either path (sequential or one prompt on a parallel model).
     *
     * Absent when it cannot be attributed to one request: a `runBatched` group
     * whose prompts stopped for different reasons reports nothing rather than
     * picking one, and the whole-model `runtimeStats()` view omits it while
     * continuous batching is active for the same reason.
     */
    stopReason?:
      | "none"
      | "eos"
      | "antiprompt"
      | "predictionLimit"
      | "sequenceLimit"
      | "contextOverflow";
    /** Vision-encode time for the most recent inference. Multimodal models only. */
    visionEncodeMs?: number;
    /** Vision slice/tile count for the most recent inference. Multimodal models only. */
    visionEncodeTiles?: number;
  }

  export interface FinetuneValidationNone {
    type: "none";
  }

  export interface FinetuneValidationSplit {
    type: "split";
    /** Fraction of training data to hold out for validation (0–1). Default 0.05. */
    fraction?: number;
  }

  export interface FinetuneValidationDataset {
    type: "dataset";
    /** Path to a separate eval dataset file. Must differ from trainDatasetDir. */
    path: string;
  }

  export type FinetuneValidation =
    | FinetuneValidationNone
    | FinetuneValidationSplit
    | FinetuneValidationDataset;

  export interface FinetuneOptions {
    /** Path to training dataset file (.jsonl for SFT, .txt for causal). */
    trainDatasetDir: string;
    /** How to run validation. */
    validation: FinetuneValidation;
    /** Directory (or file path ending in .gguf) for the final LoRA adapter. */
    outputParametersDir: string;
    /** Number of training epochs. Default 1. */
    numberOfEpochs?: number;
    /** Initial learning rate. Default 1e-4. */
    learningRate?: number;
    /** Training sequence length. Default 128. */
    contextLength?: number;
    /** Backend n_batch (tokens per batch). Must be >= microBatchSize and divisible by it. Default 128. */
    batchSize?: number;
    /** Backend n_ubatch (micro-batch size). Must be <= batchSize. Default 128. */
    microBatchSize?: number;
    /** Use SFT (chat) mode when true; causal (next-token) when false. Default false. */
    assistantLossOnly?: boolean;
    /** Comma-separated LoRA target modules (e.g. 'attn_q,attn_k,attn_v,attn_o'). Default: attention Q/K/V/O. */
    loraModules?: string;
    /** LoRA rank. Default 8. */
    loraRank?: number;
    /** LoRA alpha (scaling factor). Default 16.0. */
    loraAlpha?: number;
    /** LoRA init standard deviation. Default 0.02. */
    loraInitStd?: number;
    /** Seed for LoRA weight initialization (0 = non-deterministic). Default 42. */
    loraSeed?: number;
    /** Directory for checkpoints. Default './checkpoints'. */
    checkpointSaveDir?: string;
    /** Save a checkpoint every N optimizer steps (0 = only on pause). Default 0. */
    checkpointSaveSteps?: number;
    /** Path to a custom chat template file (for SFT). */
    chatTemplatePath?: string;
    /** Learning rate scheduler: 'constant', 'cosine', or 'linear'. Default 'cosine'. */
    lrScheduler?: "constant" | "cosine" | "linear";
    /** Minimum learning rate (for cosine/linear schedulers). Default 0. */
    lrMin?: number;
    /** Warmup ratio (0–1). Requires warmupRatioSet: true. Default 0.1. */
    warmupRatio?: number;
    /** When true, compute warmup steps from warmupRatio. */
    warmupRatioSet?: boolean;
    /** Explicit warmup steps (used when warmupStepsSet is true). Default 0. */
    warmupSteps?: number;
    /** When true, use warmupSteps directly instead of ratio. */
    warmupStepsSet?: boolean;
    /** Weight decay. Default 0.01. */
    weightDecay?: number;
  }

  export interface FinetuneProgressStats {
    is_train: boolean;
    loss: number;
    loss_uncertainty: number;
    accuracy: number;
    accuracy_uncertainty: number;
    global_steps: number;
    current_epoch: number;
    current_batch: number;
    total_batches: number;
    elapsed_ms: number;
    eta_ms: number;
  }

  export interface FinetuneHandle {
    on(event: "stats", cb: (stats: FinetuneProgressStats) => void): this;
    removeListener(event: "stats", cb: (stats: FinetuneProgressStats) => void): this;
    await(): Promise<FinetuneResult>;
  }

  export interface FinetuneStats {
    train_loss?: number;
    train_loss_uncertainty?: number;
    val_loss?: number;
    val_loss_uncertainty?: number;
    train_accuracy?: number;
    train_accuracy_uncertainty?: number;
    val_accuracy?: number;
    val_accuracy_uncertainty?: number;
    learning_rate?: number;
    global_steps: number;
    epochs_completed: number;
  }

  export interface FinetuneResult {
    op: "finetune";
    status: "COMPLETED" | "PAUSED";
    stats?: FinetuneStats;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- mirrors `QvacResponse<Output = any>` in @qvac/infer-base.
  export type QvacResponse<Output = any> = InferQvacResponseOf<Output>;

  export type FitRequest = LlamaFitRequest;
  export type FitResult = LlamaFitResult;
  export type FitStatus = LlamaFitStatus;
  export type FitDevice = LlamaFitDevice;
  export type FitStats = LlamaFitStats;
  export type FitUnknownReason = LlamaFitUnknownReason;
}

export = LlmLlamacpp;

// Runtime-redundant: ESM named imports need the top-level `module.exports.X =` form.
/* eslint-disable @typescript-eslint/no-unsafe-member-access -- `module.exports` is untyped CommonJS surface. */
module.exports.validateModelPath = validateModelPath;
module.exports.assessFit = assessFitImpl;
module.exports.QvacResponse = QvacResponse;
/* eslint-enable @typescript-eslint/no-unsafe-member-access */
