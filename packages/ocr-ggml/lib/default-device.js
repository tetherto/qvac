"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.defaultBackendDevice = defaultBackendDevice;
exports.resolveBackendDevice = resolveBackendDevice;
/* eslint-disable @typescript-eslint/no-require-imports -- bare-os exposes a CommonJS export shape. */
const os = require("bare-os");
/**
 * Backend device used when the caller does not set `backendDevice`.
 *
 * EasyOCR runs on Metal on Apple-silicon Macs, where it is about 3x faster
 * than on the CPU. DocTR, iOS, Intel Macs and every other platform keep the
 * addon's CPU default (`undefined`).
 */
function defaultBackendDevice(pipelineType, platform, arch) {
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
function resolveBackendDevice(params) {
    return (params.backendDevice ??
        defaultBackendDevice(params.pipelineType, os.platform(), os.arch()));
}
