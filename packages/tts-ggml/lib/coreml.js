"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.COREML_KEYS = exports.COREML_COMPUTE_UNITS = exports.COREML_PREWARM = exports.COREML_WAIT = exports.COREML_GENERATE = exports.COREML_USE = void 0;
exports.resolveNativeCoreml = resolveNativeCoreml;
exports.assertNoPerCallCoreml = assertNoPerCallCoreml;
exports.pickCoremlFields = pickCoremlFields;
exports.parseCoremlJson = parseCoremlJson;
exports.assertCoremlPrewarmArgs = assertCoremlPrewarmArgs;
/**
 * Apple Core ML options shared by every engine except Pocket: validation, the
 * mapping of `useCoreML` / `coremlCacheDir` / `coreml` (plus Parler's legacy
 * keys) onto the one `coreml` object the native addon reads, and the status
 * and prewarm payloads.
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
exports.COREML_KEYS = ["useCoreML", "coremlCacheDir", "coreml"];
const RUNTIME_ENUMS = {
    use: exports.COREML_USE,
    generate: exports.COREML_GENERATE,
    wait: exports.COREML_WAIT,
    prewarm: exports.COREML_PREWARM,
    computeUnits: exports.COREML_COMPUTE_UNITS,
};
const RUNTIME_COUNTS = {
    strictWaitMs: 0,
    memoryBudgetBytes: 1,
};
function setKeys(source) {
    return exports.COREML_KEYS.filter((key) => source[key] !== undefined);
}
function validateRuntimeOptions(value, where) {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
        throw new Error(`tts-ggml: ${where}: coreml must be an object`);
    }
    const options = {};
    for (const [key, entry] of Object.entries(value)) {
        if (entry === undefined)
            continue;
        if (key in RUNTIME_ENUMS) {
            if (!RUNTIME_ENUMS[key].includes(entry)) {
                throw new Error(`tts-ggml: ${where}: coreml.${key} must be one of ` +
                    RUNTIME_ENUMS[key].join(", "));
            }
        }
        else if (key in RUNTIME_COUNTS) {
            if (typeof entry !== "number" ||
                !Number.isSafeInteger(entry) ||
                entry < RUNTIME_COUNTS[key]) {
                throw new Error(`tts-ggml: ${where}: coreml.${key} must be an integer of at ` +
                    `least ${RUNTIME_COUNTS[key]}`);
            }
        }
        else {
            const hint = key === "cacheDir" ? "; use coremlCacheDir" : "";
            throw new Error(`tts-ggml: ${where}: coreml.${key} is not an option${hint}`);
        }
        options[key] = entry;
    }
    return options;
}
function conflict(where, left, right) {
    return new Error(`tts-ggml: ${where}: ${left} conflicts with ${right}`);
}
/** Parler's coremlComputeUnits / coremlStrict fill the fields they alias. */
function foldParlerAliases(options, aliases, where) {
    const units = aliases.coremlComputeUnits;
    if (units !== undefined) {
        if (options.computeUnits !== undefined && options.computeUnits !== units) {
            throw conflict(where, "coremlComputeUnits", "coreml.computeUnits");
        }
        options.computeUnits = units;
    }
    if (aliases.coremlStrict !== undefined) {
        const use = aliases.coremlStrict ? "require" : "auto";
        if (options.use !== undefined && options.use !== use) {
            throw conflict(where, "coremlStrict", "coreml.use");
        }
        options.use = use;
    }
}
function applyUseCoreML(options, fields, where) {
    if (fields.useCoreML === true) {
        if (fields.coremlCacheDir === undefined) {
            throw new Error(`tts-ggml: ${where}: useCoreML requires coremlCacheDir`);
        }
        if (options.generate === "never") {
            throw conflict(where, "useCoreML: true", "coreml.generate 'never'");
        }
        if (options.use === "off") {
            throw conflict(where, "useCoreML: true", "coreml.use 'off'");
        }
        options.generate = "background";
        return;
    }
    if (fields.useCoreML === false && options.generate === "background") {
        throw conflict(where, "useCoreML: false", "coreml.generate 'background'");
    }
    // Unset: an explicit coreml.generate still wins.
    options.generate ??= "never";
}
/**
 * The native `coreml` object for `engine`, or undefined for Pocket. Throws
 * on an invalid value, on a combination that contradicts itself, and on any
 * of these keys for Pocket.
 */
function resolveNativeCoreml(engine, source, where) {
    const values = source;
    if (engine === engineIds_1.ENGINE_POCKET) {
        const keys = setKeys(values);
        if (keys.length > 0) {
            throw new Error(`tts-ggml: ${where}: ${keys.join(", ")} are not supported by pocket`);
        }
        return undefined;
    }
    if (source.useCoreML !== undefined && typeof source.useCoreML !== "boolean") {
        throw new Error(`tts-ggml: ${where}: useCoreML must be a boolean`);
    }
    if (source.coremlCacheDir !== undefined &&
        (typeof source.coremlCacheDir !== "string" || source.coremlCacheDir.length === 0)) {
        throw new Error(`tts-ggml: ${where}: coremlCacheDir must be a non-empty string`);
    }
    const options = source.coreml === undefined ? {} : { ...validateRuntimeOptions(source.coreml, where) };
    if (engine === engineIds_1.ENGINE_PARLER)
        foldParlerAliases(options, source, where);
    applyUseCoreML(options, source, where);
    if (source.coremlCacheDir !== undefined)
        options.cacheDir = source.coremlCacheDir;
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
/** Copies a settings object's Core ML fields, so later edits to the caller's object do not leak in. */
function pickCoremlFields(source) {
    return {
        useCoreML: source.useCoreML,
        coremlCacheDir: source.coremlCacheDir,
        // Only a plain object is copied; anything else stays as given, so
        // validation still sees (and rejects) it.
        coreml: source.coreml !== null &&
            typeof source.coreml === "object" &&
            !Array.isArray(source.coreml)
            ? { ...source.coreml }
            : source.coreml,
    };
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
