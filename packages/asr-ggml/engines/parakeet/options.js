"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.COREML_CONFIG_KEYS = void 0;
exports.validateParakeetBackend = validateParakeetBackend;
exports.validateSpeakerAttribution = validateSpeakerAttribution;
exports.validateCoremlPrewarmOptions = validateCoremlPrewarmOptions;
exports.validateCoremlConfig = validateCoremlConfig;
exports.pickCoremlConfig = pickCoremlConfig;
const error_1 = require("../../lib/error");
const ATTRIBUTION_KEYS = [
    "modelPath",
    "mergeSameSpeaker",
    "minSegmentMs",
    "padSegmentMs",
];
const NATIVE_INT_MAX = 2147483647;
function invalidConfig(message) {
    throw new error_1.QvacErrorAddonASRGgml({
        code: error_1.ERR_CODES_PARAKEET.INVALID_CONFIG,
        adds: message,
    });
}
function validateParakeetBackend(backend) {
    if (backend !== undefined && typeof backend !== "string") {
        invalidConfig("parakeetConfig.backend must be a string");
    }
}
function validateAttributionKeys(config) {
    for (const key of Object.keys(config)) {
        if (!ATTRIBUTION_KEYS.includes(key)) {
            invalidConfig(`${key} is not a valid speakerAttribution parameter`);
        }
    }
}
function validateNativeInteger(value, key) {
    if (value === undefined)
        return;
    if (typeof value !== "number" ||
        !Number.isInteger(value) ||
        value < 0 ||
        value > NATIVE_INT_MAX) {
        invalidConfig(`speakerAttribution.${key} must be a non-negative native integer`);
    }
}
function validateSpeakerAttribution(config) {
    if (config === undefined)
        return;
    if (config === null || typeof config !== "object" || Array.isArray(config)) {
        invalidConfig("speakerAttribution must be a configuration object");
    }
    const options = config;
    validateAttributionKeys(options);
    if (typeof options.modelPath !== "string" || !options.modelPath.trim()) {
        invalidConfig("speakerAttribution.modelPath must be a non-empty string");
    }
    if (options.mergeSameSpeaker !== undefined &&
        typeof options.mergeSameSpeaker !== "boolean") {
        invalidConfig("speakerAttribution.mergeSameSpeaker must be a boolean");
    }
    validateNativeInteger(options.minSegmentMs, "minSegmentMs");
    validateNativeInteger(options.padSegmentMs, "padSegmentMs");
}
/** The `parakeetConfig` keys of `ParakeetCoremlOptions`. */
exports.COREML_CONFIG_KEYS = [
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
const COREML_ENUMS = {
    coremlUse: ["auto", "off", "require"],
    coremlGenerate: ["never", "background"],
    coremlWait: ["none", "construct", "call"],
    coremlComputeUnits: ["all", "cpu_and_ane", "cpu_and_gpu", "cpu_only"],
    coremlPrewarm: ["none", "minimal", "predicted", "all"],
};
const PREWARM_KEYS = ["scope", "wait"];
/** Checks the `{ scope, wait }` options of `coremlPrewarm()`. */
function validateCoremlPrewarmOptions(options) {
    if (options === null ||
        typeof options !== "object" ||
        Array.isArray(options)) {
        invalidConfig("coremlPrewarm options must be an object");
    }
    const { scope, wait } = options;
    for (const key of Object.keys(options)) {
        if (!PREWARM_KEYS.includes(key)) {
            invalidConfig(`${key} is not a valid coremlPrewarm option`);
        }
    }
    if (scope !== undefined &&
        (typeof scope !== "string" || !COREML_ENUMS.coremlPrewarm.includes(scope))) {
        invalidConfig(`coremlPrewarm scope must be one of ${COREML_ENUMS.coremlPrewarm.map((v) => `"${v}"`).join(", ")}`);
    }
    if (wait !== undefined && typeof wait !== "boolean") {
        invalidConfig("coremlPrewarm wait must be a boolean");
    }
}
function validateCoremlInteger(value, key) {
    if (value === undefined)
        return;
    if (typeof value !== "number" ||
        !Number.isSafeInteger(value) ||
        value < 0) {
        invalidConfig(`${key} must be a non-negative integer`);
    }
}
/**
 * Checks the `coreml` switch, `coremlCache` and the `coreml*` keys.
 * Generation needs `coreml: true`, so `coremlGenerate: "background"` without
 * it is rejected rather than silently ignored, and `coreml: false` (ggml
 * only) rejects a `coremlUse` other than `"off"`.
 */
function validateCoremlConfig(config) {
    const { coreml, coremlCache } = config;
    if (coreml !== undefined && typeof coreml !== "boolean") {
        const hint = coreml !== null && typeof coreml === "object"
            ? "; the advanced options are flat keys (coremlUse, coremlWait, ...)"
            : "";
        invalidConfig(`coreml must be a boolean${hint}`);
    }
    if (coremlCache !== undefined && typeof coremlCache !== "string") {
        invalidConfig("coremlCache must be a string");
    }
    const options = config;
    for (const [key, allowed] of Object.entries(COREML_ENUMS)) {
        const value = options[key];
        if (value === undefined)
            continue;
        if (typeof value !== "string" || !allowed.includes(value)) {
            invalidConfig(`${key} must be one of ${allowed.map((v) => `"${v}"`).join(", ")}`);
        }
    }
    validateCoremlInteger(config.coremlStrictWaitMs, "coremlStrictWaitMs");
    validateCoremlInteger(config.coremlMemoryBudgetBytes, "coremlMemoryBudgetBytes");
    if (config.coremlGenerate === "background" && coreml !== true) {
        invalidConfig('coremlGenerate "background" requires coreml: true');
    }
    if (coreml === false &&
        config.coremlUse !== undefined &&
        config.coremlUse !== "off") {
        invalidConfig(`coreml: false conflicts with coremlUse "${config.coremlUse}"`);
    }
}
/** The Core ML keys of `config` that are set, for the native configuration. */
function pickCoremlConfig(config) {
    const picked = {};
    const values = config;
    for (const key of exports.COREML_CONFIG_KEYS) {
        if (values[key] !== undefined)
            picked[key] = values[key];
    }
    return picked;
}
