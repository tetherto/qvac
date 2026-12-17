import type { TTSConfigurationParams } from "../../tts";
import type { EngineSetup, ModelPaths } from "../engineSetup";
import { type NormalizedFiles } from "../modelFiles";
export declare const QWEN3_TTS_NATIVE_SAMPLE_RATE = 24000;
export declare const QWEN3_TTS_LANGUAGES: readonly ["auto", "zh", "chinese", "en", "english", "de", "german", "it", "italian", "pt", "portuguese", "es", "spanish", "ja", "japanese", "ko", "korean", "fr", "french", "ru", "russian"];
export declare const QWEN3_TTS_MODEL_RE: RegExp;
export declare const QWEN3_TTS_CODEC_RE: RegExp;
export declare const QWEN3_TTS_VOICE_KEYS: readonly ["voice", "instruct", "referenceAudio", "referenceText"];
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
export declare function pickQwen3TtsVoiceFields(source: Qwen3TtsVoiceFields | null | undefined): Qwen3TtsVoiceFieldsResolved | undefined;
export declare function hasQwen3TtsModelDir(modelDir: string): boolean;
export declare function resolveQwen3TtsModelPaths(files: NormalizedFiles): Pick<ModelPaths, "qwen3TtsModelPath" | "qwen3TtsCodecPath" | "qwen3TtsCoremlModelPath">;
/** A string `instruct`; CosyVoice3's structured controls are not Qwen3-TTS instructions. */
export declare function assertQwen3TtsInstructIsText(value: unknown, where: string): void;
/** Mirrors validateVoice in Qwen3TtsModel.cpp, which stays the source of truth. */
export declare function assertQwen3TtsVoiceConsistent(voice: Qwen3TtsVoiceFields, where: string): void;
/** Mirrors validateSampling / validateRuntime in Qwen3TtsModel.cpp. */
export declare function assertQwen3TtsSamplingValid(sampling: Qwen3TtsSamplingFields, where: string): void;
/** Constructor-time rules: Qwen3-TTS's own, and its options on other engines. */
export declare function assertQwen3TtsOptions(setup: EngineSetup): void;
/** Extract and check the per-call Qwen3-TTS fields; undefined when none are set. */
export declare function resolveQwen3TtsJobFields(setup: EngineSetup, source: Qwen3TtsVoiceFields | null | undefined, where: string): Qwen3TtsVoiceFieldsResolved | undefined;
export declare function buildQwen3TtsParams(setup: EngineSetup): TTSConfigurationParams;
/**
 * Voice, instruct and the synthesis knobs are reloadable; language, output
 * rate and coremlStrict land through the shared runtime step and are checked
 * here. A rejected reload is rolled back by applyReloadableConfig.
 */
export declare function applyQwen3TtsReload(setup: EngineSetup, newConfig: Record<string, unknown>): void;
