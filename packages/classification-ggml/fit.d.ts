/** Source image dimensions and mask limit for a vision workload. */
export interface ClassificationFitWorkload {
    /** Input width in pixels. Default 1280. */
    width?: number;
    /** Input height in pixels. Default 720. */
    height?: number;
    /** RTMDet's mask limit, from 1 to 100. Default 100. */
    maxInstances?: number;
}
/** A supported vision GGUF and the placement load() would use. */
export interface ClassificationFitRequest {
    /** Absolute path to the GGUF. The model kind is read from the file. */
    modelPath: string;
    /**
     * WorldGround3D: absolute path to the bundle's text GGUF, as the
     * `WorldGround3D` constructor takes it. Required with a WorldGround3D head
     * GGUF; other models ignore it.
     */
    textModelPath?: string;
    /** WorldGround3D: absolute path to the bundle's mmproj GGUF, like `textModelPath`. */
    mmprojPath?: string;
    /**
     * Exact ggml device name, as the model's constructor takes it. Omitted picks
     * a GPU, then an integrated GPU, then the CPU. MobileNet always runs on the
     * CPU and ignores it.
     */
    backend?: string;
    /** @deprecated Ignored. Native backend discovery is automatic. */
    backendsDir?: string;
    /** CPU threads the model will run with, 1 to 512. Default 8. */
    threads?: number;
    /** Bytes to leave free on every memory pool the load uses. Default 256 MiB. */
    marginBytes?: number;
    /**
     * MegaLoc, BridgeDepth, RTMDet or WorldGround3D input size, defaulting to 1280x720.
     * MegaLoc sizes the decode and resize buffers from the original image dimensions.
     * BridgeDepth counts the downsampled graph, host buffers at the input size
     * and the slot this size keeps between calls. It can keep up to four slots.
     * RTMDet sizes its fixed 640x640 graph and the host buffers for the image
     * and up to maxInstances masks. WorldGround3D sizes the host buffers for a
     * source image of this size; its graphs and per-token buffers are sized for
     * the longest prompt it accepts, 4096 tokens, and it counts the image
     * prefix it keeps between calls.
     */
    workload?: ClassificationFitWorkload;
}
/** `unknown` means a device's memory could not be read, or there is no CPU device. */
export type ClassificationFitStatus = "fits" | "does-not-fit" | "unknown";
export interface ClassificationFitDevice {
    /** The PCI bus ID when the backend reports one, the device name otherwise. */
    id: string;
    name: string;
    /** Memory the host owns: the host CPU, and a GPU that shares the host's memory. */
    unified: boolean;
    /** The measured weights, compute buffers and host staging the load and an inference take here. */
    usedBytes: number;
    freeBytes: number;
    totalBytes: number;
}
export type ClassificationFitStats = Record<string, never>;
export interface ClassificationFitResult {
    status: ClassificationFitStatus;
    /**
     * The selected device, then the host CPU, which holds the CPU fallback
     * compute buffer and workspace and the addon's host staging. One CPU row for
     * a load on the CPU, and none for `unknown`. A unified device and the host
     * are judged together against the lower of their free figures.
     */
    devices: ClassificationFitDevice[];
    stats: ClassificationFitStats;
}
/**
 * Assess loading a model and running one inference, from the GGUF metadata.
 * The graphs are built and sized as load and inference build them, without
 * reading weight data or allocating buffers. Tensor data is not checked, so
 * a file whose weights `load()` rejects can still be reported as fitting.
 *
 * Each call initializes the selected backend, so it costs about what a
 * backend init costs. Concurrent calls run one at a time. A request that fails the checks here
 * rejects with a `TypeError` or `RangeError`. A model that cannot be read, an
 * unsupported GGUF, an unavailable backend, an input size inference would
 * reject or an otherwise invalid request rejects with an `InvalidArgument`
 * error; a backend that fails to initialize or a graph that cannot be sized
 * rejects with an `InternalError`.
 */
export declare function assessFit(request: ClassificationFitRequest): Promise<ClassificationFitResult>;
