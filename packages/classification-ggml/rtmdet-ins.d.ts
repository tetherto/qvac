import { GgmlModel, type GgmlModelOptions, type RawRgbOptions } from "./ggml-model";
export interface SegmentationOptions {
    rawRgb?: RawRgbOptions;
    /** Confidence threshold in (0, 1). Defaults to 0.05. */
    scoreThreshold?: number;
    /** Maximum retained objects, from 1 to 100. Defaults to 100. */
    maxInstances?: number;
}
export interface SegmentedInstance {
    /** Zero-based index in COCO's 80-category order. */
    classId: number;
    score: number;
    /** `[left, top, right, bottom]` in original image pixels. */
    box: Float32Array;
    /** Row-major mask, packed least-significant bit first at one bit per pixel. */
    mask: Uint8Array;
}
export interface SegmentationResult {
    width: number;
    height: number;
    instances: SegmentedInstance[];
}
/** Instance segmentation from a local FP16 RTMDet-Ins-m GGUF. */
export declare class RtmDetIns extends GgmlModel {
    constructor(options: GgmlModelOptions);
    /** Accepts JPEG, PNG, or packed RGB with `options.rawRgb`. */
    infer(image: Uint8Array, options?: SegmentationOptions): Promise<SegmentationResult>;
}
