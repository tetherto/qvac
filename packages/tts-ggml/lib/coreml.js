"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.COREML_KEYS = exports.COREML_COMPUTE_UNITS = exports.COREML_PREWARM = exports.COREML_WAIT = exports.COREML_GENERATE = exports.COREML_USE = void 0;
exports.rejectUnknownCoremlKeys = rejectUnknownCoremlKeys;
exports.takesCoremlOptions = takesCoremlOptions;
exports.resolveNativeCoreml = resolveNativeCoreml;
exports.assertNoPerCallCoreml = assertNoPerCallCoreml;
exports.pickCoremlFields = pickCoremlFields;
exports.parseCoremlJson = parseCoremlJson;
exports.assertCoremlPrewarmArgs = assertCoremlPrewarmArgs;
/**
 * Apple Core ML options of the engines on tts-cpp's shared Core ML runtime
 * (every engine but Pocket, MOSS and Qwen3-TTS): validation, the mapping of
 * the `coreml` switch and the flat `coreml*` keys (plus Parler's
 * `coremlStrict` alias) onto the resolved keys the native addon reads, and the
 * status and prewarm payloads.
 */
const engineIds_1 = require("./engineIds");
exports.COREML_USE = ["auto", "off", "require"];
exports.COREML_GENERATE = ["never", "background"];
exports.COREML_WAIT = ["none", "construct", "call"];
exports.COREML_PREWARM = ["none", "minimal", "predicted", "all"];
exports.COREML_COMPUTE_UNITS = [
    "all",
    "cpu_and_ane",
    "cpu_and_gpu",
    "cpu_only",
];
exports.COREML_KEYS = [
    "coreml",
    "coremlCache",
    "coremlUse",
    "coremlGenerate",
    "coremlWait",
    "coremlComputeUnits",
    "coremlPrewarm",
    "coremlStrictWaitMs",
    "coremlMemoryBudgetBytes",
];
const RUNTIME_ENUMS = {
    coremlUse: exports.COREML_USE,
    coremlGenerate: exports.COREML_GENERATE,
    coremlWait: exports.COREML_WAIT,
    coremlComputeUnits: exports.COREML_COMPUTE_UNITS,
    coremlPrewarm: exports.COREML_PREWARM,
};
const RUNTIME_COUNTS = {
    coremlStrictWaitMs: 0,
    coremlMemoryBudgetBytes: 1,
};
function setKeys(source) {
    return exports.COREML_KEYS.filter((key) => source[key] !== undefined);
}
// Parler's own Core ML keys, validated with the Parler options.
const PARLER_ONLY_KEYS = ["coremlDecoder", "coremlStrict"];
/** Rejects a misspelled flat `coreml*` key, which would otherwise be ignored silently. */
function rejectUnknownCoremlKeys(source, where) {
    const values = source;
    for (const key of Object.keys(values)) {
        if (key.startsWith("coreml") &&
            values[key] !== undefined &&
            !exports.COREML_KEYS.includes(key) &&
            !PARLER_ONLY_KEYS.includes(key)) {
            throw new Error(`tts-ggml: ${where}: ${key} is not a Core ML option (${exports.COREML_KEYS.join(", ")})`);
        }
    }
}
function validateRuntimeOptions(source, where) {
    const options = {};
    for (const [key, values] of Object.entries(RUNTIME_ENUMS)) {
        const entry = source[key];
        if (entry === undefined)
            continue;
        if (!values.includes(entry)) {
            throw new Error(`tts-ggml: ${where}: ${key} must be one of ${values.join(", ")}`);
        }
        options[key] = entry;
    }
    for (const [key, minimum] of Object.entries(RUNTIME_COUNTS)) {
        const entry = source[key];
        if (entry === undefined)
            continue;
        if (typeof entry !== "number" ||
            !Number.isSafeInteger(entry) ||
            entry < minimum) {
            throw new Error(`tts-ggml: ${where}: ${key} must be an integer of at least ${minimum}`);
        }
        options[key] = entry;
    }
    return options;
}
function conflict(where, left, right) {
    return new Error(`tts-ggml: ${where}: ${left} conflicts with ${right}`);
}
/**
 * `coreml` (true / false / unset) onto `coremlUse` / `coremlGenerate`. An
 * explicit key that contradicts the switch is an error.
 */
function applyCoremlSwitch(options, fields, where) {
    if (fields.coreml === true) {
        if (options.coremlGenerate === "never") {
            throw conflict(where, "coreml: true", "coremlGenerate 'never'");
        }
        if (options.coremlUse === "off") {
            throw conflict(where, "coreml: true", "coremlUse 'off'");
        }
        options.coremlGenerate = "background";
        return;
    }
    if (fields.coreml === false) {
        if (options.coremlUse !== undefined && options.coremlUse !== "off") {
            throw conflict(where, "coreml: false", `coremlUse '${options.coremlUse}'`);
        }
        if (options.coremlGenerate === "background") {
            throw conflict(where, "coreml: false", "coremlGenerate 'background'");
        }
        // Parler's decoder sidecar does not follow coremlUse, so its switches
        // must agree with ggml-only too.
        for (const key of ["coremlStrict", "coremlDecoder"]) {
            if (fields[key] === true)
                throw conflict(where, "coreml: false", `${key}: true`);
        }
        options.coremlUse = "off";
        options.coremlGenerate = "never";
        return;
    }
    // Unset: an explicit coremlGenerate still wins.
    options.coremlGenerate ??= "never";
}
/** Parler's coremlStrict is an alias of coremlUse: 'require'. */
function foldParlerStrict(options, aliases, where) {
    const strict = aliases.coremlStrict;
    if (strict === true) {
        if (options.coremlUse !== undefined && options.coremlUse !== "require") {
            throw conflict(where, "coremlStrict: true", `coremlUse '${options.coremlUse}'`);
        }
        options.coremlUse = "require";
    }
    else if (strict === false) {
        if (options.coremlUse === "require") {
            throw conflict(where, "coremlStrict: false", "coremlUse 'require'");
        }
        // false explicitly permits fallback; `off` (or coreml: false) keeps ggml.
        options.coremlUse ??= "auto";
    }
}
/**
 * Engines that do not run on the shared Core ML runtime: Pocket, MOSS (its
 * codec sidecar follows only its environment variables) and Qwen3-TTS (its
 * own code predictor, `files.qwen3TtsCoreml` and `coremlStrict`).
 */
const ENGINES_WITHOUT_COREML_OPTIONS = [
    engineIds_1.ENGINE_POCKET,
    engineIds_1.ENGINE_MOSS,
    engineIds_1.ENGINE_QWEN3_TTS,
];
/** Whether `engine` takes the `coreml` switch and the shared `coreml*` keys. */
function takesCoremlOptions(engine) {
    return !ENGINES_WITHOUT_COREML_OPTIONS.includes(engine);
}
/**
 * The resolved native Core ML keys for `engine`, or undefined for an engine
 * that takes none (Pocket, MOSS, Qwen3-TTS). Throws on an invalid value, on a
 * combination that contradicts itself, and on any of these keys for an
 * engine that takes none.
 */
function resolveNativeCoreml(engine, source, where) {
    const values = source;
    // A misspelled key is an error on every engine, before any shortcut.
    rejectUnknownCoremlKeys(values, where);
    if (!takesCoremlOptions(engine)) {
        const keys = setKeys(values);
        if (keys.length > 0) {
            const verb = keys.length === 1 ? "is" : "are";
            throw new Error(`tts-ggml: ${where}: ${keys.join(", ")} ${verb} not supported by ` +
                `the ${engine} engine`);
        }
        return undefined;
    }
    if (source.coreml !== undefined && typeof source.coreml !== "boolean") {
        const hint = source.coreml !== null && typeof source.coreml === "object"
            ? "; the advanced options are flat keys (coremlUse, coremlWait, ...)"
            : "";
        throw new Error(`tts-ggml: ${where}: coreml must be a boolean${hint}`);
    }
    if (source.coremlCache !== undefined &&
        (typeof source.coremlCache !== "string" || source.coremlCache.length === 0)) {
        throw new Error(`tts-ggml: ${where}: coremlCache must be a non-empty string`);
    }
    const options = validateRuntimeOptions(values, where);
    applyCoremlSwitch(options, source, where);
    if (engine === engineIds_1.ENGINE_PARLER)
        foldParlerStrict(options, source, where);
    // ggml only: the other keys are validated but not sent. Nothing is written
    // to the cache, and a memory budget would still make an engine run a fit.
    if (source.coreml === false) {
        return { coremlUse: "off", coremlGenerate: "never" };
    }
    if (source.coremlCache !== undefined)
        options.coremlCache = source.coremlCache;
    return options;
}
/** The Core ML options are per instance: set them in the constructor or reload(). */
function assertNoPerCallCoreml(source, where) {
    if (!source)
        return;
    const keys = setKeys(source);
    if (keys.length > 0) {
        throw new Error(`tts-ggml: ${where}: ${keys.join(", ")} must be set in the ` +
            "constructor or reload(), not per call");
    }
}
/** Copies a settings object's Core ML fields, so they live apart from the caller's object. */
function pickCoremlFields(source) {
    const fields = {};
    for (const key of exports.COREML_KEYS)
        fields[key] = source[key];
    return fields;
}
/**
 * Parses the native JSON. An empty object (a build without Core ML) is
 * reported as null, like an engine with no Core ML entry point.
 */
function parseCoremlJson(json) {
    if (json === null)
        return null;
    const value = JSON.parse(json);
    if (value === null || typeof value !== "object")
        return null;
    return Object.keys(value).length === 0 ? null : value;
}
function assertCoremlPrewarmArgs(scope, wait) {
    if (!exports.COREML_PREWARM.includes(scope)) {
        throw new Error(`tts-ggml: coremlPrewarm: scope must be one of ${exports.COREML_PREWARM.join(", ")}`);
    }
    if (typeof wait !== "boolean") {
        throw new Error("tts-ggml: coremlPrewarm: wait must be a boolean");
    }
}
