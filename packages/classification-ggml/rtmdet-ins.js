"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.RtmDetIns = void 0;
const ggml_model_1 = require("./ggml-model");
const MODEL_NAME = "RTMDet-Ins-m";
const COCO_CLASS_COUNT = 80;
function isInstance(value, maskBytes) {
    if (!value || typeof value !== "object")
        return false;
    const instance = value;
    return (typeof instance.classId === "number" && Number.isInteger(instance.classId) &&
        instance.classId >= 0 && instance.classId < COCO_CLASS_COUNT &&
        typeof instance.score === "number" && instance.score >= 0 && instance.score <= 1 &&
        instance.box instanceof Float32Array && instance.box.length === 4 &&
        instance.mask instanceof Uint8Array && instance.mask.length === maskBytes);
}
function extractSegmentation(collected) {
    const outputs = Array.isArray(collected) ? collected : [collected];
    const first = outputs[0];
    const value = Array.isArray(first) ? first[0] : first;
    if (!value || typeof value !== "object")
        return null;
    const result = value;
    if (typeof result.width !== "number" || !Number.isInteger(result.width) || result.width <= 0 ||
        typeof result.height !== "number" || !Number.isInteger(result.height) || result.height <= 0 ||
        !Array.isArray(result.instances))
        return null;
    const maskBytes = Math.ceil(result.width * result.height / 8);
    if (!result.instances.every((instance) => isInstance(instance, maskBytes)))
        return null;
    return { width: result.width, height: result.height, instances: result.instances };
}
/** Instance segmentation from a local FP16 RTMDet-Ins-m GGUF. */
class RtmDetIns extends ggml_model_1.GgmlModel {
    constructor(options) {
        super(MODEL_NAME, "rtmdet-ins", options);
    }
    /** Accepts JPEG, PNG, or packed RGB with `options.rawRgb`. */
    infer(image, options) {
        const input = (0, ggml_model_1.withRawRgb)({ type: "segment", content: image }, options?.rawRgb);
        if (options?.scoreThreshold !== undefined)
            input.scoreThreshold = options.scoreThreshold;
        if (options?.maxInstances !== undefined)
            input.maxInstances = options.maxInstances;
        return this.runJob(input, "Segmentation job", extractSegmentation, `${MODEL_NAME} returned an invalid result`);
    }
}
exports.RtmDetIns = RtmDetIns;
