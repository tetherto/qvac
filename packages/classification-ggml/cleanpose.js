"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CleanPose = void 0;
const ggml_model_1 = require("./ggml-model");
function isPose(value) {
    if (!value || typeof value !== "object")
        return false;
    const pose = value;
    return (pose.rotation instanceof Float32Array && pose.rotation.length === 9 &&
        pose.translation instanceof Float32Array && pose.translation.length === 3 &&
        pose.size instanceof Float32Array && pose.size.length === 3 &&
        pose.keypoints instanceof Float32Array && pose.keypoints.length === 288 &&
        pose.nocs instanceof Float32Array && pose.nocs.length === 288);
}
class CleanPose extends ggml_model_1.GgmlModel {
    constructor(options) {
        super("CleanPose", "cleanpose", options);
    }
    infer(input) {
        return this.runJob({ ...input, type: "pose" }, "CleanPose job", (collected) => {
            const outputs = Array.isArray(collected) ? collected : [collected];
            const first = outputs[0];
            const result = Array.isArray(first) ? first[0] : first;
            return isPose(result) ? result : null;
        }, "CleanPose returned an invalid pose");
    }
}
exports.CleanPose = CleanPose;
