"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.transcribeCohere = transcribeCohere;
function validString(value) {
    return typeof value === "string" && !value.includes("\0");
}
async function transcribeCohere(options) {
    if (options === null || typeof options !== "object") {
        throw new TypeError("Cohere options are required");
    }
    for (const field of ["decoder", "encoder", "tokenizer", "audio"]) {
        const value = options[field];
        if (!validString(value) || !value.trim()) {
            throw new TypeError(`${field} must be a non-empty path`);
        }
    }
    const { language = "auto", mode = "verbatim", useGPU = false, referenceText } = options;
    if (!validString(language) || !/^(auto|[a-z]{2})$/.test(language)) {
        throw new TypeError("language must be a two-letter code or auto");
    }
    if (mode !== "verbatim" && mode !== "clean") {
        throw new TypeError("mode must be verbatim or clean");
    }
    if (typeof useGPU !== "boolean") {
        throw new TypeError("useGPU must be a boolean");
    }
    if (referenceText !== undefined && !validString(referenceText)) {
        throw new TypeError("referenceText must be a string without null characters");
    }
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- load the native addon on first use.
    const binding = require("../binding.js");
    if (!binding.transcribeCohere) {
        throw new Error("The loaded Fabric runtime does not support Cohere Transcribe 2.0");
    }
    const result = await binding.transcribeCohere({
        decoder: options.decoder,
        encoder: options.encoder,
        tokenizer: options.tokenizer,
        audio: options.audio,
        language,
        mode,
        useGPU,
        ...(referenceText === undefined ? {} : { referenceText }),
    });
    return JSON.parse(result);
}
