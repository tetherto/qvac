import type { TurboVecCallOptions, TurboVecIndex } from '@/plugins/turbovec-index'

// A provider whose write takes only `{ signal }` still fits the provider type.
// Write options that do not extend TurboVecCallOptions fail here with TS2322.
const signalOnlyWrite: TurboVecIndex['write'] = (
  _path: string,
  _options?: TurboVecCallOptions
) => {}

void signalOnlyWrite
