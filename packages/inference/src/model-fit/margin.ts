export const FIT_MARGIN_BYTES = 0

const BYTES_PER_MIB = 1024 * 1024

/** llama.cpp's `fit-target`, in whole MiB, rounded up so it keeps at least the reserve free. */
export function fitTargetMiB(reserveBytes: number): number {
  return Math.ceil(reserveBytes / BYTES_PER_MIB)
}
