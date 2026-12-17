import type { Ground3DJob } from "./addon";
import { GgmlModel, withRawRgb, type GgmlModelOptions, type GgmlRuntimeStats, type RawRgbOptions } from "./ggml-model";

const MODEL_NAME = "WorldGround3D";

export interface WorldGround3DOptions extends GgmlModelOptions {
  /** The bundle's detector head GGUF. Weights are not bundled. */
  modelPath: string;
  /** The bundle's Qwen3.5 text GGUF. */
  textModelPath: string;
  /** The bundle's vision projector (mmproj) GGUF. */
  mmprojPath: string;
}

/** A visual prompt: a point or a box on the source image. */
export type Ground3DPrompt =
  | { type: "point"; x: number; y: number }
  | { type: "box"; left: number; top: number; right: number; bottom: number };

/** What to ground: object categories, a referring phrase, or visual prompts. */
export type Ground3DQuery =
  | { kind: "category"; text: string }
  | { kind: "referring"; text: string }
  | {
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

const BOX3D_FIELDS = [
  ["center", 3],
  ["dimensions", 3],
  ["rotation", 9],
  ["rpy", 3],
  ["corners", 24],
] as const;

function isVector(value: unknown, length: number): value is Float64Array {
  return value instanceof Float64Array && value.length === length && value.every(Number.isFinite);
}

function isDetection(value: unknown, visual: boolean): value is Ground3DDetection {
  if (!value || typeof value !== "object") return false;
  const detection = value as Record<string, unknown>;
  if (typeof detection.score !== "number" || !Number.isFinite(detection.score) ||
      !isVector(detection.box2d, 4)) return false;
  if (visual !== (typeof detection.promptIndex === "number")) return false;
  const present = BOX3D_FIELDS.filter(([field]) => field in detection).length;
  if (present !== 0 && present !== BOX3D_FIELDS.length) return false;
  return BOX3D_FIELDS.every(([field, length]) => !(field in detection) || isVector(detection[field], length));
}

/** Each prompt at most once, in prompt order. */
function hasPromptOrder(detections: Ground3DDetection[], prompts: number): boolean {
  let previous = -1;
  for (const { promptIndex } of detections) {
    if (!Number.isInteger(promptIndex) || promptIndex! <= previous || promptIndex! >= prompts) return false;
    previous = promptIndex!;
  }
  return true;
}

/** `prompts` is the visual query's prompt count, or null for the other kinds. */
function extractResult(collected: unknown, prompts: number | null): Ground3DResult | null {
  const visual = prompts !== null;
  const outputs = Array.isArray(collected) ? collected : [collected];
  const first: unknown = outputs[0];
  const value: unknown = Array.isArray(first) ? first[0] : first;
  if (!value || typeof value !== "object") return null;
  const result = value as Partial<Ground3DResult>;
  if (typeof result.width !== "number" || !Number.isInteger(result.width) || result.width <= 0 ||
      typeof result.height !== "number" || !Number.isInteger(result.height) || result.height <= 0 ||
      !isVector(result.intrinsics, 9) ||
      (result.intrinsicsSource !== "input" && result.intrinsicsSource !== "predicted") ||
      !Array.isArray(result.detections) ||
      !result.detections.every((detection) => isDetection(detection, visual)) ||
      (visual && !hasPromptOrder(result.detections, prompts))) return null;
  return {
    width: result.width,
    height: result.height,
    intrinsics: result.intrinsics,
    intrinsicsSource: result.intrinsicsSource,
    detections: result.detections,
  };
}

function queryJob(image: Uint8Array, query: Ground3DQuery): Ground3DJob {
  if (!query || typeof query !== "object") throw new TypeError(`${MODEL_NAME} query is required`);
  if (query.kind === "category" || query.kind === "referring") {
    if (typeof query.text !== "string") throw new TypeError(`${MODEL_NAME} ${query.kind} query needs text`);
    return { type: "ground3d", content: image, queryKind: query.kind, text: query.text };
  }
  if (query.kind !== "visual") {
    throw new TypeError(`${MODEL_NAME} query kind must be 'category', 'referring' or 'visual'`);
  }
  if (!Array.isArray(query.prompts)) throw new TypeError(`${MODEL_NAME} visual query needs prompts`);
  const types = new Uint8Array(query.prompts.length);
  const coordinates: number[] = [];
  query.prompts.forEach((prompt, index) => {
    if (prompt?.type === "point") {
      coordinates.push(prompt.x, prompt.y);
    } else if (prompt?.type === "box") {
      types[index] = 1;
      coordinates.push(prompt.left, prompt.top, prompt.right, prompt.bottom);
    } else {
      throw new TypeError(`${MODEL_NAME} prompt ${index} must be a point or a box`);
    }
  });
  const job: Ground3DJob = {
    type: "ground3d",
    content: image,
    queryKind: "visual",
    promptTypes: types,
    promptCoordinates: Float64Array.from(coordinates),
  };
  if (query.units !== undefined) job.units = query.units;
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
export class WorldGround3D extends GgmlModel {
  constructor(options: WorldGround3DOptions) {
    for (const key of ["textModelPath", "mmprojPath"] as const) {
      if (!options || typeof options[key] !== "string" || !options[key]) {
        throw new TypeError(`${MODEL_NAME} ${key} is required`);
      }
    }
    super(MODEL_NAME, "worldground3d", options, {
      textModelPath: options.textModelPath,
      mmprojPath: options.mmprojPath,
    });
  }

  override getRuntimeStats(): WorldGround3DRuntimeStats {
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
  cancel(): Promise<void> {
    return this.cancelNative();
  }

  /** Accepts JPEG, PNG, or packed RGB with `options.rawRgb`. */
  async infer(image: Uint8Array, query: Ground3DQuery, options?: Ground3DOptions): Promise<Ground3DResult> {
    const input = withRawRgb(queryJob(image, query), options?.rawRgb);
    if (options?.intrinsics !== undefined) input.intrinsics = Float64Array.from(options.intrinsics);
    if (options?.scoreThreshold !== undefined) input.scoreThreshold = options.scoreThreshold;
    if (options?.topK !== undefined) input.topK = options.topK;
    const prompts = query.kind === "visual" ? query.prompts.length : null;
    return await this.runJob(
      input,
      "Ground3D job",
      (collected) => extractResult(collected, prompts),
      `${MODEL_NAME} returned an invalid result`,
    );
  }
}
