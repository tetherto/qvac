"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MossTranscribeDriver = exports.ENGINE_MOSS_TRANSCRIBE = void 0;
exports.mossTranscribeBackend = mossTranscribeBackend;
exports.mossTranscribeJobFields = mossTranscribeJobFields;
const error_1 = require("../../lib/error");
const wholeRecordingDriver_1 = require("../wholeRecordingDriver");
exports.ENGINE_MOSS_TRANSCRIBE = "moss-transcribe";
const MOSS_CONFIG_KEYS = [
    "maxThreads",
    "useGPU",
    "backend",
    "backendsDir",
];
const MOSS_RUN_OPTION_KEYS = [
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
function invalidRunOption(adds) {
    return new error_1.QvacErrorAddonASRGgml({
        code: error_1.ERR_CODES_PARAKEET.INVALID_CONFIG,
        adds,
    });
}
/** Preserve native selector names; availability is checked by the engine. */
function mossTranscribeBackend(value) {
    if (value === undefined)
        return "auto";
    if (typeof value !== "string") {
        throw invalidRunOption("backend must be a string");
    }
    return value;
}
function utf8Bytes(codePoint) {
    if (codePoint < ONE_BYTE_LIMIT)
        return 1;
    if (codePoint < TWO_BYTE_LIMIT)
        return 2;
    return codePoint < THREE_BYTE_LIMIT ? 3 : 4;
}
function utf8Length(text) {
    let bytes = 0;
    for (const character of text) {
        bytes += utf8Bytes(character.codePointAt(0) ?? 0);
    }
    return bytes;
}
function isHotword(value) {
    return (typeof value === "string" &&
        value.length > 0 &&
        utf8Length(value) <= MAX_HOTWORD_BYTES);
}
function assertHotwords(hotwords) {
    if (hotwords === undefined)
        return;
    if (!Array.isArray(hotwords) ||
        hotwords.length > MAX_HOTWORDS ||
        !hotwords.every(isHotword)) {
        throw invalidRunOption(`hotwords must be an array of up to ${MAX_HOTWORDS} non-empty strings of at most ` +
            `${MAX_HOTWORD_BYTES} UTF-8 bytes`);
    }
}
function assertPrompt(prompt, hotwords) {
    if (prompt === undefined)
        return;
    if (typeof prompt !== "string" || utf8Length(prompt) > MAX_PROMPT_BYTES) {
        throw invalidRunOption(`prompt must be a string of at most ${MAX_PROMPT_BYTES} UTF-8 bytes`);
    }
    if (hotwords !== undefined) {
        throw invalidRunOption("prompt replaces the default instruction and cannot be combined with hotwords");
    }
}
function assertMaxNewTokens(value) {
    if (value === undefined)
        return;
    if (typeof value !== "number" ||
        !Number.isInteger(value) ||
        value < 0 ||
        value > MAX_NATIVE_INT) {
        throw invalidRunOption(`maxNewTokens must be an integer in [0, ${MAX_NATIVE_INT}]`);
    }
}
function assertKnownRunOptions(options) {
    for (const key of Object.keys(options)) {
        if (!MOSS_RUN_OPTION_KEYS.includes(key)) {
            throw invalidRunOption(`${key} is not a valid moss-transcribe run option`);
        }
    }
}
/** Validates the per-call options and returns the fields the native job reads. */
function mossTranscribeJobFields(options = {}) {
    const fields = (options ?? {});
    assertKnownRunOptions(fields);
    assertHotwords(fields.hotwords);
    assertPrompt(fields.prompt, fields.hotwords);
    assertMaxNewTokens(fields.maxNewTokens);
    if (fields.onProgress !== undefined &&
        typeof fields.onProgress !== "function") {
        throw invalidRunOption("onProgress must be a function");
    }
    const present = MOSS_RUN_OPTION_KEYS.filter((key) => key !== "onProgress" && fields[key] !== undefined);
    const job = Object.fromEntries(present.map((key) => [key, fields[key]]));
    if (fields.onProgress !== undefined)
        job.emitProgress = true;
    return job;
}
/**
 * MOSS-Transcribe-Diarize engine driver: one pass over a whole recording
 * that returns timestamped, speaker-labelled segments. Backed by the
 * speech-cpp parakeet engine's MOSS transcriber through the shared native
 * binding.
 */
class MossTranscribeDriver extends wholeRecordingDriver_1.WholeRecordingDriver {
    engineType = exports.ENGINE_MOSS_TRANSCRIBE;
    params;
    _files;
    constructor(ctx, files, config) {
        super(ctx);
        this._files = { model: files.model };
        this.params = config.mossTranscribeConfig || {};
    }
    validateConfig() {
        mossTranscribeBackend(this.params.backend);
        for (const key of Object.keys(this.params)) {
            if (!MOSS_CONFIG_KEYS.includes(key)) {
                throw new error_1.QvacErrorAddonASRGgml({
                    code: error_1.ERR_CODES_PARAKEET.INVALID_CONFIG,
                    adds: `${key} is not a valid parameter for mossTranscribeConfig`,
                });
            }
        }
    }
    _buildConfigurationParams() {
        return {
            engineType: exports.ENGINE_MOSS_TRANSCRIBE,
            modelPath: this._files.model || "",
            maxThreads: this.params.maxThreads ?? 0,
            useGPU: this.params.useGPU === true,
            backend: mossTranscribeBackend(this.params.backend),
            backendsDir: this.params.backendsDir,
        };
    }
    _jobFields(options) {
        return mossTranscribeJobFields(options);
    }
}
exports.MossTranscribeDriver = MossTranscribeDriver;
