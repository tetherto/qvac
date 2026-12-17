/* eslint-disable @typescript-eslint/no-require-imports -- Bare modules expose CommonJS export shapes. */
import path = require("bare-path");
/* eslint-enable @typescript-eslint/no-require-imports */
import type { TTSConfigurationParams } from "../../tts";
import { ENGINE_QWEN3_TTS } from "../engineIds";
import type { EngineSetup, ModelPaths } from "../engineSetup";
import { firstNonEmpty, readDirSafe, type NormalizedFiles } from "../modelFiles";
import { assignBackendParams, assignSamplingParams } from "../nativeParams";
import { setOptionNames } from "../options";

export const QWEN3_TTS_NATIVE_SAMPLE_RATE = 24000;
// tools/mtmd/mtmd-helper-gen.cpp accepts these codes and the language names
// they stand for, case-insensitively, plus "auto".
export const QWEN3_TTS_LANGUAGES = [
  "auto",
  "zh",
  "chinese",
  "en",
  "english",
  "de",
  "german",
  "it",
  "italian",
  "pt",
  "portuguese",
  "es",
  "spanish",
  "ja",
  "japanese",
  "ko",
  "korean",
  "fr",
  "french",
  "ru",
  "russian",
] as const;
// The talker GGUF (`qwen3-tts-q5_k_m.gguf`, `Qwen3-TTS-12Hz-1.7B-Base-Q4_K_M.gguf`)
// and its projector (`qwen3-tts-codec-f16.gguf`, `mmproj-Qwen3-TTS-…-Q8_0.gguf`).
export const QWEN3_TTS_MODEL_RE = /^qwen3-tts(?!.*codec).*\.gguf$/i;
export const QWEN3_TTS_CODEC_RE =
  /^(?:mmproj-.*qwen3-tts.*|qwen3-tts.*codec.*)\.gguf$/i;
export const QWEN3_TTS_VOICE_KEYS = [
  "voice",
  "instruct",
  "referenceAudio",
  "referenceText",
] as const;
export type Qwen3TtsVoiceKey = (typeof QWEN3_TTS_VOICE_KEYS)[number];
export type Qwen3TtsVoiceFieldsResolved = Partial<Record<Qwen3TtsVoiceKey, string>>;

/**
 * Whose voice a Qwen3-TTS synthesis uses. Accepted at construction, on
 * `reload()`, and per call; a per-call speaker (`voice` or `referenceAudio`)
 * replaces the configured one with its transcript, a per-call
 * `referenceText` alone corrects the configured transcript, and a per-call
 * `instruct` replaces the configured one. Which fields a checkpoint takes
 * depends on its variant:
 * - Base: `referenceAudio` (speaker-embedding cloning), plus `referenceText`
 *   for transcript-conditioned cloning;
 * - CustomVoice: `voice`, a preset speaker, and on 1.7B a style `instruct`;
 * - VoiceDesign: `instruct`, a natural-language voice description (required).
 */
export interface Qwen3TtsVoiceFields {
  voice?: string;
  instruct?: string;
  referenceAudio?: string;
  referenceText?: string;
}

/** Qwen3-TTS synthesis knobs a constructor or `reload()` may carry. */
export interface Qwen3TtsSamplingFields {
  temperature?: number;
  topK?: number;
  topP?: number;
  maxFrames?: number;
  repeatPenalty?: number;
  maxReferenceSeconds?: number;
  seed?: number;
  threads?: number;
  nCtx?: number;
  interleaveText?: boolean;
}

/** The voice fields present on `source`; undefined when none are set. */
export function pickQwen3TtsVoiceFields(
  source: Qwen3TtsVoiceFields | null | undefined,
): Qwen3TtsVoiceFieldsResolved | undefined {
  if (source == null || typeof source !== "object") return undefined;
  const out: Qwen3TtsVoiceFieldsResolved = {};
  let any = false;
  for (const key of QWEN3_TTS_VOICE_KEYS) {
    const value: unknown = source[key];
    if (value == null || value === "") continue;
    if (typeof value !== "string") {
      throw new Error(`tts-ggml: qwen3-tts ${key} must be a string`);
    }
    out[key] = value;
    any = true;
  }
  return any ? out : undefined;
}

/**
 * The one file in `modelDir` that matches `pattern`. A talker and its
 * projector must come from the same checkpoint, so two candidates are an
 * error rather than a guess.
 */
function findOneInDir(
  modelDir: string | undefined,
  pattern: RegExp,
  fileKey: string,
): string | undefined {
  const matches = readDirSafe(modelDir).filter((name) => pattern.test(name));
  if (matches.length === 0 || !modelDir) return undefined;
  if (matches.length > 1) {
    throw new Error(
      `tts-ggml: modelDir holds several Qwen3-TTS candidates for ` +
        `files.${fileKey} (${matches.sort().join(", ")}); name the file ` +
        "explicitly",
    );
  }
  return path.join(modelDir, matches[0]);
}

export function hasQwen3TtsModelDir(modelDir: string): boolean {
  return readDirSafe(modelDir).some((name) => QWEN3_TTS_MODEL_RE.test(name));
}

export function resolveQwen3TtsModelPaths(
  files: NormalizedFiles,
): Pick<
  ModelPaths,
  "qwen3TtsModelPath" | "qwen3TtsCodecPath" | "qwen3TtsCoremlModelPath"
> {
  return {
    qwen3TtsModelPath: firstNonEmpty(
      files.qwen3TtsModel,
      files.qwen3TtsModel ? undefined : findOneInDir(files.modelDir, QWEN3_TTS_MODEL_RE, "qwen3TtsModel"),
    ),
    qwen3TtsCodecPath: firstNonEmpty(
      files.qwen3TtsCodec,
      files.qwen3TtsCodec ? undefined : findOneInDir(files.modelDir, QWEN3_TTS_CODEC_RE, "qwen3TtsCodec"),
    ),
    qwen3TtsCoremlModelPath: files.qwen3TtsCoreml,
  };
}

/**
 * Voice fields are strings, and `''` clears one. Anything else would be
 * merged into the settings and then dropped by the parameter builder, so the
 * engine would quietly synthesize with a different voice.
 */
function assertQwen3TtsVoiceStrings(
  fields: Partial<Record<Qwen3TtsVoiceKey, unknown>>,
  where: string,
): void {
  for (const key of QWEN3_TTS_VOICE_KEYS) {
    const value = fields[key];
    if (value === undefined || typeof value === "string") continue;
    throw new Error(
      `tts-ggml: ${where}: qwen3-tts ${key} must be a string ('' clears it)`,
    );
  }
}

/** A string `instruct`; CosyVoice3's structured controls are not Qwen3-TTS instructions. */
export function assertQwen3TtsInstructIsText(value: unknown, where: string): void {
  if (value === undefined || typeof value === "string") return;
  throw new Error(
    `tts-ggml: ${where}: qwen3-tts instruct must be a string (a style ` +
      "instruction or a voice description), not a CosyVoice3 control object",
  );
}

/** Mirrors validateVoice in Qwen3TtsModel.cpp, which stays the source of truth. */
export function assertQwen3TtsVoiceConsistent(
  voice: Qwen3TtsVoiceFields,
  where: string,
): void {
  if (voice.voice && voice.referenceAudio) {
    throw new Error(
      `tts-ggml: ${where}: voice and referenceAudio are two speaker ` +
        "sources; qwen3-tts takes one per synthesis",
    );
  }
  if (voice.referenceText && !voice.referenceAudio) {
    throw new Error(
      `tts-ggml: ${where}: referenceText needs a referenceAudio to transcribe`,
    );
  }
}

function assertLanguage(language: string | undefined, where: string): void {
  if (language === undefined || language === "") return;
  if ((QWEN3_TTS_LANGUAGES as readonly string[]).includes(language.toLowerCase())) {
    return;
  }
  throw new Error(
    `tts-ggml: ${where}: unsupported qwen3-tts language '${language}'; use ` +
      "auto, zh, en, de, it, pt, es, ja, ko, fr or ru",
  );
}

function assertRange(
  ok: boolean,
  name: string,
  rule: string,
  where: string,
): void {
  if (ok) return;
  throw new Error(`tts-ggml: ${where}: ${name} must be ${rule}`);
}

// The native config reads these knobs as signed 32-bit integers, and the
// parameter builder narrows them with `| 0`, which wraps anything larger.
const INT32_MAX = 2147483647;

function assertInt(
  value: number,
  min: number,
  name: string,
  where: string,
  note = "",
): void {
  const ok = Number.isInteger(value) && value >= min && value <= INT32_MAX;
  assertRange(ok, name, `an integer >= ${min} and <= ${INT32_MAX}${note}`, where);
}

/** Mirrors validateSampling / validateRuntime in Qwen3TtsModel.cpp. */
export function assertQwen3TtsSamplingValid(
  sampling: Qwen3TtsSamplingFields,
  where: string,
): void {
  const { temperature, topK, topP, maxFrames, repeatPenalty } = sampling;
  const { maxReferenceSeconds, seed, threads, nCtx, interleaveText } = sampling;
  if (temperature !== undefined) {
    assertRange(Number.isFinite(temperature) && temperature >= 0, "temperature", "a finite number >= 0 (0 = greedy)", where);
  }
  if (topK !== undefined) assertInt(topK, 1, "topK", where);
  if (topP !== undefined) assertRange(topP > 0 && topP <= 1, "topP", "in (0, 1]", where);
  if (maxFrames !== undefined) {
    assertInt(maxFrames, 0, "maxFrames", where, " (0 = engine default)");
  }
  if (repeatPenalty !== undefined) {
    assertRange(Number.isFinite(repeatPenalty) && repeatPenalty >= 1, "repeatPenalty", "a finite number >= 1", where);
  }
  if (maxReferenceSeconds !== undefined) {
    assertInt(maxReferenceSeconds, 1, "maxReferenceSeconds", where);
  }
  if (seed !== undefined) assertInt(seed, 0, "seed", where);
  if (threads !== undefined) assertInt(threads, 1, "threads", where);
  if (nCtx !== undefined) assertInt(nCtx, 1, "nCtx", where);
  if (interleaveText !== undefined) {
    assertRange(typeof interleaveText === "boolean", "interleaveText", "a boolean", where);
  }
}

function samplingFromSettings(setup: EngineSetup): Qwen3TtsSamplingFields {
  const s = setup.settings;
  return {
    temperature: s.temperature,
    topK: s.topK,
    topP: s.topP,
    maxFrames: s.maxFrames,
    repeatPenalty: s.repeatPenalty,
    maxReferenceSeconds: s.maxReferenceSeconds,
    seed: s.seed,
    threads: s.threads,
    nCtx: s.nCtx,
    interleaveText: s.interleaveText,
  };
}

function voiceFromSettings(setup: EngineSetup): Qwen3TtsVoiceFields {
  return {
    voice: setup.settings.voice,
    instruct: setup.settings.instruct,
    referenceAudio: setup.settings.referenceAudio,
    referenceText: setup.settings.referenceText,
  };
}

function assertQwen3TtsOutput(setup: EngineSetup): void {
  if (setup.backend.enhancerGgufPath || setup.backend.denoiserGgufPath) {
    throw new Error(
      "tts-ggml: the LavaSR enhancer/denoiser are not supported with the " +
        "qwen3-tts engine. Drop lavasrEnhancer / lavasrDenoiser.",
    );
  }
  const rate = setup.outputSampleRate;
  if (rate == null || rate === QWEN3_TTS_NATIVE_SAMPLE_RATE) return;
  throw new Error(
    "tts-ggml: outputSampleRate must be 24000 for qwen3-tts, which emits " +
      `its native 24 kHz only (got ${rate})`,
  );
}

/** Constructor-time rules: Qwen3-TTS's own, and its options on other engines. */
export function assertQwen3TtsOptions(setup: EngineSetup): void {
  if (setup.engineType !== ENGINE_QWEN3_TTS) {
    const qwenOnly = setOptionNames({
      interleaveText: setup.settings.interleaveText,
      maxReferenceSeconds: setup.settings.maxReferenceSeconds,
    });
    if (qwenOnly.length === 0) return;
    throw new Error(
      `tts-ggml: ${qwenOnly.join(", ")} are qwen3-tts-only options ` +
        `(engine is ${setup.engineType})`,
    );
  }
  assertQwen3TtsOutput(setup);
  assertLanguage(setup.config.language, "constructor");
  const voice = voiceFromSettings(setup);
  assertQwen3TtsVoiceStrings(voice, "constructor");
  assertQwen3TtsVoiceConsistent(voice, "constructor");
  assertQwen3TtsSamplingValid(samplingFromSettings(setup), "constructor");
  assertQwen3TtsCoremlStrict(setup, "constructor");
}

/** coremlStrict refuses the ggml fallback, so it needs a predictor to load. */
function assertQwen3TtsCoremlStrict(setup: EngineSetup, where: string): void {
  if (setup.settings.coremlStrict !== true || setup.paths.qwen3TtsCoremlModelPath) {
    return;
  }
  throw new Error(
    `tts-ggml: ${where}: coremlStrict needs a Core ML code predictor ` +
      "(files.qwen3TtsCoreml)",
  );
}

/** The voice a per-call override synthesizes with; mirrors Qwen3TtsModel::mergeVoice. */
function mergeQwen3TtsVoice(
  setup: EngineSetup,
  fields: Qwen3TtsVoiceFieldsResolved,
): Qwen3TtsVoiceFields {
  const merged = voiceFromSettings(setup);
  if (fields.voice || fields.referenceAudio) {
    merged.voice = fields.voice;
    merged.referenceAudio = fields.referenceAudio;
    merged.referenceText = fields.referenceText;
  } else if (fields.referenceText) {
    merged.referenceText = fields.referenceText;
  }
  if (fields.instruct) merged.instruct = fields.instruct;
  return merged;
}

/** Extract and check the per-call Qwen3-TTS fields; undefined when none are set. */
export function resolveQwen3TtsJobFields(
  setup: EngineSetup,
  source: Qwen3TtsVoiceFields | null | undefined,
  where: string,
): Qwen3TtsVoiceFieldsResolved | undefined {
  assertQwen3TtsInstructIsText(source?.instruct, where);
  const fields = pickQwen3TtsVoiceFields(source);
  if (!fields) return undefined;
  assertQwen3TtsVoiceConsistent(mergeQwen3TtsVoice(setup, fields), where);
  return fields;
}

export function buildQwen3TtsParams(setup: EngineSetup): TTSConfigurationParams {
  const { paths, settings } = setup;
  const parameters: TTSConfigurationParams = {
    engineType: ENGINE_QWEN3_TTS,
    qwen3TtsModelPath: paths.qwen3TtsModelPath || "",
    qwen3TtsCodecPath: paths.qwen3TtsCodecPath || "",
  };
  if (paths.qwen3TtsCoremlModelPath) {
    parameters.qwen3TtsCoremlModelPath = paths.qwen3TtsCoremlModelPath;
  }
  for (const key of QWEN3_TTS_VOICE_KEYS) {
    const value = settings[key];
    if (value) parameters[key] = value;
  }
  if (setup.config.language) parameters.language = setup.config.language;
  if (settings.interleaveText !== undefined) {
    parameters.interleaveText = settings.interleaveText;
  }
  if (settings.repeatPenalty != null) {
    parameters.repeatPenalty = Number(settings.repeatPenalty);
  }
  if (settings.maxReferenceSeconds != null) {
    parameters.maxReferenceSeconds = settings.maxReferenceSeconds | 0;
  }
  if (settings.nCtx != null) parameters.nCtx = settings.nCtx | 0;
  assignSamplingParams(setup, parameters);
  assignBackendParams(setup, parameters);
  return parameters;
}

const RELOAD_SAMPLING_KEYS = [
  "temperature",
  "topK",
  "topP",
  "maxFrames",
  "repeatPenalty",
  "maxReferenceSeconds",
  "seed",
  "threads",
  "nCtx",
  "interleaveText",
] as const;

/**
 * The voice a reload lands on. A nonempty `voice` or `referenceAudio` is a new
 * speaker and replaces the configured one with its transcript, as a per-call
 * override does. `''` clears only its own field, so clearing an unused one
 * keeps the active speaker; clearing the recording also drops the transcript
 * that described it.
 */
function mergeQwen3TtsReloadVoice(
  setup: EngineSetup,
  config: Qwen3TtsVoiceFields,
): Qwen3TtsVoiceFields {
  const merged = voiceFromSettings(setup);
  if (config.voice || config.referenceAudio) {
    merged.voice = config.voice;
    merged.referenceAudio = config.referenceAudio;
    merged.referenceText = config.referenceText;
  } else {
    if (config.voice === "") merged.voice = "";
    if (config.referenceAudio === "") {
      merged.referenceAudio = "";
      merged.referenceText = "";
    }
    if (config.referenceText !== undefined) {
      merged.referenceText = config.referenceText;
    }
  }
  if (config.instruct !== undefined) merged.instruct = config.instruct;
  return merged;
}

/**
 * Voice, instruct and the synthesis knobs are reloadable; language, output
 * rate and coremlStrict land through the shared runtime step and are checked
 * here. A rejected reload is rolled back by applyReloadableConfig.
 */
export function applyQwen3TtsReload(
  setup: EngineSetup,
  newConfig: Record<string, unknown>,
): void {
  if (setup.engineType !== ENGINE_QWEN3_TTS) return;
  assertQwen3TtsInstructIsText(newConfig.instruct, "reload");
  assertQwen3TtsVoiceStrings(newConfig, "reload");
  const config = newConfig as Qwen3TtsVoiceFields & Qwen3TtsSamplingFields;
  const voice = mergeQwen3TtsReloadVoice(setup, config);
  const sampling = { ...samplingFromSettings(setup) };
  for (const key of RELOAD_SAMPLING_KEYS) {
    if (config[key] !== undefined) {
      (sampling as Record<string, unknown>)[key] = config[key];
    }
  }
  assertQwen3TtsVoiceConsistent(voice, "reload");
  assertQwen3TtsSamplingValid(sampling, "reload");
  assertLanguage(setup.config.language, "reload");
  assertQwen3TtsOutput(setup);
  assertQwen3TtsCoremlStrict(setup, "reload");
  Object.assign(setup.settings, voice, sampling);
}
