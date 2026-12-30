import { QvacErrorBase } from '@qvac/error'

export declare class QvacErrorRegistryClient extends QvacErrorBase {}

export declare const ERR_CODES: Readonly<{
  FAILED_TO_CONNECT: 19001
  FAILED_TO_CLOSE: 19002
  MODEL_NOT_FOUND: 19003
  INVALID_SWARM_OPTIONS: 19004
  STORAGE_FULL: 19005
}>
