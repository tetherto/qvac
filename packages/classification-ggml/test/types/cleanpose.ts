import { CleanPose, type CleanPoseInput, type CleanPoseResult } from "../../index";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends
  (<T>() => T extends B ? 1 : 2) ? true : false;
type Assert<T extends true> = T;

export type Infer = Assert<Equal<ReturnType<CleanPose["infer"]>, Promise<CleanPoseResult>>>;
export type Input = Assert<Equal<Parameters<CleanPose["infer"]>[0], CleanPoseInput>>;
export type Pixels = Assert<Equal<CleanPoseInput["pixels"], Int32Array>>;
export type Rotation = Assert<Equal<CleanPoseResult["rotation"], Float32Array>>;
