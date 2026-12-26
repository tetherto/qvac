"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.WorldGround3D = void 0;
const ggml_model_1 = require("./ggml-model");
const MODEL_NAME = "WorldGround3D";
const BOX3D_FIELDS = [
    ["center", 3],
    ["dimensions", 3],
    ["rotation", 9],
    ["rpy", 3],
    ["corners", 24],
];
function isVector(value, length) {
    return value instanceof Float64Array && value.length === length && value.every(Number.isFinite);
}
function isDetection(value, visual) {
    if (!value || typeof value !== "object")
        return false;
    const detection = value;
    if (typeof detection.score !== "number" || !Number.isFinite(detection.score) ||
        !isVector(detection.box2d, 4))
        return false;
    if (visual !== (typeof detection.promptIndex === "number"))
        return false;
    const present = BOX3D_FIELDS.filter(([field]) => field in detection).length;
    if (present !== 0 && present !== BOX3D_FIELDS.length)
        return false;
    return BOX3D_FIELDS.every(([field, length]) => !(field in detection) || isVector(detection[field], length));
}
/** Each prompt at most once, in prompt order. */
function hasPromptOrder(detections, prompts) {
    let previous = -1;
    for (const { promptIndex } of detections) {
        if (!Number.isInteger(promptIndex) || promptIndex <= previous || promptIndex >= prompts)
            return false;
        previous = promptIndex;
    }
    return true;
}
/** `prompts` is the visual query's prompt count, or null for the other kinds. */
function extractResult(collected, prompts) {
    const visual = prompts !== null;
    const outputs = Array.isArray(collected) ? collected : [collected];
    const first = outputs[0];
    const value = Array.isArray(first) ? first[0] : first;
    if (!value || typeof value !== "object")
        return null;
    const result = value;
    if (typeof result.width !== "number" || !Number.isInteger(result.width) || result.width <= 0 ||
        typeof result.height !== "number" || !Number.isInteger(result.height) || result.height <= 0 ||
        !isVector(result.intrinsics, 9) ||
        (result.intrinsicsSource !== "input" && result.intrinsicsSource !== "predicted") ||
        !Array.isArray(result.detections) ||
        !result.detections.every((detection) => isDetection(detection, visual)) ||
        (visual && !hasPromptOrder(result.detections, prompts)))
        return null;
    return {
        width: result.width,
        height: result.height,
        intrinsics: result.intrinsics,
        intrinsicsSource: result.intrinsicsSource,
        detections: result.detections,
    };
}
function queryJob(image, query) {
    if (!query || typeof query !== "object")
        throw new TypeError(`${MODEL_NAME} query is required`);
    if (query.kind === "category" || query.kind === "referring") {
        if (typeof query.text !== "string")
            throw new TypeError(`${MODEL_NAME} ${query.kind} query needs text`);
        return { type: "ground3d", content: image, queryKind: query.kind, text: query.text };
    }
    if (query.kind !== "visual") {
        throw new TypeError(`${MODEL_NAME} query kind must be 'category', 'referring' or 'visual'`);
    }
    if (!Array.isArray(query.prompts))
        throw new TypeError(`${MODEL_NAME} visual query needs prompts`);
    const types = new Uint8Array(query.prompts.length);
    const coordinates = [];
    query.prompts.forEach((prompt, index) => {
        if (prompt?.type === "point") {
            coordinates.push(prompt.x, prompt.y);
        }
        else if (prompt?.type === "box") {
            types[index] = 1;
            coordinates.push(prompt.left, prompt.top, prompt.right, prompt.bottom);
        }
        else {
            throw new TypeError(`${MODEL_NAME} prompt ${index} must be a point or a box`);
        }
    });
    const job = {
        type: "ground3d",
        content: image,
        queryKind: "visual",
        promptTypes: types,
        promptCoordinates: Float64Array.from(coordinates),
    };
    if (query.units !== undefined)
        job.units = query.units;
    return job;
}
/**
 * Open-vocabulary 3D grounding from a local WorldGround3D-2B bundle: the
 * detector head, the Qwen3.5 text model and its vision projector.
 *
 * The last image's encoding is kept (about 80 MB of host memory): another
 * query on the same image, at the same size, skips the vision encoder and
 * the image tokens and gives the same result as encoding it again.
 */
class WorldGround3D extends ggml_model_1.GgmlModel {
    constructor(options) {
        for (const key of ["textModelPath", "mmprojPath"]) {
            if (!options || typeof options[key] !== "string" || !options[key]) {
                throw new TypeError(`${MODEL_NAME} ${key} is required`);
            }
        }
        super(MODEL_NAME, "worldground3d", options, {
            textModelPath: options.textModelPath,
            mmprojPath: options.mmprojPath,
        });
    }
    getRuntimeStats() {
        return super.getRuntimeStats();
    }
    /**
     * Stops the running `infer()`, which rejects with `Job cancelled`; calls
     * queued behind it still run, once the cancel has reached the model. A
     * cancel that arrives after the detection head has finished can come too
     * late, and the call then resolves. The text model stops at its next compute
     * step and the vision encoder after its current block. Resolves once the
     * job has stopped; a no-op when nothing is running.
     */
    cancel() {
        return this.cancelNative();
    }
    /** Accepts JPEG, PNG, or packed RGB with `options.rawRgb`. */
    async infer(image, query, options) {
        const input = (0, ggml_model_1.withRawRgb)(queryJob(image, query), options?.rawRgb);
        if (options?.intrinsics !== undefined)
            input.intrinsics = Float64Array.from(options.intrinsics);
        if (options?.scoreThreshold !== undefined)
            input.scoreThreshold = options.scoreThreshold;
        if (options?.topK !== undefined)
            input.topK = options.topK;
        const prompts = query.kind === "visual" ? query.prompts.length : null;
        return await this.runJob(input, "Ground3D job", (collected) => extractResult(collected, prompts), `${MODEL_NAME} returned an invalid result`);
    }
}
exports.WorldGround3D = WorldGround3D;
