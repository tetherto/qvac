"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.validateParakeetBackend = validateParakeetBackend;
exports.validateSpeakerAttribution = validateSpeakerAttribution;
exports.validateCoremlPrewarmOptions = validateCoremlPrewarmOptions;
exports.validateCoremlConfig = validateCoremlConfig;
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
const COREML_KEYS = [
    "use",
    "generate",
    "wait",
    "computeUnits",
    "prewarm",
    "strictWaitMs",
    "memoryBudgetBytes",
];
const COREML_ENUMS = {
    use: ["auto", "off", "require"],
    generate: ["never", "background"],
    wait: ["none", "construct", "call"],
    computeUnits: ["all", "cpu_and_ane", "cpu_and_gpu", "cpu_only"],
    prewarm: ["none", "minimal", "predicted", "all"],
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
        (typeof scope !== "string" || !COREML_ENUMS.prewarm.includes(scope))) {
        invalidConfig(`coremlPrewarm scope must be one of ${COREML_ENUMS.prewarm.map((v) => `"${v}"`).join(", ")}`);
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
        invalidConfig(`coreml.${key} must be a non-negative integer`);
    }
}
/**
 * Checks `useCoreML`, `coremlCacheDir` and `coreml`. Generation needs
 * `useCoreML: true`, so `coreml.generate: "background"` without it is
 * rejected rather than silently ignored.
 */
function validateCoremlConfig(useCoreML, coremlCacheDir, coreml) {
    if (useCoreML !== undefined && typeof useCoreML !== "boolean") {
        invalidConfig("useCoreML must be a boolean");
    }
    if (coremlCacheDir !== undefined && typeof coremlCacheDir !== "string") {
        invalidConfig("coremlCacheDir must be a string");
    }
    if (coreml === undefined)
        return;
    if (coreml === null || typeof coreml !== "object" || Array.isArray(coreml)) {
        invalidConfig("coreml must be an options object");
    }
    const options = coreml;
    for (const key of Object.keys(options)) {
        if (!COREML_KEYS.includes(key)) {
            invalidConfig(`${key} is not a valid coreml option`);
        }
    }
    for (const [key, allowed] of Object.entries(COREML_ENUMS)) {
        const value = options[key];
        if (value === undefined)
            continue;
        if (typeof value !== "string" || !allowed.includes(value)) {
            invalidConfig(`coreml.${key} must be one of ${allowed.map((v) => `"${v}"`).join(", ")}`);
        }
    }
    validateCoremlInteger(options.strictWaitMs, "strictWaitMs");
    validateCoremlInteger(options.memoryBudgetBytes, "memoryBudgetBytes");
    if (options.generate === "background" && useCoreML !== true) {
        invalidConfig('coreml.generate "background" requires useCoreML: true');
    }
}
