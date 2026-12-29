"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.buildNativeParams = buildNativeParams;
const engineIds_1 = require("./engineIds");
const audio8_1 = require("./engines/audio8");
const chatterbox_1 = require("./engines/chatterbox");
const cosyvoice_1 = require("./engines/cosyvoice");
const moss_1 = require("./engines/moss");
const mossSoundEffect_1 = require("./engines/mossSoundEffect");
const mossSpeech_1 = require("./engines/mossSpeech");
const parler_1 = require("./engines/parler");
const qwen3tts_1 = require("./engines/qwen3tts");
const supertonic_1 = require("./engines/supertonic");
const coreml_1 = require("./coreml");
const fabricOptions_1 = require("./fabricOptions");
function buildNativeParams(setup) {
    const parameters = buildEngineParams(setup);
    (0, fabricOptions_1.assignFabricOptions)(setup.settings, parameters);
    if (setup.config.backend !== undefined)
        parameters.backend = setup.config.backend;
    const coreml = (0, coreml_1.resolveNativeCoreml)(setup.engineType, setup.settings, "configuration");
    if (coreml)
        Object.assign(parameters, coreml);
    if (setup.engineType === engineIds_1.ENGINE_MOSS && setup.settings.nCtx !== undefined) {
        parameters.nCtx = setup.settings.nCtx;
    }
    if (setup.engineType === engineIds_1.ENGINE_COSYVOICE3 && setup.settings.greedy !== undefined) {
        parameters.greedy = setup.settings.greedy;
    }
    return parameters;
}
function buildEngineParams(setup) {
    if (setup.pocket)
        return { ...setup.pocket.params };
    switch (setup.engineType) {
        case engineIds_1.ENGINE_SUPERTONIC:
            return (0, supertonic_1.buildSupertonicParams)(setup);
        case engineIds_1.ENGINE_COSYVOICE3:
            return (0, cosyvoice_1.buildCosyvoiceParams)(setup);
        case engineIds_1.ENGINE_PARLER:
            return (0, parler_1.buildParlerParams)(setup);
        case engineIds_1.ENGINE_AUDIO8:
            return (0, audio8_1.buildAudio8Params)(setup);
        case engineIds_1.ENGINE_MOSS:
            return (0, moss_1.buildMossParams)(setup);
        case engineIds_1.ENGINE_MOSS_SFX:
            return (0, mossSoundEffect_1.buildMossSoundEffectParams)(setup);
        case engineIds_1.ENGINE_MOSS_SPEECH:
            return (0, mossSpeech_1.buildMossSpeechParams)(setup);
        case engineIds_1.ENGINE_QWEN3_TTS:
            return (0, qwen3tts_1.buildQwen3TtsParams)(setup);
        default:
            return (0, chatterbox_1.buildChatterboxParams)(setup);
    }
}
