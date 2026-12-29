/* eslint-disable @typescript-eslint/no-require-imports -- Bare modules expose CommonJS export shapes. */
import fs = require("bare-fs");
/* eslint-enable @typescript-eslint/no-require-imports */

import type { ParakeetConfigurationParams } from "../parakeet/parakeet";
import { ERR_CODES, QvacErrorAddonASRGgml } from "../../lib/error";
import type { ASRGgmlFiles, ASRRunOptions, DriverContext } from "../types";
import { WholeRecordingDriver } from "../wholeRecordingDriver";

export const ENGINE_COHERE_TRANSCRIBE = "cohere-transcribe" as const;

/** The languages Cohere Transcribe 2.0 and 2.0 Nano were trained on. */
export const COHERE_TRANSCRIBE_LANGUAGES = [
  "ar",
  "de",
  "el",
  "en",
  "es",
  "fr",
  "it",
  "ja",
  "ko",
  "nl",
  "pl",
  "pt",
  "vi",
  "zh",
] as const;

export type CohereTranscribeLanguage =
  "auto" | (typeof COHERE_TRANSCRIBE_LANGUAGES)[number];

/** Cohere Transcribe 2.0 load-time configuration. */
export interface CohereTranscribeConfig {
  /** Maximum CPU threads for inference (0 lets the engine pick). */
  maxThreads?: number;
  /** Select the GPU automatically when backend is auto (default: false). */
  useGPU?: boolean;
  /**
   * Native backend selector: auto (default), cpu, cuda, vulkan, metal, opencl,
   * or an exact ggml device name such as CUDA0. Explicit selection overrides
   * useGPU and fails at load if unavailable.
   */
  backend?: string;
}

/** Cohere Transcribe 2.0 branch of the discriminated engine-config union. */
export interface CohereTranscribeEngineConfig {
  engine: typeof ENGINE_COHERE_TRANSCRIBE;
  cohereTranscribeConfig?: CohereTranscribeConfig;
}

/** Per-call Cohere Transcribe 2.0 options for `run(audio, options)`. */
export interface CohereTranscribeRunOptions {
  /** Spoken language; `"auto"` (default) lets the model detect it. */
  language?: CohereTranscribeLanguage;
  /** Leave out fillers and repeated words (default: false, verbatim). */
  clean?: boolean;
}

const CONFIG_KEYS: readonly string[] = ["maxThreads", "useGPU", "backend"];
const RUN_OPTION_KEYS: readonly string[] = ["language", "clean"];
const LANGUAGES: readonly unknown[] = ["auto", ...COHERE_TRANSCRIBE_LANGUAGES];

function invalid(adds: string): QvacErrorAddonASRGgml {
  return new QvacErrorAddonASRGgml({ code: ERR_CODES.INVALID_CONFIG, adds });
}

/** Validates the per-call options and returns the fields the native job reads. */
export function cohereTranscribeJobFields(
  options: ASRRunOptions | null = {},
): Record<string, unknown> {
  const fields = Object.entries(options ?? {}).filter(
    ([, value]) => value !== undefined,
  );
  for (const [key, value] of fields) {
    if (!RUN_OPTION_KEYS.includes(key)) {
      throw invalid(`${key} is not a valid cohere-transcribe run option`);
    }
    if (key === "language" && !LANGUAGES.includes(value)) {
      throw invalid(`language must be one of ${LANGUAGES.join(", ")}`);
    }
    if (key === "clean" && typeof value !== "boolean") {
      throw invalid("clean must be a boolean");
    }
  }
  return Object.fromEntries(fields);
}

/**
 * Cohere Transcribe 2.0 engine driver: the native side cuts a recording into
 * chunks of at most 35 s and returns one text segment per chunk. Backed by the
 * Cohere support in @qvac/fabric's libllama and libmtmd.
 */
export class CohereTranscribeDriver extends WholeRecordingDriver {
  readonly engineType = ENGINE_COHERE_TRANSCRIBE;

  params: CohereTranscribeConfig;

  private readonly _files: ASRGgmlFiles;

  constructor(
    ctx: DriverContext,
    files: ASRGgmlFiles,
    config: CohereTranscribeEngineConfig,
  ) {
    super(ctx);
    this._files = files;
    this.params = config.cohereTranscribeConfig || {};
  }

  validateConfig(): void {
    const { encoder } = this._files;
    if (typeof encoder !== "string" || encoder.length === 0) {
      throw new QvacErrorAddonASRGgml({
        code: ERR_CODES.MODEL_REQUIRED,
        adds: "files.encoder is required for the cohere-transcribe engine",
      });
    }
    if (!fs.existsSync(encoder)) {
      throw new QvacErrorAddonASRGgml({
        code: ERR_CODES.MODEL_NOT_FOUND,
        adds: encoder,
      });
    }
    for (const key of Object.keys(this.params)) {
      if (!CONFIG_KEYS.includes(key)) {
        throw invalid(
          `${key} is not a valid parameter for cohereTranscribeConfig`,
        );
      }
    }
    const { backend, maxThreads } = this.params;
    if (backend !== undefined && typeof backend !== "string") {
      throw invalid("backend must be a string");
    }
    if (
      maxThreads !== undefined &&
      (!Number.isInteger(maxThreads) || maxThreads < 0)
    ) {
      throw invalid("maxThreads must be a non-negative integer");
    }
  }

  _buildConfigurationParams(): ParakeetConfigurationParams {
    return {
      engineType: ENGINE_COHERE_TRANSCRIBE,
      modelPath: this._files.model,
      encoderPath: this._files.encoder,
      maxThreads: this.params.maxThreads ?? 0,
      useGPU: this.params.useGPU === true,
      backend: this.params.backend ?? "auto",
    };
  }

  protected _jobFields(options: ASRRunOptions | null): Record<string, unknown> {
    return cohereTranscribeJobFields(options);
  }
}
