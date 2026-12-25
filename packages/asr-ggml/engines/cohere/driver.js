"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CohereTranscribeDriver = exports.COHERE_TRANSCRIBE_LANGUAGES = exports.ENGINE_COHERE_TRANSCRIBE = void 0;
exports.cohereTranscribeJobFields = cohereTranscribeJobFields;
/* eslint-disable @typescript-eslint/no-require-imports -- Bare modules expose CommonJS export shapes. */
const fs = require("bare-fs");
const error_1 = require("../../lib/error");
const wholeRecordingDriver_1 = require("../wholeRecordingDriver");
exports.ENGINE_COHERE_TRANSCRIBE = "cohere-transcribe";
/** The languages Cohere Transcribe 2.0 and 2.0 Nano were trained on. */
exports.COHERE_TRANSCRIBE_LANGUAGES = [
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
];
const CONFIG_KEYS = ["maxThreads", "useGPU", "backend"];
const RUN_OPTION_KEYS = ["language", "clean"];
const LANGUAGES = ["auto", ...exports.COHERE_TRANSCRIBE_LANGUAGES];
function invalid(adds) {
    return new error_1.QvacErrorAddonASRGgml({ code: error_1.ERR_CODES.INVALID_CONFIG, adds });
}
/** Validates the per-call options and returns the fields the native job reads. */
function cohereTranscribeJobFields(options = {}) {
    const fields = Object.entries(options ?? {}).filter(([, value]) => value !== undefined);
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
class CohereTranscribeDriver extends wholeRecordingDriver_1.WholeRecordingDriver {
    engineType = exports.ENGINE_COHERE_TRANSCRIBE;
    params;
    _files;
    constructor(ctx, files, config) {
        super(ctx);
        this._files = files;
        this.params = config.cohereTranscribeConfig || {};
    }
    validateConfig() {
        const { encoder } = this._files;
        if (typeof encoder !== "string" || encoder.length === 0) {
            throw new error_1.QvacErrorAddonASRGgml({
                code: error_1.ERR_CODES.MODEL_REQUIRED,
                adds: "files.encoder is required for the cohere-transcribe engine",
            });
        }
        if (!fs.existsSync(encoder)) {
            throw new error_1.QvacErrorAddonASRGgml({
                code: error_1.ERR_CODES.MODEL_NOT_FOUND,
                adds: encoder,
            });
        }
        for (const key of Object.keys(this.params)) {
            if (!CONFIG_KEYS.includes(key)) {
                throw invalid(`${key} is not a valid parameter for cohereTranscribeConfig`);
            }
        }
        const { backend, maxThreads } = this.params;
        if (backend !== undefined && typeof backend !== "string") {
            throw invalid("backend must be a string");
        }
        if (maxThreads !== undefined &&
            (!Number.isInteger(maxThreads) || maxThreads < 0)) {
            throw invalid("maxThreads must be a non-negative integer");
        }
    }
    _buildConfigurationParams() {
        return {
            engineType: exports.ENGINE_COHERE_TRANSCRIBE,
            modelPath: this._files.model,
            encoderPath: this._files.encoder,
            maxThreads: this.params.maxThreads ?? 0,
            useGPU: this.params.useGPU === true,
            backend: this.params.backend ?? "auto",
        };
    }
    _jobFields(options) {
        return cohereTranscribeJobFields(options);
    }
}
exports.CohereTranscribeDriver = CohereTranscribeDriver;
