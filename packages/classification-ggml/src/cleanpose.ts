import { GgmlModel, type GgmlModelOptions } from "./ggml-model";

export interface CleanPoseInput {
  /** ImageNet-normalized planar RGB crop, [3, 224, 224]. */
  rgb: Float32Array;
  /** XYZ in camera space in meters, [1024, 3]. */
  points: Float32Array;
  /** Row-major index into the 224x224 crop for every point. */
  pixels: Int32Array;
  /** Zero-based object category in the selected checkpoint. */
  category: number;
  /** Twelve distinct category-local bank rows. Omit for random sampling. */
  bankIndices?: Int32Array;
}

export interface CleanPoseResult {
  /** Row-major [3, 3] object-to-camera rotation. */
  rotation: Float32Array;
  /** Camera-space translation and size in meters. */
  translation: Float32Array;
  size: Float32Array;
  /** Predicted keypoints, [96, 3] in camera space in meters. */
  keypoints: Float32Array;
  /** Corresponding normalized object coordinates, [96, 3]. */
  nocs: Float32Array;
}

function isPose(value: unknown): value is CleanPoseResult {
  if (!value || typeof value !== "object") return false;
  const pose = value as Partial<CleanPoseResult>;
  return (
    pose.rotation instanceof Float32Array && pose.rotation.length === 9 &&
    pose.translation instanceof Float32Array && pose.translation.length === 3 &&
    pose.size instanceof Float32Array && pose.size.length === 3 &&
    pose.keypoints instanceof Float32Array && pose.keypoints.length === 288 &&
    pose.nocs instanceof Float32Array && pose.nocs.length === 288
  );
}

export class CleanPose extends GgmlModel {
  constructor(options: GgmlModelOptions) {
    super("CleanPose", "cleanpose", options);
  }

  infer(input: CleanPoseInput): Promise<CleanPoseResult> {
    return this.runJob(
      { ...input, type: "pose" },
      "CleanPose job",
      (collected) => {
        const outputs = Array.isArray(collected) ? collected : [collected];
        const first: unknown = outputs[0];
        const result: unknown = Array.isArray(first) ? first[0] : first;
        return isPose(result) ? result : null;
      },
      "CleanPose returned an invalid pose",
    );
  }
}
