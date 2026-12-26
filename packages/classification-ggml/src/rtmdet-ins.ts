import type { SegmentationJob } from "./addon";
import { GgmlModel, withRawRgb, type GgmlModelOptions, type RawRgbOptions } from "./ggml-model";

const MODEL_NAME = "RTMDet-Ins-m";
const COCO_CLASS_COUNT = 80;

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

function isInstance(value: unknown, maskBytes: number): value is SegmentedInstance {
  if (!value || typeof value !== "object") return false;
  const instance = value as Partial<SegmentedInstance>;
  return (
    typeof instance.classId === "number" && Number.isInteger(instance.classId) &&
    instance.classId >= 0 && instance.classId < COCO_CLASS_COUNT &&
    typeof instance.score === "number" && instance.score >= 0 && instance.score <= 1 &&
    instance.box instanceof Float32Array && instance.box.length === 4 &&
    instance.mask instanceof Uint8Array && instance.mask.length === maskBytes
  );
}

function extractSegmentation(collected: unknown) {
  const outputs = Array.isArray(collected) ? collected : [collected];
  const first: unknown = outputs[0];
  const value: unknown = Array.isArray(first) ? first[0] : first;
  if (!value || typeof value !== "object") return null;
  const result = value as Partial<SegmentationResult>;
  if (typeof result.width !== "number" || !Number.isInteger(result.width) || result.width <= 0 ||
      typeof result.height !== "number" || !Number.isInteger(result.height) || result.height <= 0 ||
      !Array.isArray(result.instances)) return null;
  const maskBytes = Math.ceil(result.width * result.height / 8);
  if (!result.instances.every((instance) => isInstance(instance, maskBytes))) return null;
  return { width: result.width, height: result.height, instances: result.instances };
}

/** Instance segmentation from a local FP16 RTMDet-Ins-m GGUF. */
export class RtmDetIns extends GgmlModel {
  constructor(options: GgmlModelOptions) {
    super(MODEL_NAME, "rtmdet-ins", options);
  }

  /** Accepts JPEG, PNG, or packed RGB with `options.rawRgb`. */
  infer(image: Uint8Array, options?: SegmentationOptions): Promise<SegmentationResult> {
    const input = withRawRgb<SegmentationJob>({ type: "segment", content: image }, options?.rawRgb);
    if (options?.scoreThreshold !== undefined) input.scoreThreshold = options.scoreThreshold;
    if (options?.maxInstances !== undefined) input.maxInstances = options.maxInstances;
    return this.runJob(input, "Segmentation job", extractSegmentation, `${MODEL_NAME} returned an invalid result`);
  }
}
