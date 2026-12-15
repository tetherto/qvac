/* eslint-disable @typescript-eslint/no-require-imports -- Bare modules and @qvac/logging expose CommonJS export shapes. */
import fs = require("bare-fs");
import path = require("bare-path");
import QvacLogger = require("@qvac/logging");
// `./addon` and `./lib/error` are imported as whole-module aliases rather than
// named imports so the `VlaModel` namespace at the bottom of this file can
// re-export their members with `export import`. That is what makes the
// CommonJS "class object with attached properties" export shape part of the
// emitted declarations instead of an untyped `module.exports` cast.
import addonModule = require("./addon");
import errorModule = require("./lib/error");
/* eslint-enable @typescript-eslint/no-require-imports */
import {
  createJobHandler,
  exclusiveRunQueue,
  type JobHandler,
  type QvacResponse as InferQvacResponse,
} from "@qvac/infer-base";

const { DEFAULT_IMAGE_SIZE } = addonModule;
const { QvacErrorAddonVla, ERR_CODES } = errorModule;

interface VlaConfig {
  verbosity?: number;
  /** @deprecated Ignored. Native backend discovery is automatic. */
  backendsDir?: string;
  embodiment?: VlaModel.VlaEmbodimentSelector;
  /**
   * Diffusion Policy only: center-crop every frame to the checkpoint's crop
   * ratio (UMI's 0.95) and resize it back, the deterministic form of the crop
   * UMI's encoder applies; a no-op for a checkpoint without a crop.
   * Defaults to true, so pass full frames. Set false to feed frames that are
   * already cropped. Setting it on any other architecture fails the load with
   * INVALID_CONFIG.
   */
  centerCrop?: boolean;
  [key: string]: unknown;
}

// createInstance's config map is all strings on the native side, so the
// embodiment's numeric id and camera-count override travel as strings too, with
// "" meaning unset. See parseOptionalConfigInt in AddonJs.hpp.
interface VlaInstanceConfig {
  ggufPath: string;
  backend: string;
  backendsDir: string;
  embodiment: string;
  embodimentCatId: string;
  embodimentNumCameras: string;
  // "" = unset (the model default), else "true" or "false".
  centerCrop: string;
}

// Normalized form of an embodiment selection: exactly one of `tag` / `catId`
// identifies the embodiment (catId -1 = unset), `numCameras` 0 = unset.
interface NormalizedEmbodiment {
  tag: string;
  catId: number;
  numCameras: number;
}

type AddonOutputCallback = (
  jsHandle: unknown,
  eventTypeName: unknown,
  outputData: unknown,
  errorData: unknown,
) => void;

interface VlaJob {
  type: "vla";
  input: {
    images: Float32Array[];
    imgWidth: number;
    imgHeight: number;
    state: Float32Array;
    tokens: Int32Array;
    mask: Uint8Array;
    noise?: Float32Array;
    adaptiveDepth?: boolean;
    depthFrame?: VlaModel.VlaRgbImage;
    depthCacheFrame?: VlaModel.VlaRgbImage;
    depthCacheBins?: Int32Array;
  };
}

interface VlaBinding {
  setLogger(callback: (priority: number, message: string) => void): void;
  setVerbosity(verbosity: number): void;
  releaseLogger(): void;
  createInstance(
    owner: VlaModel,
    config: VlaInstanceConfig,
    outputCallback: AddonOutputCallback,
  ): object;
  activate(handle: object): void;
  getVlaHparams(handle: object): VlaModel.VlaHparams;
  setVlaEmbodiment(
    handle: object,
    embodiment: string | number,
    numCameras: number,
  ): VlaModel.VlaHparams;
  getVlaBackendName(handle: object): string;
  getVlaDepthBins(handle: object): Int32Array | null;
  runJob(handle: object, job: VlaJob): boolean;
  cancel(handle: object): Promise<void>;
  destroyInstance(handle: object): void;
}

interface VlaModelState {
  configLoaded: boolean;
  weightsLoaded: boolean;
}

type RunExclusive = <T>(fn: () => Promise<T>) => Promise<T>;

// eslint-disable-next-line @typescript-eslint/no-require-imports -- native binding is resolved lazily from package prebuilds.
const binding = require("./binding") as VlaBinding;

// Maps the C++ Priority enum (0=ERROR, 1=WARNING, 2=INFO, 3=DEBUG) to the
// matching method on the JS QvacLogger instance. Mirrors diffusion-cpp.
const LOG_METHODS = ["error", "warn", "info", "debug"] as const;

// Default verbosity sent to the C++ side when a logger is connected. Matches
// the JS-side QvacLogger default — INFO and above are forwarded, DEBUG drops
// unless explicitly raised.
const DEFAULT_NATIVE_VERBOSITY = 2; // INFO

function pickPrimaryGgufPath(files: string[]): string {
  const FIRST_SHARD_REGEX = /-0*1-of-\d+\.gguf$/;
  return files.find((p) => FIRST_SHARD_REGEX.test(p)) || files[0];
}

// Largest camera count the native resolver accepts (GROOT_MAX_SANE_NUM_CAMERAS)
// — validated here too so a typo is a JS config error instead of a native throw.
const MAX_NUM_CAMERAS = 64;

// Largest embodiment id (GROOT_MAX_EMBODIMENT_CAT_ID). A cat_id indexes GR00T's
// CategorySpecificLinear bank, whose category dim the architecture fixes at 32,
// so 0..31 is the whole id space. Bounded here as well as natively because the
// binding would otherwise have to narrow a JS number to int32, and 2**32 narrows
// to 0 — silently selecting a different embodiment instead of failing.
const MAX_EMBODIMENT_CAT_ID = 31;

// `hparams.architecture` of a Diffusion Policy GGUF, the key the native factory
// dispatches on (model_factory.cpp).
const DIFFUSION_POLICY_ARCH = "diffusion_policy";

// `hparams.architecture` of a MolmoAct2 GGUF, the key the native factory
// dispatches on (model_factory.cpp).
const MOLMOACT2_ARCH = "molmoact2";

// Bytes per pixel of an RGB depthImage.
const RGB_CHANNELS = 3;

// Native error-message prefixes the wrapper classifies on. The C++ throw sites
// carry these verbatim and are marked with a comment naming this contract, so
// rewording one there is a visible break rather than a silent change of a
// public error code.
const NATIVE_ERR_MARKERS = Object.freeze({
  // Embodiment resolution — runs before any weight I/O, so every rejection is
  // about the request, not the file.
  resolve: "grootResolveEmbodiment:",
  // The same for a MolmoAct2 norm tag: a cat_id, an unknown tag, a camera
  // count out of range, or a tag with no stored camera count and no override.
  resolveNormTag: "molmoact2ResolveNormTag:",
  // An embodiment named on an architecture that has none — also a request
  // error, but raised by the factory before any model exists to resolve on.
  // The text predates MolmoAct2 norm tags and is kept verbatim: the factory
  // raises it for every architecture other than GR00T and MolmoAct2.
  archMismatch: "config.embodiment is GR00T-only",
  // config.centerCrop set on an architecture other than Diffusion Policy.
  centerCropArch: "config.centerCrop is Diffusion Policy-only",
  // setEmbodiment refused because an inference job is dispatched but unawaited.
  inFlight: "an inference job is in flight",
  // parseBackendRequest rejected a `backend` family name. Raised by
  // createInstance before any weight I/O, so it is a config error, not a
  // weights failure. QVAC-23763.
  badBackend: "backend: ",
});

// Map a native throw on the load and setEmbodiment paths onto a public error
// code. Only rejections of the request itself are configuration errors; a load
// can also fail because the GGUF moved, a read came up short, or an allocation
// failed, and reporting those as INVALID_CONFIG points the caller at the wrong
// problem and invites an SDK to retry a bad config forever.
function classifyNativeLoadError(err: Error) {
  const message = typeof err.message === "string" ? err.message : "";
  if (message.includes(NATIVE_ERR_MARKERS.inFlight)) {
    return ERR_CODES.JOB_ALREADY_RUNNING;
  }
  if (
    message.includes(NATIVE_ERR_MARKERS.resolve) ||
    message.includes(NATIVE_ERR_MARKERS.resolveNormTag) ||
    message.includes(NATIVE_ERR_MARKERS.archMismatch) ||
    message.includes(NATIVE_ERR_MARKERS.centerCropArch) ||
    message.includes(NATIVE_ERR_MARKERS.badBackend)
  ) {
    return ERR_CODES.INVALID_CONFIG;
  }
  return ERR_CODES.FAILED_TO_LOAD_WEIGHTS;
}

// Normalize the three accepted spellings of an embodiment selection into
// { tag, catId, numCameras }: a tag string, a numeric cat_id, or an object
// carrying either plus an optional camera-count override. `requireSelection`
// is set for setEmbodiment (a switch must name an embodiment) and clear for the
// load path (nothing named = the GGUF's default embodiment).
//
// A tag and a catId are two spellings of one selection, so passing both is an
// error rather than a precedence rule — the native resolver rejects it too.
function normalizeEmbodiment(
  value: VlaModel.VlaEmbodimentSelector | undefined | null,
  requireSelection: boolean,
): NormalizedEmbodiment {
  const bad = (adds: string) =>
    new QvacErrorAddonVla({ code: ERR_CODES.INVALID_CONFIG, adds });
  const out: NormalizedEmbodiment = { tag: "", catId: -1, numCameras: 0 };

  // Unpack the accepted spellings into one { selector, numCameras } shape.
  let selector: string | number | undefined;
  let numCameras: number | undefined;
  if (value === undefined || value === null) {
    if (requireSelection) {
      throw bad(
        "embodiment must be a tag string, a cat_id number, or an object",
      );
    }
    return out;
  } else if (typeof value === "string" || typeof value === "number") {
    selector = value;
  } else if (typeof value === "object") {
    if (value.tag !== undefined && value.catId !== undefined) {
      throw bad("embodiment accepts either tag or catId, not both");
    }
    selector = value.tag !== undefined ? value.tag : value.catId;
    numCameras = value.numCameras;
  } else {
    throw bad("embodiment must be a string, number, or object");
  }

  if (typeof selector === "string") {
    if (selector.length === 0) {
      throw bad("embodiment tag must be a non-empty string");
    }
    out.tag = selector;
  } else if (typeof selector === "number") {
    if (
      !Number.isInteger(selector) ||
      selector < 0 ||
      selector > MAX_EMBODIMENT_CAT_ID
    ) {
      throw bad(
        `embodiment catId must be an integer in 0..${MAX_EMBODIMENT_CAT_ID}`,
      );
    }
    out.catId = selector;
  } else if (requireSelection) {
    throw bad("embodiment must name a tag or a catId");
  }

  if (numCameras !== undefined && numCameras !== null) {
    if (
      !Number.isInteger(numCameras) ||
      numCameras < 1 ||
      numCameras > MAX_NUM_CAMERAS
    ) {
      throw bad(
        `embodiment numCameras must be an integer in 1..${MAX_NUM_CAMERAS}`,
      );
    }
    out.numCameras = numCameras;
  }
  return out;
}

const FLOW_MATCHING_NOISE = "flow matching needs a noise prior at t=1";

// For models whose native infer() starts from the caller's noise: a missing or
// empty buffer is rejected. The length is checked for every model in
// validateRunInput. `why` finishes the message, saying what the model needs
// the noise for.
function requireNoise(
  input: VlaModel.VlaRunInput,
  architecture: string,
  why: string,
): void {
  if (
    !input.noise ||
    !(input.noise instanceof Float32Array) ||
    input.noise.length === 0
  ) {
    throw new QvacErrorAddonVla({
      code: ERR_CODES.INVALID_INPUT,
      adds: `${architecture} requires input.noise (Float32Array), ${why}`,
    });
  }
}

function validateRunInput(
  input: VlaModel.VlaRunInput,
  hparams: VlaModel.VlaHparams | null,
): { imgWidth: number; imgHeight: number } {
  if (!input || typeof input !== "object") {
    throw new QvacErrorAddonVla({
      code: ERR_CODES.INVALID_INPUT,
      adds: "input must be an object",
    });
  }
  if (!Array.isArray(input.images) || input.images.length === 0) {
    throw new QvacErrorAddonVla({
      code: ERR_CODES.INVALID_INPUT,
      adds: "input.images must be a non-empty array of Float32Array",
    });
  }
  const imgWidth = input.imgWidth ?? DEFAULT_IMAGE_SIZE;
  const imgHeight = input.imgHeight ?? DEFAULT_IMAGE_SIZE;
  // The C++ inference path requires img_width == img_height == hparams.visionImageSize
  // (SigLIP's conv2d output is sized from runtime args, but the downstream
  // patch-embedding reshape uses hp.vision_image_size — a mismatch trips
  // GGML_ASSERT in ggml.c, which is a hard abort that kills the worker).
  // Throw a clean QvacError here so the failure surfaces as a rejected
  // run() promise instead of a process crash.
  if (hparams && Number.isInteger(hparams.visionImageSize)) {
    const expected = hparams.visionImageSize;
    if (imgWidth !== expected || imgHeight !== expected) {
      throw new QvacErrorAddonVla({
        code: ERR_CODES.INVALID_INPUT,
        adds: `imgWidth/imgHeight (${imgWidth}x${imgHeight}) must equal hparams.visionImageSize (${expected})`,
      });
    }
  }
  // Pixel-plane models (smolvla, pi05) take `3 · w · h` floats per camera.
  // GR00T takes images already patchified by Gr00tPolicy — a
  // `patches · patch_flat` buffer whose exact length the native side copies
  // blindly (no source-length check before the memcpy), so it MUST be validated
  // here. The length is fixed per model (imgWidth is pinned to visionImageSize),
  // surfaced as `hparams.imagePatchElems`. `imageInputMode` is the
  // distinguishing axis (both groot and smolvla are `continuous` state).
  const imagesArePatches =
    hparams != null && hparams.imageInputMode === "patches";
  const patchElems = imagesArePatches ? (hparams.imagePatchElems ?? 0) : 0;
  const patchElemsKnown = Number.isInteger(patchElems) && patchElems > 0;
  const expectedPerImage = 3 * imgWidth * imgHeight;
  for (let i = 0; i < input.images.length; i++) {
    const img = input.images[i];
    if (!(img instanceof Float32Array)) {
      throw new QvacErrorAddonVla({
        code: ERR_CODES.INVALID_INPUT,
        adds: `input.images[${i}] must be a Float32Array`,
      });
    }
    if (imagesArePatches) {
      // Exact length guards the native memcpy against an OOB read. The native
      // side copies patchElems floats per image blindly (no source-length
      // check), so the expected length MUST be known here; if the addon didn't
      // surface imagePatchElems (version skew), fail closed rather than pass an
      // unvalidated buffer to that memcpy.
      if (!patchElemsKnown) {
        throw new QvacErrorAddonVla({
          code: ERR_CODES.INVALID_INPUT,
          adds: `input.images[${i}] (patches): addon did not surface hparams.imagePatchElems, cannot validate patch buffer length`,
        });
      }
      if (img.length !== patchElems) {
        throw new QvacErrorAddonVla({
          code: ERR_CODES.INVALID_INPUT,
          adds: `input.images[${i}] (patches) length ${img.length} != ${patchElems}`,
        });
      }
    } else if (img.length !== expectedPerImage) {
      throw new QvacErrorAddonVla({
        code: ERR_CODES.INVALID_INPUT,
        adds: `input.images[${i}] length ${img.length} != 3*${imgWidth}*${imgHeight}`,
      });
    }
  }
  if (!(input.state instanceof Float32Array)) {
    throw new QvacErrorAddonVla({
      code: ERR_CODES.INVALID_INPUT,
      adds: "input.state must be a Float32Array",
    });
  }
  if (!(input.tokens instanceof Int32Array)) {
    throw new QvacErrorAddonVla({
      code: ERR_CODES.INVALID_INPUT,
      adds: "input.tokens must be an Int32Array",
    });
  }
  if (!(input.mask instanceof Uint8Array)) {
    throw new QvacErrorAddonVla({
      code: ERR_CODES.INVALID_INPUT,
      adds: "input.mask must be a Uint8Array",
    });
  }
  if (input.mask.length !== input.tokens.length) {
    throw new QvacErrorAddonVla({
      code: ERR_CODES.INVALID_INPUT,
      adds: "input.mask and input.tokens must have the same length",
    });
  }
  if (
    input.noise !== undefined &&
    input.noise !== null &&
    !(input.noise instanceof Float32Array)
  ) {
    throw new QvacErrorAddonVla({
      code: ERR_CODES.INVALID_INPUT,
      adds: "input.noise must be a Float32Array when provided",
    });
  }
  // Mirrors the native exact-length check in VlaModel::runInternal for every
  // model, so a wrong length is INVALID_INPUT instead of INFERENCE_FAILED.
  // Missing or empty noise stays legal here: models that need it reject that
  // in requireNoise below.
  if (
    input.noise instanceof Float32Array &&
    input.noise.length > 0 &&
    hparams &&
    Number.isInteger(hparams.chunkSize) &&
    Number.isInteger(hparams.maxActionDim)
  ) {
    const expectedNoise = hparams.chunkSize * hparams.maxActionDim;
    if (input.noise.length !== expectedNoise) {
      throw new QvacErrorAddonVla({
        code: ERR_CODES.INVALID_INPUT,
        adds: `input.noise length ${input.noise.length} != ${expectedNoise} (chunkSize*maxActionDim)`,
      });
    }
  }

  if (
    hparams &&
    hparams.stateInputMode === "continuous" &&
    Number.isInteger(hparams.maxStateDim)
  ) {
    if (input.state.length === 0 || input.state.length > hparams.maxStateDim) {
      throw new QvacErrorAddonVla({
        code: ERR_CODES.INVALID_INPUT,
        adds: `state.length (${input.state.length}) must be > 0 and <= hparams.maxStateDim (${hparams.maxStateDim})`,
      });
    }
  }

  // Diffusion Policy has a fixed obs layout: every frame of the obs history is
  // one image, and encodeObs rejects any other count or a partial low-dim
  // vector. It takes no language input, so empty tokens/mask are valid. The
  // DDIM loop has no sampler of its own and starts from the caller's noise;
  // natively a missing or short buffer is only an opaque INFERENCE_FAILED and a
  // long one is silently truncated, so require the exact length here.
  if (hparams && hparams.architecture === DIFFUSION_POLICY_ARCH) {
    if (
      Number.isInteger(hparams.numCameras) &&
      input.images.length !== hparams.numCameras
    ) {
      throw new QvacErrorAddonVla({
        code: ERR_CODES.INVALID_INPUT,
        adds: `diffusion_policy requires exactly ${hparams.numCameras} image buffers, one per obs frame (got ${input.images.length})`,
      });
    }
    if (
      Number.isInteger(hparams.maxStateDim) &&
      input.state.length !== hparams.maxStateDim
    ) {
      throw new QvacErrorAddonVla({
        code: ERR_CODES.INVALID_INPUT,
        adds: `diffusion_policy requires state.length === ${hparams.maxStateDim} (got ${input.state.length})`,
      });
    }
    requireNoise(input, DIFFUSION_POLICY_ARCH, "the DDIM loop starts from it");
  }

  // MolmoAct2 reports patches + discrete state, so neither the GR00T nor the
  // pi05 branch below fits it and both step aside. Its prompt already carries
  // the discretised state, so `state` is not read and has no length rule, and
  // the prompt length is free (tokenizerMaxLength is 0).
  const isMolmoAct2 = hparams != null && hparams.architecture === MOLMOACT2_ARCH;
  if (hparams && isMolmoAct2) {
    // numCameras is the norm tag's maximum. The prompt has one image block per
    // camera, and the native prefill rejects a prompt whose block count differs
    // from images.length; the wrapper cannot see that from token ids alone.
    const maxCameras = hparams.numCameras;
    if (
      typeof maxCameras === "number" &&
      Number.isInteger(maxCameras) &&
      input.images.length > maxCameras
    ) {
      throw new QvacErrorAddonVla({
        code: ERR_CODES.INVALID_INPUT,
        adds: `molmoact2 takes 1..${maxCameras} patch image buffers (got ${input.images.length})`,
      });
    }
    if (input.tokens.length === 0) {
      throw new QvacErrorAddonVla({
        code: ERR_CODES.INVALID_INPUT,
        adds: "molmoact2 requires a non-empty tokens array, the prompt carries the image blocks, the task and the state",
      });
    }
    // Exact, not a minimum: the native side reads chunkSize*maxActionDim floats
    // and would silently drop the tail of a longer buffer.
    requireNoise(input, MOLMOACT2_ARCH, "the flow starts from it");
  }

  // GR00T (imageInputMode 'patches') is a continuous-state flow-matching model
  // that does NOT sample noise internally — GrootModel::infer hard-rejects a
  // null noise. The discrete branch below already enforces this for pi05; do the
  // same for the continuous/patches path so a missing prior surfaces as a clean
  // INVALID_INPUT rather than an opaque INFERENCE_FAILED from the worker.
  if (hparams && hparams.imageInputMode === "patches" && !isMolmoAct2) {
    // Fail closed on GR00T's fixed-shape embodiment contract before the noise
    // checks. GrootModel::infer derives the image-placeholder count from
    // nImages and accepts nImages >= 1, so a one-camera input against a
    // two-camera checkpoint would silently produce actions for the wrong camera
    // layout instead of a clean INVALID_INPUT. The shared continuous-state
    // check above allows state.length <= maxStateDim; GR00T needs it exact.
    if (
      Number.isInteger(hparams.numCameras) &&
      input.images.length !== hparams.numCameras
    ) {
      throw new QvacErrorAddonVla({
        code: ERR_CODES.INVALID_INPUT,
        adds: `groot requires exactly ${hparams.numCameras} patch image buffers (got ${input.images.length})`,
      });
    }
    if (
      Number.isInteger(hparams.maxStateDim) &&
      input.state.length !== hparams.maxStateDim
    ) {
      throw new QvacErrorAddonVla({
        code: ERR_CODES.INVALID_INPUT,
        adds: `groot requires state.length === ${hparams.maxStateDim} (got ${input.state.length})`,
      });
    }
    // GrootModel::infer copies chunkSize*maxActionDim floats blindly from this
    // buffer, so a short array would read adjacent heap memory into the prior.
    requireNoise(input, "groot", FLOW_MATCHING_NOISE);
  }

  if (hparams && hparams.stateInputMode === "discrete" && !isMolmoAct2) {
    // pi05 takes 1..numCameras images, positionally the leading cameras. A
    // checkpoint fine-tuned with an empty camera slot (openpi's
    // `empty_camera_0`, masked out of attention at train time) is run by
    // dropping that trailing view; pi05Inference accepts the same range.
    const numCameras = hparams.numCameras;
    if (
      typeof numCameras === "number" &&
      Number.isInteger(numCameras) &&
      input.images.length > numCameras
    ) {
      throw new QvacErrorAddonVla({
        code: ERR_CODES.INVALID_INPUT,
        adds: `pi05 takes 1..${numCameras} camera images (got ${input.images.length})`,
      });
    }
    if (
      Number.isInteger(hparams.tokenizerMaxLength) &&
      input.tokens.length !== hparams.tokenizerMaxLength
    ) {
      throw new QvacErrorAddonVla({
        code: ERR_CODES.INVALID_INPUT,
        adds: `pi05 requires tokens.length === ${hparams.tokenizerMaxLength} (got ${input.tokens.length})`,
      });
    }
    // pi05 xT is action_horizon * action_dim floats, surfaced as chunkSize *
    // maxActionDim (max_action_dim maps to action_dim for pi05), copied blindly.
    requireNoise(input, "pi05", FLOW_MATCHING_NOISE);
  }

  validateDepthInput(input, hparams);

  return { imgWidth, imgHeight };
}

// A Uint8Array copy of an RGB frame; the native binding reads only Uint8Array.
function copyRgbImage(image: VlaModel.VlaRgbImage): VlaModel.VlaRgbImage {
  return {
    pixels: new Uint8Array(image.pixels),
    width: image.width,
    height: image.height,
  };
}

function validateRgbImage(image: unknown, name: string): void {
  const img = image as Partial<VlaModel.VlaRgbImage> | null;
  if (
    img == null ||
    typeof img !== "object" ||
    !(
      img.pixels instanceof Uint8Array || img.pixels instanceof Uint8ClampedArray
    )
  ) {
    throw new QvacErrorAddonVla({
      code: ERR_CODES.INVALID_INPUT,
      adds: `${name} must be { pixels: Uint8Array of RGB bytes, width, height }`,
    });
  }
  const { width, height } = img;
  if (
    typeof width !== "number" ||
    typeof height !== "number" ||
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0
  ) {
    throw new QvacErrorAddonVla({
      code: ERR_CODES.INVALID_INPUT,
      adds: `${name}.width/height must be positive integers`,
    });
  }
  const expected = width * height * RGB_CHANNELS;
  if (img.pixels.length !== expected) {
    throw new QvacErrorAddonVla({
      code: ERR_CODES.INVALID_INPUT,
      adds: `${name}.pixels has ${img.pixels.length} values, expected width * height * 3 = ${expected}`,
    });
  }
}

// Adaptive depth inputs (MolmoAct2-Think). Checked here so a malformed cache
// is an INVALID_INPUT before anything is copied to the worker.
function validateDepthInput(
  input: VlaModel.VlaRunInput,
  hparams: VlaModel.VlaHparams | null,
): void {
  const given = (v: unknown): boolean => v !== undefined && v !== null;
  const { adaptiveDepth, depthImage, depthCache } = input;
  if (!given(adaptiveDepth) && !given(depthImage) && !given(depthCache)) {
    return;
  }
  if (!hparams?.depthReasoning) {
    throw new QvacErrorAddonVla({
      code: ERR_CODES.INVALID_INPUT,
      adds: "adaptiveDepth, depthImage and depthCache need a depth reasoning model (hparams.depthReasoning)",
    });
  }
  if (given(adaptiveDepth) && typeof adaptiveDepth !== "boolean") {
    throw new QvacErrorAddonVla({
      code: ERR_CODES.INVALID_INPUT,
      adds: "input.adaptiveDepth must be a boolean",
    });
  }
  if (given(depthImage)) {
    validateRgbImage(depthImage, "input.depthImage");
  }
  // adaptiveDepth: false decodes the whole map and never reads the cache, so a
  // caller may keep passing its last one.
  if (!given(depthCache) || adaptiveDepth === false) {
    return;
  }
  if (!given(depthImage)) {
    throw new QvacErrorAddonVla({
      code: ERR_CODES.INVALID_INPUT,
      adds: "input.depthCache needs input.depthImage, the frame it is compared with",
    });
  }
  if (typeof depthCache !== "object") {
    throw new QvacErrorAddonVla({
      code: ERR_CODES.INVALID_INPUT,
      adds: "input.depthCache must be the object lastDepthCache() returned",
    });
  }
  const cache = depthCache as Partial<VlaModel.VlaDepthCache>;
  validateRgbImage(cache.image, "input.depthCache.image");
  const codes = hparams.depthCodes;
  if (
    !(cache.depthBins instanceof Int32Array) ||
    (Number.isInteger(codes) && cache.depthBins.length !== codes)
  ) {
    throw new QvacErrorAddonVla({
      code: ERR_CODES.INVALID_INPUT,
      adds: `input.depthCache.depthBins must be an Int32Array of ${codes} depth codes`,
    });
  }
}

class VlaModel {
  readonly logger: QvacLogger;
  opts: { stats?: boolean };
  state: VlaModelState;

  private _files: string[];
  private _config: VlaConfig;
  private _job: JobHandler;
  private _run: RunExclusive;
  private _handle: object | null;
  private _hparams: VlaModel.VlaHparams | null;
  private _backendName: string | null;
  private _hasActiveResponse: boolean;
  // Set until the worker accepts a run(), so a run refused before it reaches
  // native, which clears the depth map at the start of every run, does not
  // report the previous run's map.
  private _lastRunRefused: boolean;
  // A copy of the depthImage of the last run the worker accepted, the frame
  // half of lastDepthCache().
  private _lastDepthImage: VlaModel.VlaRgbImage | null;
  private _nativeLoggerActive: boolean;
  private _packageName: string;
  private _packageVersion: string;
  // Per-run accumulator filled by _onAddonEvent; null between runs.
  private _pending: { actions: Float32Array | null } | null;

  // `options` is REQUIRED in the public signature: the pre-migration
  // hand-written index.d.ts required it, and `new VlaModel()` has always
  // thrown MISSING_REQUIRED_PARAMETER at runtime. The implementation
  // signature still accepts `undefined` so that runtime behaviour is
  // unchanged — a JS caller doing `new VlaModel()` gets the same
  // "files.model (non-empty array of absolute paths)" error as before,
  // while a TS caller is now told about it at compile time.
  constructor(options: VlaModel.VlaModelOptions);
  constructor(options?: VlaModel.VlaModelOptions) {
    const {
      files,
      config = {},
      logger = null,
      opts = {},
    } = options ?? { files: { model: [] } };
    if (!files || !Array.isArray(files.model) || files.model.length === 0) {
      throw new QvacErrorAddonVla({
        code: ERR_CODES.MISSING_REQUIRED_PARAMETER,
        adds: "files.model (non-empty array of absolute paths)",
      });
    }
    for (const [i, entry] of files.model.entries()) {
      if (typeof entry !== "string" || entry.length === 0) {
        throw new QvacErrorAddonVla({
          code: ERR_CODES.INVALID_CONFIG,
          adds: `files.model[${i}] must be an absolute path string`,
        });
      }
      if (!path.isAbsolute(entry)) {
        throw new QvacErrorAddonVla({
          code: ERR_CODES.INVALID_CONFIG,
          adds: `files.model[${i}] must be an absolute path (got: ${entry})`,
        });
      }
    }
    this._files = files.model;
    // `??` needed: the destructuring default only covers `undefined`, not `config: null`.
    this._config = config ?? {};
    this.logger = new QvacLogger(logger as QvacLogger.LoggerInterface);
    this.opts = opts;
    // The cancel hook is wired to the framework's binding.cancel(handle)
    // through the public cancel() method; the createJobHandler tear-down
    // flows through that path.
    this._job = createJobHandler({ cancel: () => this.cancel() });
    this._run = exclusiveRunQueue() as RunExclusive;
    this._handle = null;
    this._hparams = null;
    this._backendName = null;
    this._hasActiveResponse = false;
    this._lastRunRefused = false;
    this._lastDepthImage = null;
    this._nativeLoggerActive = false;
    this._packageName = "@qvac/vla-ggml";
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- package metadata is read from the package root at runtime.
    this._packageVersion = (require("./package.json") as { version: string })
      .version;
    // Per-run accumulator filled by _onAddonEvent; null between runs.
    this._pending = null;
    this.state = { configLoaded: false, weightsLoaded: false };
  }

  private _connectNativeLogger(): void {
    if (this._nativeLoggerActive) return;
    try {
      binding.setLogger((priority: number, message: string) => {
        const method = LOG_METHODS[priority] || "info";
        if (typeof this.logger[method] === "function") {
          this.logger[method](`[C++] ${message}`);
        }
      });
      const verbosity = Number.isInteger(this._config.verbosity)
        ? (this._config.verbosity as number)
        : DEFAULT_NATIVE_VERBOSITY;
      try {
        binding.setVerbosity(verbosity);
      } catch {}
      this._nativeLoggerActive = true;
    } catch (err) {
      this.logger.warn(
        "Failed to connect native logger:",
        err && (err as Error).message,
      );
    }
  }

  // Framework output callback: invoked from the JS event loop after each
  // event the worker thread queues. The shape is:
  //   (jsHandle, eventTypeName, outputData, errorData)
  // For VLA we receive at most three event types per job:
  //   - Output (Float32Array)        — the action chunk.
  //   - JobEnded (RuntimeStats obj)  — finishing event with timing/stats.
  //   - Error (string in errorData)  — eventTypeName contains "Error".
  // The pair is accumulated in `_pending` and surfaced through the active
  // _job response (`_job.output` / `_job.end` / `_job.fail`) so the public
  // `model.run(input)` Promise resolves with `{ actions, stats }` once both
  // halves have arrived — preserving the previous external API even though
  // the underlying dispatch is now asynchronous.
  private _onAddonEvent(
    _jsHandle: unknown,
    eventTypeName: unknown,
    outputData: unknown,
    errorData: unknown,
  ): void {
    // `_hasActiveResponse` is cleared by the response promise's .finally() in
    // _runInternal, NOT here — see the rationale block there. Doing it from
    // this callback would mean the flag stays set forever if the worker
    // aborts before delivering JobEnded/Error.
    if (typeof eventTypeName === "string" && eventTypeName.includes("Error")) {
      const err = new QvacErrorAddonVla({
        code: ERR_CODES.INFERENCE_FAILED,
        adds: typeof errorData === "string" ? errorData : "native error",
      });
      if (this._pending) this._pending.actions = null;
      this._pending = null;
      if (this._job.active) this._job.fail(err);
      return;
    }
    if (outputData instanceof Float32Array) {
      if (this._pending) this._pending.actions = outputData;
      this._job.output(outputData);
      return;
    }
    if (outputData && typeof outputData === "object") {
      const stats = outputData;
      const actions = this._pending ? this._pending.actions : null;
      this._pending = null;
      this._job.end(this.opts.stats ? stats : null, { actions, stats });
    }
  }

  private _releaseNativeLogger(): void {
    if (!this._nativeLoggerActive) return;
    try {
      binding.releaseLogger();
    } catch {}
    this._nativeLoggerActive = false;
  }

  // `backend` is 'auto', 'cpu', or a comma-separated GPU priority list such as
  // 'cuda,vulkan'. Family names are validated natively; this only rejects
  // shapes that never reach the addon.
  async load({
    backend = "auto",
  }: { backend?: VlaModel.VlaBackendSelector } = {}): Promise<void> {
    if (typeof backend !== "string" || backend.trim() === "") {
      throw new QvacErrorAddonVla({
        code: ERR_CODES.INVALID_CONFIG,
        adds: `backend must be 'auto', 'cpu', or a comma-separated GPU backend list such as 'cuda,vulkan' (got: ${String(backend)})`,
      });
    }
    return this._run(async () => {
      if (this.state.configLoaded) return;
      await this._load(backend);
      this.state.configLoaded = true;
      this.state.weightsLoaded = true;
    });
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- kept async to preserve the Promise-returning contract; the load steps are synchronous native binding calls.
  private async _load(backend: string): Promise<void> {
    this.logger.info("Starting model load");
    this._connectNativeLogger();
    const ggufPath = pickPrimaryGgufPath(this._files);
    if (!fs.existsSync(ggufPath)) {
      // _connectNativeLogger has already registered a JS callback with
      // the native side; without unregistering, that callback pins the
      // Bare event loop and prevents the process from exiting. Release
      // before throwing so a `new VlaModel(...).load()` against a
      // non-existent file leaves no event-loop references behind.
      this._releaseNativeLogger();
      throw new QvacErrorAddonVla({
        code: ERR_CODES.MODEL_NOT_FOUND,
        adds: ggufPath,
      });
    }
    // Validated before createInstance so a malformed selector is a JS config
    // error rather than a native throw. Nothing named = the GGUF's own default
    // embodiment, which is also a no-op on single-embodiment / non-GR00T GGUFs.
    const embodimentSel = normalizeEmbodiment(this._config.embodiment, false);
    const centerCrop = this._config.centerCrop;
    if (centerCrop !== undefined && typeof centerCrop !== "boolean") {
      this._releaseNativeLogger();
      throw new QvacErrorAddonVla({
        code: ERR_CODES.INVALID_CONFIG,
        adds: `centerCrop must be a boolean (got: ${String(centerCrop)})`,
      });
    }
    try {
      // Canonical instance lifecycle (mirrors LLM/embed/NMT):
      // createInstance(jsHandle, params, outputCb) — the framework's
      // JobRunner thread consumes runJob() and feeds the outputCb.
      const backendsDir = this._config.backendsDir ?? "";
      this._handle = binding.createInstance(
        this,
        {
          ggufPath,
          backend,
          backendsDir,
          embodiment: embodimentSel.tag,
          embodimentCatId:
            embodimentSel.catId >= 0 ? String(embodimentSel.catId) : "",
          embodimentNumCameras:
            embodimentSel.numCameras > 0
              ? String(embodimentSel.numCameras)
              : "",
          centerCrop: centerCrop === undefined ? "" : String(centerCrop),
        },
        (jsHandle, eventTypeName, outputData, errorData) => {
          this._onAddonEvent(jsHandle, eventTypeName, outputData, errorData);
        },
      );
      // No-op for VLA (no IModelAsyncLoad weights stream) but kept for
      // symmetry with sibling addons.
      binding.activate(this._handle);
      this._hparams = binding.getVlaHparams(this._handle);
      this._backendName = binding.getVlaBackendName(this._handle);
    } catch (loadError) {
      this.logger.error("Error during model load:", loadError);
      if (this._handle) {
        try {
          binding.destroyInstance(this._handle);
        } catch {}
        this._handle = null;
      }
      // Same logger-leak guard as the missing-file path above.
      this._releaseNativeLogger();
      // An unresolvable embodiment or a bad `backend` family is a config
      // error, not a bad weights file: both are rejected before any weight I/O.
      // Everything else here is FAILED_TO_LOAD_WEIGHTS, the classifier's
      // fallback.
      throw new QvacErrorAddonVla({
        code: classifyNativeLoadError(loadError as Error),
        adds: (loadError as Error).message,
        cause: loadError as Error,
      });
    }
    this.logger.info("Model load completed successfully");
  }

  get hparams(): VlaModel.VlaHparams | null {
    return this._hparams;
  }

  get backendName(): string | null {
    return this._backendName;
  }

  // The depth map the last run() decoded on a MolmoAct2-Think model
  // (`hparams.depthReasoning`): one depth code per cell, row-major over the
  // grid. Empty before the first run and after a run that failed, null for a
  // model without depth reasoning or before load. Read it after awaiting
  // run(); a later run() replaces it.
  lastDepthBins(): Int32Array | null {
    if (!this._handle) {
      return null;
    }
    const bins = binding.getVlaDepthBins(this._handle);
    return bins && this._lastRunRefused ? new Int32Array(0) : bins;
  }

  // The adaptive depth cache of the last run() (MolmoAct2-Think): its
  // depthImage and the depth map it decoded. Pass it as `depthCache` to the
  // next run() of the same camera stream; the caller owns it, so keep one per
  // stream. null when the last run had no depthImage, failed or was refused,
  // while a run is still in flight (its frame is set but native still holds
  // the previous map), when the map is not a full depthCodes grid (an
  // adaptiveDepth: false run can stop early), and for a model without depth
  // reasoning. Read it after awaiting run(). The frame is a copy, so the
  // caller can change it without touching the next cache.
  lastDepthCache(): VlaModel.VlaDepthCache | null {
    if (this._hasActiveResponse || !this._lastDepthImage) {
      return null;
    }
    const bins = this.lastDepthBins();
    if (!bins || bins.length !== this._hparams?.depthCodes) {
      return null;
    }
    return { image: copyRgbImage(this._lastDepthImage), depthBins: bins };
  }

  // Switch a loaded multi-embodiment GR00T model to another embodiment shipped
  // in the same GGUF — no reload, only that embodiment's weight rows are re-read
  // (~20MB vs a multi-GB model load). On MolmoAct2 it selects another norm tag
  // stored in the GGUF, by tag only (a cat_id is rejected). Refreshes the cached
  // hparams: `numCameras` follows the new embodiment, so subsequent GR00T run()
  // calls must pass that many images, and MolmoAct2 runs 1..numCameras.
  //
  // Takes a tag string, a numeric cat_id, or `{ tag | catId, numCameras }` —
  // `numCameras` overrides the GGUF's camera count for that embodiment, which is
  // how a row whose count was unknown at conversion time is run.
  //
  // Rejects (leaving the current embodiment active) for an unknown tag or
  // cat_id, one not stored in this GGUF, an embodiment with no known camera
  // count and no override, a single-embodiment model (including selecting the one
  // row a v1 GGUF bakes in), or an inference that has been dispatched and not
  // yet awaited.
  //
  // Unlike run(), this does NOT hand off to the worker thread: the row re-read
  // (~20MB) and the pre-transpose rebuild run synchronously, so on Bare's single
  // JS thread the call blocks other JS work for tens of ms — longer on mobile
  // flash under load. Accepted trade-off: switching is a control-plane operation
  // that must be ordered against in-flight inference anyway (hence the rejection
  // above), and routing it through the job queue would buy concurrency the
  // embodiment mutex would immediately serialize again. Switch between
  // inferences, not underneath one.
  async setEmbodiment(
    embodiment: VlaModel.VlaEmbodimentSelector,
  ): Promise<VlaModel.VlaHparams> {
    const sel = normalizeEmbodiment(embodiment, true);
    return this._run(() => this._setEmbodimentInternal(sel));
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- kept async so setEmbodiment can serialize it through the exclusive run queue; the switch itself is a synchronous native call.
  private async _setEmbodimentInternal(
    sel: NormalizedEmbodiment,
  ): Promise<VlaModel.VlaHparams> {
    if (!this._handle) {
      throw new QvacErrorAddonVla({
        code: ERR_CODES.INSTANCE_NOT_INITIALIZED,
      });
    }
    // The _run queue is NOT sufficient on its own: run() releases it as soon as
    // it has dispatched the job and returned the QvacResponse, while the worker
    // thread reaches infer() later. Switching in that window would run inference
    // on the NEW weights against input already validated against the OLD
    // hparams — the native mutex serializes the two but cannot restore the
    // caller's intended order, so the result would be silently wrong for an
    // embodiment the caller never selected. Refuse until the response settles.
    if (this._hasActiveResponse) {
      throw new QvacErrorAddonVla({
        code: ERR_CODES.JOB_ALREADY_RUNNING,
        adds: "await the in-flight run() response before switching embodiment",
      });
    }
    try {
      this._hparams = binding.setVlaEmbodiment(
        this._handle,
        sel.catId >= 0 ? sel.catId : sel.tag,
        sel.numCameras,
      );
    } catch (err) {
      // The binding enforces the same in-flight refusal natively. Pure wrapper
      // use cannot reach it — _hasActiveResponse is set synchronously after a
      // job is accepted and cleared only once the response settles, which is
      // strictly later than the native count clears in process(). It IS
      // reachable when a caller mixes the wrapper with binding.runJob directly,
      // which bumps the native count and no JS flag. Same cause as the check
      // above, so report the same code rather than blaming the config.
      throw new QvacErrorAddonVla({
        code: classifyNativeLoadError(err as Error),
        adds: (err as Error).message,
        cause: err as Error,
      });
    }
    return this._hparams;
  }

  async run(input: VlaModel.VlaRunInput): Promise<VlaModel.QvacResponse> {
    return this._run(() => this._runInternal(input));
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- kept async so run() can serialize it through the exclusive run queue; dispatch is fire-and-forget.
  private async _runInternal(
    input: VlaModel.VlaRunInput,
  ): Promise<VlaModel.QvacResponse> {
    if (!this._handle) {
      throw new QvacErrorAddonVla({
        code: ERR_CODES.INSTANCE_NOT_INITIALIZED,
      });
    }
    if (this._hasActiveResponse) {
      throw new QvacErrorAddonVla({ code: ERR_CODES.JOB_ALREADY_RUNNING });
    }

    this._lastRunRefused = true;
    this._lastDepthImage = null;
    const { imgWidth, imgHeight } = validateRunInput(input, this._hparams);
    // Copied so a caller reusing its frame buffer cannot change the cache.
    const depthImage = input.depthImage ? copyRgbImage(input.depthImage) : null;
    // Copied as well because native reads a plain Uint8Array and rejects a
    // Uint8ClampedArray, which the public type allows.
    // Not sent at all when adaptiveDepth is false, where native ignores it.
    const depthCache = input.adaptiveDepth === false ? null : input.depthCache;
    const depthCacheFrame = depthCache ? copyRgbImage(depthCache.image) : null;

    this.logger.info("Starting inference");

    const response: InferQvacResponse = this._job.start();
    // Per-job accumulator. Two events flow through _onAddonEvent: the
    // Float32Array action chunk lands first, then the RuntimeStats object —
    // we resolve the response only when both have arrived.
    this._pending = { actions: null };

    let accepted = false;
    try {
      accepted = binding.runJob(this._handle, {
        type: "vla",
        input: {
          images: input.images,
          imgWidth,
          imgHeight,
          state: input.state,
          tokens: input.tokens,
          mask: input.mask,
          noise: input.noise ?? undefined,
          adaptiveDepth: input.adaptiveDepth ?? undefined,
          depthFrame: depthImage ?? undefined,
          depthCacheFrame: depthCacheFrame ?? undefined,
          depthCacheBins: depthCache?.depthBins ?? undefined,
        },
      });
    } catch (err) {
      this._pending = null;
      this._job.fail(err as Error);
      throw err;
    }

    if (!accepted) {
      this._pending = null;
      const err = new QvacErrorAddonVla({
        code: ERR_CODES.JOB_ALREADY_RUNNING,
      });
      this._job.fail(err);
      throw err;
    }

    this._lastRunRefused = false;
    this._lastDepthImage = depthImage;
    // Only mark the model busy once the worker has actually accepted the job.
    // Clear via `.finally()` on the response promise, not from inside the
    // native event callback — if the worker thread aborts mid-inference
    // (e.g. an unrecoverable GGML_ASSERT in smolvla.cpp) no JobEnded/Error
    // event is delivered and the previous "clear from _onAddonEvent" pattern
    // would leave the flag set forever, wedging every subsequent run() with
    // JOB_ALREADY_RUNNING. Mirrors qvac-lib-infer-llamacpp-llm/index.js.
    this._hasActiveResponse = true;
    const finalized = response.await().finally(() => {
      this._hasActiveResponse = false;
    });
    // Swallow rejections at the unobserved-promise level so an awaiter who
    // catches still sees the rejection through their own await; without
    // this the runtime logs an "unhandled promise rejection" warning.
    finalized.catch((err: unknown) => {
      this.logger?.warn?.(
        "Inference response rejected:",
        (err as { message?: string } | undefined)?.message || err,
      );
    });
    // Make response.await() idempotent: subsequent calls return the same
    // chained promise so .finally() fires exactly once.
    response.await = () => finalized;

    this.logger.info("Inference job dispatched");
    return response;
  }

  async pause(): Promise<void> {
    /* no-op: SmolVLA inference has no per-step cancel point */
  }

  async cancel(): Promise<void> {
    if (this._handle) {
      try {
        await binding.cancel(this._handle);
      } catch {}
    }
  }

  async unload(): Promise<void> {
    return this._run(async () => {
      await this.cancel();
      if (this._job.active) {
        this._job.fail(
          new QvacErrorAddonVla({ code: ERR_CODES.MODEL_UNLOADED }),
        );
      }
      this._pending = null;
      this._hasActiveResponse = false;
      if (this._handle) {
        try {
          binding.destroyInstance(this._handle);
        } catch (destroyError) {
          this._handle = null;
          this._releaseNativeLogger();
          throw new QvacErrorAddonVla({
            code: ERR_CODES.FAILED_TO_DESTROY,
            adds: (destroyError as Error).message,
            cause: destroyError as Error,
          });
        }
        this._handle = null;
      }
      this._releaseNativeLogger();
      this._hparams = null;
      this._backendName = null;
      this.state.configLoaded = false;
      this.state.weightsLoaded = false;
    });
  }

  getState(): VlaModelState {
    return this.state;
  }
}

// Alias used by the namespace below to re-export the class as a property of
// itself (`VlaModel.VlaModel`). `export import VlaModel = VlaModel` inside the
// namespace would resolve to the alias being declared, so the indirection is
// required.
import VlaModelClass = VlaModel;

/**
 * Declaration merging with the class above models this package's CommonJS
 * export shape — `module.exports` IS the `VlaModel` constructor, carrying the
 * named exports as own properties — directly in the type system. TypeScript
 * emits the property attachments natively, so the generated `index.js` and
 * `index.d.ts` can no longer drift from each other, and a CommonJS consumer
 * (`import VlaModel = require('@qvac/vla-ggml')`) gets a real construct
 * signature instead of TS2351.
 */
// eslint-disable-next-line @typescript-eslint/no-namespace -- class/namespace merging is the only way to type a constructor-first CommonJS export (`module.exports = VlaModel` plus attached members).
namespace VlaModel {
  export import VlaModel = VlaModelClass;
  export import preprocessImage = addonModule.preprocessImage;
  export import padState = addonModule.padState;
  export import DEFAULT_IMAGE_SIZE = addonModule.DEFAULT_IMAGE_SIZE;
  export import preprocessMolmoAct2Image = addonModule.preprocessMolmoAct2Image;
  export import MOLMOACT2_IMAGE_SIZE = addonModule.MOLMOACT2_IMAGE_SIZE;
  export import MOLMOACT2_PATCH_SIZE = addonModule.MOLMOACT2_PATCH_SIZE;
  export import QvacErrorAddonVla = errorModule.QvacErrorAddonVla;
  export import ERR_CODES = errorModule.ERR_CODES;

  export interface VlaHparams {
    /**
     * The architecture the model factory dispatched on (`'smolvla'`, `'pi05'`,
     * `'groot'`, `'diffusion_policy'`, `'molmoact2'`). Each loader sets this
     * name itself, so it is not the raw GGUF `general.architecture` value: an
     * older SmolVLA GGUF that falls back to `model_type`, or has no
     * architecture key, still reports `'smolvla'`. Use it to tell models
     * apart where the input-mode fields are not enough.
     * Optional for back-compat, older addon builds omit it.
     */
    architecture?: string;
    chunkSize: number;
    actionDim: number;
    maxActionDim: number;
    /**
     * Longest `state` the model takes. For Diffusion Policy it is the exact
     * packed low-dim obs length, and `state` must have that length.
     */
    maxStateDim: number;
    tokenizerMaxLength: number;
    visionImageSize: number;
    /**
     * Number of camera views the model accepts. 2 for SmolVLA, up to 3 for
     * π₀.₅. For Diffusion Policy it is the number of image buffers, one per
     * obs frame of every camera. Optional for back-compat, older addon builds
     * may omit it.
     */
    numCameras?: number;
    /**
     * How the consumer passes the robot state. `'continuous'` (SmolVLA) means
     * the `state` Float32Array is projected by an in-model linear layer;
     * `'discrete'` (π₀.₅) means the state is already tokenized into the
     * language prompt and the `state` buffer is ignored. Optional for
     * back-compat.
     */
    stateInputMode?: "continuous" | "discrete";
    /**
     * How the consumer passes camera images. `'pixels'` (SmolVLA, π₀.₅) means
     * each image is a `3 · w · h` float pixel plane; `'patches'` (GR00T) means
     * each image is already patchified by Gr00tPolicy into a
     * `patches · patch_flat` buffer. Optional for back-compat.
     */
    imageInputMode?: "pixels" | "patches";
    /**
     * Exact per-image buffer length (in floats) required when
     * `imageInputMode === 'patches'`. Optional for back-compat.
     */
    imagePatchElems?: number;
    /**
     * GR00T and MolmoAct2: the embodiment tag (for MolmoAct2 the norm tag)
     * resolved at load, so a caller can confirm which one a default selection
     * picked. Absent for SmolVLA / π₀.₅, and for a GR00T GGUF that names no
     * embodiment.
     *
     * Present is not the same as switchable: a single-embodiment GR00T GGUF
     * reports its baked tag here and still rejects every {@link
     * VlaModel.setEmbodiment} call, so do not use this field as a capability
     * check.
     */
    selectedEmbodimentTag?: string;
    /**
     * The resolved embodiment's numeric id (the checkpoint's `cat_id`) — the
     * value to pass back to select the same embodiment by id. Absent when no
     * embodiment was resolved (SmolVLA / π₀.₅).
     *
     * Many tags map to one `cat_id`, so selecting by id reports that id's
     * canonical tag (the first in the GGUF's tag map), which may differ from the
     * alias a tag-based selection was made with. The id is the stable identity.
     */
    selectedEmbodimentCatId?: number;
    /**
     * MolmoAct2-Think: run() decodes a depth map before the actions, read back
     * with {@link VlaModel.lastDepthBins}. Present (and `true`) only for a
     * Think GGUF; omitted for every other model. See
     * {@link VlaRunInput.adaptiveDepth} for how the map is decoded.
     */
    depthReasoning?: boolean;
    /**
     * MolmoAct2-Think: cells of the depth grid, one depth code each (100 for
     * MolmoAct2-Think-LIBERO). Present only with `depthReasoning`.
     */
    depthCodes?: number;
  }

  /**
   * How an embodiment is named when selecting one: a tag string, its numeric
   * `cat_id` in `0..31`, or an object carrying either plus a camera-count
   * override. `cat_id` indexes GR00T's CategorySpecificLinear bank, whose
   * category dim the architecture fixes at 32, so ids outside that range are
   * rejected rather than resolved.
   *
   * `numCameras` overrides the count stored in the GGUF for that embodiment. It
   * is required to select a row whose count was unknown at conversion time
   * (`num_cameras` is a data-config property, not a checkpoint tensor), and it
   * also covers a rig whose view count differs from the stored one. Passing both
   * `tag` and `catId` is an error.
   *
   * MolmoAct2 selects a norm tag the same way, by tag only: a `catId` is
   * rejected with `INVALID_CONFIG`. Its `numCameras` is a maximum, and a run
   * takes `1..numCameras` images.
   */
  export type VlaEmbodimentSelector =
    | string
    | number
    | { tag?: string; catId?: number; numCameras?: number };

  /**
   * Which backend `load()` should use. QVAC-23763.
   *
   * - `"auto"` (default): pick the best available device, preferring CUDA, then
   *   HIP/ROCm, then the first other accepted GPU, then CPU.
   * - `"cpu"`: skip GPU selection entirely.
   * - a comma-separated GPU family list, e.g. `"cuda"` or `"cuda,vulkan"`:
   *   try those families in order, then fall back to the normal order if none
   *   of them has a device on this machine. Accepted family names are cuda,
   *   vulkan, metal, opencl, hip, rocm and sycl; an unrecognised name is an
   *   error. A family whose device the Adreno gate rejected stays rejected.
   *   Unlike `"auto"`, a list never ends on CPU unless it also names
   *   `auto`, as in `"cuda,auto"`. A host with no usable GPU at all, a
   *   backend that fails to init, or weights that fail to load on the
   *   device reject `load()` with `FAILED_TO_LOAD_WEIGHTS`. An absent family
   *   still falls through to another GPU, so check `backendName` after
   *   `load()` for the device that was picked.
   */
  export type VlaBackendSelector = "auto" | "cpu" | (string & {});

  export interface VlaRunInput {
    images: Float32Array[];
    imgWidth?: number;
    imgHeight?: number;
    state: Float32Array;
    tokens: Int32Array;
    mask: Uint8Array;
    noise?: Float32Array | null;
    /**
     * MolmoAct2-Think only. Adaptive depth, the reference `predict_action`'s
     * `enable_adaptive_depth`, on by default as the checkpoint recommends.
     * With a `depthCache` from an earlier run of the same camera stream, only
     * the depth cells whose part of the first camera changed are decoded and
     * the others are reused from the cache. `false` decodes the whole depth
     * map greedily every run (the reference's depth mode 1).
     */
    adaptiveDepth?: boolean;
    /**
     * MolmoAct2-Think only: the first camera of this run as RGB bytes, the
     * frame `images[0]` was preprocessed from. Needed to use a `depthCache`
     * and to get one back from {@link VlaModel.lastDepthCache}.
     */
    depthImage?: VlaRgbImage | null;
    /**
     * MolmoAct2-Think only: {@link VlaModel.lastDepthCache} of the previous
     * run of the same camera stream. Needs `depthImage`. Ignored when
     * `adaptiveDepth` is `false`.
     */
    depthCache?: VlaDepthCache | null;
  }

  /** An RGB frame, row-major `height x width x 3` bytes. */
  export interface VlaRgbImage {
    pixels: Uint8Array | Uint8ClampedArray;
    width: number;
    height: number;
  }

  /**
   * The adaptive depth cache of one camera stream: a run's first camera and
   * the depth codes it decoded, row-major over the depth grid. Owned by the
   * caller, returned by {@link VlaModel.lastDepthCache}.
   */
  export interface VlaDepthCache {
    image: VlaRgbImage;
    depthBins: Int32Array;
  }

  export interface VlaRunStats {
    vision_ms: number;
    /**
     * SmolVLA-specific legacy alias for `prefill_compute_ms`. Kept for
     * back-compat with consumers written against v0.1.x; will be removed once
     * π₀.₅ ships and consumers migrate to the architecture-neutral names.
     */
    smollm2_compute_ms: number;
    /** Legacy alias for `prefill_total_ms`; see `smollm2_compute_ms`. */
    smollm2_total_ms: number;
    /** Architecture-neutral prefill compute time (ms). */
    prefill_compute_ms: number;
    /** Architecture-neutral prefill total time (ms). */
    prefill_total_ms: number;
    ode_ms: number;
    /**
     * MolmoAct2-Think depth-token decode (ms), shorter when adaptive depth
     * reuses cached cells; 0 for other models.
     */
    depth_ms: number;
    total_ms: number;
    /** 0 = CPU backend, 1 = GPU backend (Vulkan / Metal / OpenCL). */
    backendDevice: number;
  }

  export interface VlaRunResult {
    actions: Float32Array;
    stats: VlaRunStats;
  }

  export interface VlaModelOptions {
    files: { model: string[] };
    config?: VlaConfig;
    logger?: QvacLogger.LoggerInterface | null;
    opts?: { stats?: boolean };
  }

  export interface QvacResponse {
    await(): Promise<VlaRunResult>;
    cancel(): Promise<void>;
    on(event: string, listener: (...args: unknown[]) => void): this;
  }
}

export = VlaModel;

// Runtime-redundant, but required: cjs-module-lexer only detects top-level
// `module.exports.X =` assignments, so ESM named imports break without these.
/* eslint-disable @typescript-eslint/no-unsafe-member-access -- `module.exports` is untyped CommonJS surface; these mirror the typed namespace members above. */
module.exports.VlaModel = VlaModel;
module.exports.preprocessImage = addonModule.preprocessImage;
module.exports.padState = addonModule.padState;
module.exports.DEFAULT_IMAGE_SIZE = addonModule.DEFAULT_IMAGE_SIZE;
module.exports.preprocessMolmoAct2Image = addonModule.preprocessMolmoAct2Image;
module.exports.MOLMOACT2_IMAGE_SIZE = addonModule.MOLMOACT2_IMAGE_SIZE;
module.exports.MOLMOACT2_PATCH_SIZE = addonModule.MOLMOACT2_PATCH_SIZE;
module.exports.QvacErrorAddonVla = errorModule.QvacErrorAddonVla;
module.exports.ERR_CODES = errorModule.ERR_CODES;
/* eslint-enable @typescript-eslint/no-unsafe-member-access */
