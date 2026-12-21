export interface AddonLogger {
    error?: (message: string) => void;
    warn?: (message: string) => void;
    info?: (message: string) => void;
    debug?: (message: string) => void;
}
type NativeLoggerCallback = (priority: number, message: string) => void;
export interface ClassificationBinding {
    setLogger(callback: NativeLoggerCallback): void;
    createInstance(owner: ClassificationInterface, configurationParams: ClassificationConfigurationParams, outputCallback: ClassificationOutputCallback): object;
    activate(handle: unknown): void | Promise<void>;
    /**
     * False when rejected; true, or the job id under a job scheduler (WorldGround3D), when accepted.
     * The native addon returns the value at once; a stand-in may return a promise of it.
     */
    runJob(handle: unknown, input: ClassificationJob | ImageEmbeddingJob | StereoDepthJob | PoseJob | SegmentationJob | Ground3DJob): boolean | number | Promise<boolean | number>;
    cancel(handle: unknown): Promise<void>;
    destroyInstance(handle: unknown): void;
}
export interface ClassificationConfigurationParams {
    path: string;
    modelType?: "mobilenet" | "megaloc" | "bridgedepth" | "cleanpose" | "rtmdet-ins" | "worldground3d";
    /** WorldGround3D only: the bundle's text and mmproj GGUFs. */
    textModelPath?: string;
    mmprojPath?: string;
    config: {
        /** @deprecated Ignored. Native backend discovery is automatic. */
        backendsDir?: string;
        backend?: string;
        threads?: number;
    };
}
export interface ImageEmbeddingJob {
    type: "embedding";
    content: Uint8Array;
    width?: number;
    height?: number;
    channels?: 3;
}
export interface StereoDepthJob {
    type: "stereo";
    left: Uint8Array;
    right: Uint8Array;
    width?: number;
    height?: number;
    channels?: 3;
}
export interface ClassificationJob {
    type: "image";
    content: Uint8Array;
    width?: number;
    height?: number;
    channels?: 3;
    topK?: number;
}
export interface PoseJob {
    type: "pose";
    rgb: Float32Array;
    points: Float32Array;
    pixels: Int32Array;
    category: number;
    bankIndices?: Int32Array;
}
export interface SegmentationJob {
    type: "segment";
    content: Uint8Array;
    width?: number;
    height?: number;
    channels?: 3;
    scoreThreshold?: number;
    maxInstances?: number;
}
/**
 * One image and one WorldGround3D query. Visual prompts arrive flattened:
 * one type per prompt (0 point, 1 box) and its 2 or 4 coordinates in order.
 */
export interface Ground3DJob {
    type: "ground3d";
    content: Uint8Array;
    width?: number;
    height?: number;
    channels?: 3;
    queryKind: "category" | "referring" | "visual";
    text?: string;
    promptTypes?: Uint8Array;
    promptCoordinates?: Float64Array;
    units?: "norm1000" | "pixel";
    /** Row-major 3x3 K in source-image pixels. */
    intrinsics?: Float64Array;
    scoreThreshold?: number;
    topK?: number;
}
export type ClassificationOutputCallback = (addon: ClassificationInterface, event: unknown, data: unknown, error: unknown) => void;
export interface ClassificationInterfaceOptions {
    disableNativeLogger?: boolean;
}
export type MappedAddonEvent = {
    type: "Error";
    data: unknown;
    error: unknown;
} | {
    type: "LogMsg";
    data: unknown;
    error: null;
} | {
    type: "JobEnded";
    data: unknown;
    error: null;
} | {
    type: "Output";
    data: unknown[] | Float32Array;
    error: null;
} | {
    type: string;
    data: unknown;
    error: unknown;
};
/**
 * Normalize a raw native event to `Output` / `Error` / `LogMsg` /
 * `JobEnded`, or `null` to drop. Keyed on payload shape because the
 * upstream JobRunner emits the stats trailer with a raw RTTI event
 * name (no `JobEnded` substring), so an array -> `Output` and a plain
 * object -> terminal `JobEnded`.
 */
export declare function mapAddonEvent(rawEvent: unknown, rawData: unknown, rawError: unknown): MappedAddonEvent | null;
/**
 * Thin JS-to-native bridge owning one bare C++ instance handle. Lifecycle
 * lives in `index.js`, mirroring `LlamaInterface` / `LlmLlamacpp`.
 *
 * `opts.disableNativeLogger` controls whether the native LogMsg bridge is
 * armed for this instance; kept on a sibling arg so `configurationParams`
 * stays 1:1 with the C++ schema (no JS-only `__`-prefixed flags).
 */
export declare class ClassificationInterface {
    private readonly binding;
    private handle;
    private readonly logger;
    constructor(binding: ClassificationBinding, configurationParams: ClassificationConfigurationParams, outputCallback: ClassificationOutputCallback, logger?: AddonLogger | null, opts?: ClassificationInterfaceOptions);
    activate(): Promise<void>;
    runJob(input: ClassificationJob | ImageEmbeddingJob | StereoDepthJob | PoseJob | SegmentationJob | Ground3DJob): Promise<boolean>;
    cancel(): Promise<void>;
    unload(): Promise<void>;
}
export {};
