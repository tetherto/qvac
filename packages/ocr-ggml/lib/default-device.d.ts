export type OcrBackendDevice = "cpu" | "vulkan" | "metal" | "opencl";
/**
 * Backend device used when the caller does not set `backendDevice`.
 *
 * EasyOCR runs on Metal on Apple-silicon Macs, where it is about 3x faster
 * than on the CPU. DocTR, iOS, Intel Macs and every other platform keep the
 * addon's CPU default (`undefined`).
 */
export declare function defaultBackendDevice(pipelineType: string | undefined, platform: string, arch: string): OcrBackendDevice | undefined;
/**
 * `backendDevice` to send to the addon: the caller's value when set, otherwise
 * the platform default for this pipeline.
 */
export declare function resolveBackendDevice(params: {
    backendDevice?: OcrBackendDevice;
    pipelineType?: string;
}): OcrBackendDevice | undefined;
