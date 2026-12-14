import { RtmDetIns, type SegmentationOptions, type SegmentationResult } from "../../index";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends
  (<T>() => T extends B ? 1 : 2) ? true : false;
type Assert<T extends true> = T;

export type Infer = Assert<Equal<ReturnType<RtmDetIns["infer"]>, Promise<SegmentationResult>>>;
export type Options = Assert<Equal<Parameters<RtmDetIns["infer"]>[1], SegmentationOptions | undefined>>;
export type Mask = Assert<Equal<SegmentationResult["instances"][number]["mask"], Uint8Array>>;
