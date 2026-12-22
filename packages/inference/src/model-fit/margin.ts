import { DEFAULT_RESERVE_CAP_BYTES } from '@/schemas/model-fit-settings'

export const FIT_MARGIN_BYTES = 0

const BYTES_PER_MIB = 1024 * 1024

/**
 * The margin for an addon that charges a padded allowance and answers `unknown`
 * when only the allowance is short: at least the reserve any pool keeps, so its
 * `fits` rows are never over the check's limit.
 */
export function allowanceMarginBytes(reserveBytes: number | undefined): number {
  return reserveBytes ?? DEFAULT_RESERVE_CAP_BYTES
}

/** llama.cpp's `fit-target`, in whole MiB, rounded up so it keeps at least the reserve free. */
export function fitTargetMiB(reserveBytes: number): number {
  return Math.ceil(reserveBytes / BYTES_PER_MIB)
}
