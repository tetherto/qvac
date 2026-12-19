/* eslint-disable @typescript-eslint/no-require-imports -- bare-os exposes a CommonJS export shape. */
import os = require("bare-os");
/* eslint-enable @typescript-eslint/no-require-imports */

export type OcrBackendDevice = "cpu" | "vulkan" | "metal" | "opencl";

/**
 * Backend device used when the caller does not set `backendDevice`.
 *
 * EasyOCR runs on Metal on Apple-silicon Macs, where it is about 3x faster
 * than on the CPU. DocTR, iOS, Intel Macs and every other platform keep the
 * addon's CPU default (`undefined`).
 */
export function defaultBackendDevice(
  pipelineType: string | undefined,
  platform: string,
  arch: string,
): OcrBackendDevice | undefined {
  const isEasyOcr = pipelineType === undefined || pipelineType === "easyocr";
  if (isEasyOcr && platform === "darwin" && arch === "arm64") {
    return "metal";
  }
  return undefined;
}

/**
 * `backendDevice` to send to the addon: the caller's value when set, otherwise
 * the platform default for this pipeline.
 */
export function resolveBackendDevice(params: {
  backendDevice?: OcrBackendDevice;
  pipelineType?: string;
}): OcrBackendDevice | undefined {
  return (
    params.backendDevice ??
    defaultBackendDevice(params.pipelineType, os.platform(), os.arch())
  );
}
