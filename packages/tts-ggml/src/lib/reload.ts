/**
 * `reload()` configuration: which settings a reload may rewrite, applied
 * against a snapshot so a rejected reload leaves the instance untouched.
 */
import type { TTSConfigurationParams } from "../tts";
import {
  assertConditioningConsistency,
  type TTSConditioningFields,
} from "./conditioning";
import { buildNativeParams } from "./engineParams";
import type {
  EngineSetup,
  SynthesisSettings,
  TTSGgmlRuntimeConfig,
} from "./engineSetup";
import { COREML_KEYS, pickCoremlFields, rejectUnknownCoremlKeys } from "./coreml";
import { applyAudio8Reload } from "./engines/audio8";
import { applyMossReload, assertMossReloadKeepsVoice, assertMossDurationTokens } from "./engines/moss";
import { resolveFabricOptions, validateBackendOption } from "./fabricOptions";
import { ENGINE_MOSS, ENGINE_COSYVOICE3 } from "./engineIds";
import { applyParlerReload } from "./engines/parler";
import { applyQwen3TtsReload } from "./engines/qwen3tts";
import { validateOutputSampleRate } from "./setup";

/** Everything reload() may overwrite, so a rejected reload can undo itself. */
interface ReloadableState {
  language?: string;
  useGPU?: boolean;
  backend?: string;
  outputSampleRate: number | null;
  settings: SynthesisSettings;
}

function captureReloadableState(setup: EngineSetup): ReloadableState {
  return {
    language: setup.config.language,
    useGPU: setup.config.useGPU,
    backend: setup.config.backend,
    outputSampleRate: setup.outputSampleRate,
    settings: { ...setup.settings },
  };
}

function restoreReloadableState(
  setup: EngineSetup,
  state: ReloadableState,
): void {
  setup.config.language = state.language;
  setup.config.useGPU = state.useGPU;
  setup.config.backend = state.backend;
  setup.outputSampleRate = state.outputSampleRate;
  const live = setup.settings as Record<string, unknown>;
  const snapshot = state.settings as Record<string, unknown>;
  for (const key of new Set([...Object.keys(live), ...Object.keys(snapshot)])) {
    live[key] = snapshot[key];
  }
}

function applyReloadableRuntimeConfig(
  setup: EngineSetup,
  newConfig: Record<string, unknown>,
): void {
  assertMossReloadKeepsVoice(setup, newConfig);
  const runtimeConfig = newConfig as Partial<TTSGgmlRuntimeConfig>;
  validateBackendOption(setup.engineType, runtimeConfig.backend);
  if (runtimeConfig.backend !== undefined) setup.config.backend = runtimeConfig.backend;
  Object.assign(setup.settings, resolveFabricOptions(setup.engineType, { ...setup.settings, ...newConfig }));
  if (setup.engineType === ENGINE_MOSS && newConfig.nCtx !== undefined) {
    setup.settings.nCtx = newConfig.nCtx as number;
  }
  if (setup.engineType === ENGINE_COSYVOICE3 && newConfig.greedy !== undefined) {
    if (typeof newConfig.greedy !== "boolean") throw new Error("greedy must be a boolean");
    setup.settings.greedy = newConfig.greedy;
  }
  if (runtimeConfig.language !== undefined) {
    setup.config.language = runtimeConfig.language;
  }
  if (runtimeConfig.useGPU !== undefined) {
    setup.config.useGPU = runtimeConfig.useGPU;
  }
  if (runtimeConfig.outputSampleRate !== undefined) {
    setup.outputSampleRate = validateOutputSampleRate(
      runtimeConfig.outputSampleRate,
    );
  }
  applyCoremlReload(setup, newConfig);
  applyAudio8Reload(setup, newConfig);
  applyMossReload(setup, newConfig);
  applyQwen3TtsReload(setup, newConfig);
  if (setup.engineType === ENGINE_MOSS) {
    assertMossDurationTokens(setup.settings.durationTokens, "reload", setup.settings.maxNewTokens);
  }
}

// Each Core ML key given replaces the instance's value; buildNativeParams
// validates the result, so a rejected one rolls back.
function applyCoremlReload(
  setup: EngineSetup,
  newConfig: Record<string, unknown>,
): void {
  rejectUnknownCoremlKeys(newConfig, "reload");
  const fields = pickCoremlFields(newConfig);
  for (const key of COREML_KEYS) {
    if (newConfig[key] !== undefined) {
      Object.assign(setup.settings, { [key]: fields[key] });
    }
  }
}

// Cross-engine conditioning is reloadable on every engine that supports it,
// so both families change emotion the same way.
function applyReloadableConditioning(
  setup: EngineSetup,
  newConfig: Record<string, unknown>,
): void {
  const conditioning = newConfig as Partial<TTSConditioningFields>;
  if (
    conditioning.emotion === undefined &&
    conditioning.pace === undefined
  ) {
    return;
  }
  if (conditioning.emotion !== undefined) {
    setup.settings.emotion = conditioning.emotion;
  }
  if (conditioning.pace !== undefined) {
    setup.settings.pace = conditioning.pace;
  }
  assertConditioningConsistency(setup, "reload");
}

/**
 * Apply the new configuration and build the native parameters from it. A
 * rejected value leaves the instance exactly as it was, so a later partial
 * reload is not validated against state the caller never accepted.
 */
export function applyReloadableConfig(
  setup: EngineSetup,
  newConfig: Record<string, unknown>,
): TTSConfigurationParams {
  const snapshot = captureReloadableState(setup);
  try {
    applyReloadableRuntimeConfig(setup, newConfig);
    applyReloadableConditioning(setup, newConfig);
    applyParlerReload(setup, newConfig);
    return buildNativeParams(setup);
  } catch (error) {
    restoreReloadableState(setup, snapshot);
    throw error;
  }
}

export interface PreparedReload {
  /** The native parameters of the new configuration. */
  parameters: TTSConfigurationParams;
  /** Puts back the configuration the instance had before this reload. */
  restore: () => void;
}

/**
 * `applyReloadableConfig` that can be undone after it succeeded: a reload
 * whose native activation fails keeps the last configuration that loaded.
 */
export function prepareReload(
  setup: EngineSetup,
  newConfig: Record<string, unknown>,
): PreparedReload {
  const snapshot = captureReloadableState(setup);
  const parameters = applyReloadableConfig(setup, newConfig);
  return {
    parameters,
    restore: () => restoreReloadableState(setup, snapshot),
  };
}
