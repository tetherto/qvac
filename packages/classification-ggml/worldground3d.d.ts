import { GgmlModel, type GgmlModelOptions, type GgmlRuntimeStats, type RawRgbOptions } from "./ggml-model";
export interface WorldGround3DOptions extends GgmlModelOptions {
    /** The bundle's detector head GGUF. Weights are not bundled. */
    modelPath: string;
    /** The bundle's Qwen3.5 text GGUF. */
    textModelPath: string;
    /** The bundle's vision projector (mmproj) GGUF. */
    mmprojPath: string;
}
/** A visual prompt: a point or a box on the source image. */
export type Ground3DPrompt = {
    type: "point";
    x: number;
    y: number;
} | {
    type: "box";
    left: number;
    top: number;
    right: number;
    bottom: number;
};
/** What to ground: object categories, a referring phrase, or visual prompts. */
export type Ground3DQuery = {
    kind: "category";
    text: string;
} | {
    kind: "referring";
    text: string;
} | {
    kind: "visual";
    /**
     * From 1 to 100 prompts; each yields one detection, in prompt order,
     * except a prompt whose score or 2D box is not finite, which is left out.
     */
    prompts: Ground3DPrompt[];
    /** `norm1000`, 0-1000 across the image (default), or source-image `pixel`s. */
    units?: "norm1000" | "pixel";
};
export interface Ground3DOptions {
    rawRgb?: RawRgbOptions;
    /**
     * Row-major 3x3 pinhole intrinsics of the source image in pixels, without
     * skew. Without them the model predicts the camera.
     */
    intrinsics?: ArrayLike<number>;
    /** Category and referring queries: minimum score in [0, 1]. Defaults to the bundle's 0.35. */
    scoreThreshold?: number;
    /** Category and referring queries: most detections kept, from 1. Defaults to the bundle's 100. */
    topK?: number;
}
export interface Ground3DDetection {
    score: number;
    /** Visual queries only: the prompt this detection answers. */
    promptIndex?: number;
    /** `[x1, y1, x2, y2]` in source-image pixels. */
    box2d: Float64Array;
    /**
     * The 3D box fields are present together, or, for a visual prompt whose
     * box is not finite, all absent. Camera frame: x right, y down, z forward,
     * in metres.
     */
    center?: Float64Array;
    /** Length, width and height along the box's local x, y and z axes. */
    dimensions?: Float64Array;
    /** Row-major rotation from the box's local axes to camera axes. */
    rotation?: Float64Array;
    /** Roll, pitch and yaw in radians, with rotation = Rz(yaw) Ry(pitch) Rx(roll). */
    rpy?: Float64Array;
    /** Eight `[x, y, z]` corners, 24 values. */
    corners?: Float64Array;
}
export interface Ground3DResult {
    width: number;
    height: number;
    /** The row-major intrinsics the boxes were decoded with, in source-image pixels. */
    intrinsics: Float64Array;
    intrinsicsSource: "input" | "predicted";
    /** By descending score, or in prompt order for a visual query. */
    detections: Ground3DDetection[];
}
export interface WorldGround3DRuntimeStats extends GgmlRuntimeStats {
    /** Tokens in the last prompt, image tokens included. */
    prompt_tokens?: number;
    head_weight_bytes?: number;
    /** 1 when the last call reused the previous call's encoded image, else 0. */
    image_reused?: number;
    /** Host memory holding the last encoded image for reuse. */
    kept_image_bytes?: number;
}
/**
 * Open-vocabulary 3D grounding from a local WorldGround3D-2B bundle: the
 * detector head, the Qwen3.5 text model and its vision projector.
 *
 * The last image's encoding is kept (about 80 MB of host memory): another
 * query on the same image, at the same size, skips the vision encoder and
 * the image tokens and gives the same result as encoding it again.
 */
export declare class WorldGround3D extends GgmlModel {
    constructor(options: WorldGround3DOptions);
    getRuntimeStats(): WorldGround3DRuntimeStats;
    /**
     * Stops the running `infer()`, which rejects with `Job cancelled`; calls
     * queued behind it still run, once the cancel has reached the model. A
     * cancel that arrives after the detection head has finished can come too
     * late, and the call then resolves. The text model stops at its next compute
     * step and the vision encoder after its current block. Resolves once the
     * job has stopped; a no-op when nothing is running.
     */
    cancel(): Promise<void>;
    /** Accepts JPEG, PNG, or packed RGB with `options.rawRgb`. */
    infer(image: Uint8Array, query: Ground3DQuery, options?: Ground3DOptions): Promise<Ground3DResult>;
}
