import {
  WorldGround3D,
  type Ground3DOptions,
  type Ground3DQuery,
  type Ground3DResult,
  type WorldGround3DOptions,
  type WorldGround3DRuntimeStats,
} from "../../index";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends
  (<T>() => T extends B ? 1 : 2) ? true : false;
type Assert<T extends true> = T;

export type Infer = Assert<Equal<ReturnType<WorldGround3D["infer"]>, Promise<Ground3DResult>>>;
export type Query = Assert<Equal<Parameters<WorldGround3D["infer"]>[1], Ground3DQuery>>;
export type Options = Assert<Equal<Parameters<WorldGround3D["infer"]>[2], Ground3DOptions | undefined>>;
export type Stats = Assert<Equal<ReturnType<WorldGround3D["getRuntimeStats"]>, WorldGround3DRuntimeStats>>;
export type Companions = Assert<Equal<WorldGround3DOptions["textModelPath"] | WorldGround3DOptions["mmprojPath"], string>>;
export type Corners = Assert<Equal<Ground3DResult["detections"][number]["corners"], Float64Array | undefined>>;
