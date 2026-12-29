"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.nativeFitRequest = nativeFitRequest;
exports.assessFit = assessFit;
const coreml_1 = require("./coreml");
const fabricOptions_1 = require("./fabricOptions");
/**
 * The request the native fitter reads: the `coreml` switch and the `coreml*`
 * keys (plus Parler's `coremlStrict`) resolved into the keys a load passes,
 * the same mapping a load applies.
 */
function nativeFitRequest(request) {
    const native = { ...request };
    // Rejects any Core ML key a caller sends Pocket or MOSS despite the types.
    const coreml = (0, coreml_1.resolveNativeCoreml)(request.engineType, native, 'assessFit');
    if (!(0, coreml_1.takesCoremlOptions)(request.engineType))
        return native;
    for (const key of coreml_1.COREML_KEYS)
        delete native[key];
    if (coreml !== undefined)
        Object.assign(native, coreml);
    return native;
}
/**
 * Projects one voice against the memory free right now, reading GGUF metadata
 * and never weight data. The registry's weightless copy of each file answers
 * the same as the file itself, so this can run before anything is downloaded.
 *
 * The request is a `createInstance` config plus the workload, and the engine's
 * own config builder reads it, so a load that runs and a fit that describes it
 * resolve their settings the same way.
 *
 * `engineType` picks the fitter, the same key a load uses, and is required
 * here: a fit request carries none of the file keys a load is inferred from.
 * A model the engine cannot read, a voice with no fitter, an invalid request,
 * or a host with no native binding rejects. Fits run one at a time within this
 * addon.
 */
async function assessFit(request) {
    (0, fabricOptions_1.validateBackendOption)(request.engineType, request.backend);
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- the native binding loads on first use.
    const binding = require('../binding.js');
    return await binding.assessFit(nativeFitRequest(request));
}
