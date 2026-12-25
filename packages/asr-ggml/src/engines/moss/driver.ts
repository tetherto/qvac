import type { ParakeetConfigurationParams } from "../parakeet/parakeet";
import { ERR_CODES_PARAKEET, QvacErrorAddonASRGgml } from "../../lib/error";
import type { MossTranscribeProgress } from "../../lib/types";
import type { ASRGgmlFiles, ASRRunOptions, DriverContext } from "../types";
import { WholeRecordingDriver } from "../wholeRecordingDriver";

export const ENGINE_MOSS_TRANSCRIBE = "moss-transcribe" as const;

/** MOSS-Transcribe-Diarize load-time configuration. */
export interface MossTranscribeConfig {
  /** Maximum CPU threads for inference (0 lets the engine pick). */
  maxThreads?: number;
  /** Select the GPU automatically when backend is auto (default: false). */
  useGPU?: boolean;
  /**
   * Native backend selector: auto (default), cpu, cuda, vulkan, metal, or an
   * exact ggml device name such as CUDA0. Explicit selection overrides
   * useGPU and fails at load if unavailable.
   */
  backend?: string;
  /** @deprecated Ignored. Native backend discovery is automatic. */
  backendsDir?: string;
}

/** MOSS-Transcribe-Diarize branch of the discriminated engine-config union. */
export interface MossTranscribeEngineConfig {
  engine: typeof ENGINE_MOSS_TRANSCRIBE;
  mossTranscribeConfig?: MossTranscribeConfig;
}

/**
 * Per-call MOSS-Transcribe-Diarize options for `run(audio, options)`. Each is
 * optional; unset fields keep the model's defaults.
 */
export interface MossTranscribeRunOptions {
  /**
   * Names, brands and domain terms likely to appear in the audio; the model
   * spells them as given. Up to 64 entries of up to 64 UTF-8 bytes each.
   */
  hotwords?: string[];
  /** Replaces the default transcription instruction (excludes `hotwords`). */
  prompt?: string;
  /** Bound on generated tokens (0 or unset = model default). */
  maxNewTokens?: number;
  onProgress?: (progress: MossTranscribeProgress) => void;
}

const MOSS_CONFIG_KEYS: readonly string[] = [
  "maxThreads",
  "useGPU",
  "backend",
  "backendsDir",
];
const MOSS_RUN_OPTION_KEYS: readonly string[] = [
  "hotwords",
  "prompt",
  "maxNewTokens",
  "onProgress",
];
const MAX_HOTWORDS = 64;
const MAX_HOTWORD_BYTES = 64;
const ONE_BYTE_LIMIT = 0x80;
const TWO_BYTE_LIMIT = 0x800;
const THREE_BYTE_LIMIT = 0x10000;
const MAX_PROMPT_BYTES = 8192;
const MAX_NATIVE_INT = 2147483647;

function invalidRunOption(adds: string): QvacErrorAddonASRGgml {
  return new QvacErrorAddonASRGgml({
    code: ERR_CODES_PARAKEET.INVALID_CONFIG,
    adds,
  });
}

/** Preserve native selector names; availability is checked by the engine. */
export function mossTranscribeBackend(value: unknown): string {
  if (value === undefined) return "auto";
  if (typeof value !== "string") {
    throw invalidRunOption("backend must be a string");
  }
  return value;
}

function utf8Bytes(codePoint: number): number {
  if (codePoint < ONE_BYTE_LIMIT) return 1;
  if (codePoint < TWO_BYTE_LIMIT) return 2;
  return codePoint < THREE_BYTE_LIMIT ? 3 : 4;
}

function utf8Length(text: string): number {
  let bytes = 0;
  for (const character of text) {
    bytes += utf8Bytes(character.codePointAt(0) ?? 0);
  }
  return bytes;
}

function isHotword(value: unknown): boolean {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    utf8Length(value) <= MAX_HOTWORD_BYTES
  );
}

function assertHotwords(hotwords: unknown): void {
  if (hotwords === undefined) return;
  if (
    !Array.isArray(hotwords) ||
    hotwords.length > MAX_HOTWORDS ||
    !hotwords.every(isHotword)
  ) {
    throw invalidRunOption(
      `hotwords must be an array of up to ${MAX_HOTWORDS} non-empty strings of at most ` +
        `${MAX_HOTWORD_BYTES} UTF-8 bytes`,
    );
  }
}

function assertPrompt(prompt: unknown, hotwords: unknown): void {
  if (prompt === undefined) return;
  if (typeof prompt !== "string" || utf8Length(prompt) > MAX_PROMPT_BYTES) {
    throw invalidRunOption(
      `prompt must be a string of at most ${MAX_PROMPT_BYTES} UTF-8 bytes`,
    );
  }
  if (hotwords !== undefined) {
    throw invalidRunOption(
      "prompt replaces the default instruction and cannot be combined with hotwords",
    );
  }
}

function assertMaxNewTokens(value: unknown): void {
  if (value === undefined) return;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > MAX_NATIVE_INT
  ) {
    throw invalidRunOption(
      `maxNewTokens must be an integer in [0, ${MAX_NATIVE_INT}]`,
    );
  }
}

function assertKnownRunOptions(options: Record<string, unknown>): void {
  for (const key of Object.keys(options)) {
    if (!MOSS_RUN_OPTION_KEYS.includes(key)) {
      throw invalidRunOption(
        `${key} is not a valid moss-transcribe run option`,
      );
    }
  }
}

/** Validates the per-call options and returns the fields the native job reads. */
export function mossTranscribeJobFields(
  options: ASRRunOptions | null = {},
): Record<string, unknown> {
  const fields = (options ?? {}) as Record<string, unknown>;
  assertKnownRunOptions(fields);
  assertHotwords(fields.hotwords);
  assertPrompt(fields.prompt, fields.hotwords);
  assertMaxNewTokens(fields.maxNewTokens);
  if (
    fields.onProgress !== undefined &&
    typeof fields.onProgress !== "function"
  ) {
    throw invalidRunOption("onProgress must be a function");
  }
  const present = MOSS_RUN_OPTION_KEYS.filter(
    (key) => key !== "onProgress" && fields[key] !== undefined,
  );
  const job = Object.fromEntries(present.map((key) => [key, fields[key]]));
  if (fields.onProgress !== undefined) job.emitProgress = true;
  return job;
}

/**
 * MOSS-Transcribe-Diarize engine driver: one pass over a whole recording
 * that returns timestamped, speaker-labelled segments. Backed by the
 * speech-cpp parakeet engine's MOSS transcriber through the shared native
 * binding.
 */
export class MossTranscribeDriver extends WholeRecordingDriver {
  readonly engineType = ENGINE_MOSS_TRANSCRIBE;

  params: MossTranscribeConfig;

  private readonly _files: { model: string };

  constructor(
    ctx: DriverContext,
    files: ASRGgmlFiles,
    config: MossTranscribeEngineConfig,
  ) {
    super(ctx);
    this._files = { model: files.model };
    this.params = config.mossTranscribeConfig || {};
  }

  validateConfig(): void {
    mossTranscribeBackend(this.params.backend);
    for (const key of Object.keys(this.params)) {
      if (!MOSS_CONFIG_KEYS.includes(key)) {
        throw new QvacErrorAddonASRGgml({
          code: ERR_CODES_PARAKEET.INVALID_CONFIG,
          adds: `${key} is not a valid parameter for mossTranscribeConfig`,
        });
      }
    }
  }

  _buildConfigurationParams(): ParakeetConfigurationParams {
    return {
      engineType: ENGINE_MOSS_TRANSCRIBE,
      modelPath: this._files.model || "",
      maxThreads: this.params.maxThreads ?? 0,
      useGPU: this.params.useGPU === true,
      backend: mossTranscribeBackend(this.params.backend),
      backendsDir: this.params.backendsDir,
    };
  }

  protected _jobFields(options: ASRRunOptions | null): Record<string, unknown> {
    return mossTranscribeJobFields(options);
  }
}
