import QvacLogger = require("@qvac/logging");
import addonModule = require("./addon");
import errorModule = require("./lib/error");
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
interface VlaModelState {
    configLoaded: boolean;
    weightsLoaded: boolean;
}
declare class VlaModel {
    readonly logger: QvacLogger;
    opts: {
        stats?: boolean;
    };
    state: VlaModelState;
    private _files;
    private _config;
    private _job;
    private _run;
    private _handle;
    private _hparams;
    private _backendName;
    private _hasActiveResponse;
    private _lastRunRefused;
    private _lastDepthImage;
    private _nativeLoggerActive;
    private _packageName;
    private _packageVersion;
    private _pending;
    constructor(options: VlaModel.VlaModelOptions);
    private _connectNativeLogger;
    private _onAddonEvent;
    private _releaseNativeLogger;
    load({ backend, }?: {
        backend?: VlaModel.VlaBackendSelector;
    }): Promise<void>;
    private _load;
    get hparams(): VlaModel.VlaHparams | null;
    get backendName(): string | null;
    lastDepthBins(): Int32Array | null;
    lastDepthCache(): VlaModel.VlaDepthCache | null;
    setEmbodiment(embodiment: VlaModel.VlaEmbodimentSelector): Promise<VlaModel.VlaHparams>;
    private _setEmbodimentInternal;
    run(input: VlaModel.VlaRunInput): Promise<VlaModel.QvacResponse>;
    private _runInternal;
    pause(): Promise<void>;
    cancel(): Promise<void>;
    unload(): Promise<void>;
    getState(): VlaModelState;
}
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
declare namespace VlaModel {
    export import VlaModel = VlaModelClass;
    export import preprocessImage = addonModule.preprocessImage;
    export import padState = addonModule.padState;
    export import DEFAULT_IMAGE_SIZE = addonModule.DEFAULT_IMAGE_SIZE;
    export import preprocessMolmoAct2Image = addonModule.preprocessMolmoAct2Image;
    export import MOLMOACT2_IMAGE_SIZE = addonModule.MOLMOACT2_IMAGE_SIZE;
    export import MOLMOACT2_PATCH_SIZE = addonModule.MOLMOACT2_PATCH_SIZE;
    export import QvacErrorAddonVla = errorModule.QvacErrorAddonVla;
    export import ERR_CODES = errorModule.ERR_CODES;
    interface VlaHparams {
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
    type VlaEmbodimentSelector = string | number | {
        tag?: string;
        catId?: number;
        numCameras?: number;
    };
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
    type VlaBackendSelector = "auto" | "cpu" | (string & {});
    interface VlaRunInput {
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
    interface VlaRgbImage {
        pixels: Uint8Array | Uint8ClampedArray;
        width: number;
        height: number;
    }
    /**
     * The adaptive depth cache of one camera stream: a run's first camera and
     * the depth codes it decoded, row-major over the depth grid. Owned by the
     * caller, returned by {@link VlaModel.lastDepthCache}.
     */
    interface VlaDepthCache {
        image: VlaRgbImage;
        depthBins: Int32Array;
    }
    interface VlaRunStats {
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
    interface VlaRunResult {
        actions: Float32Array;
        stats: VlaRunStats;
    }
    interface VlaModelOptions {
        files: {
            model: string[];
        };
        config?: VlaConfig;
        logger?: QvacLogger.LoggerInterface | null;
        opts?: {
            stats?: boolean;
        };
    }
    interface QvacResponse {
        await(): Promise<VlaRunResult>;
        cancel(): Promise<void>;
        on(event: string, listener: (...args: unknown[]) => void): this;
    }
}
export = VlaModel;
