import { QvacErrorBase } from '@qvac/error'

export declare class QvacErrorRegistryClient extends QvacErrorBase {}

export declare const ERR_CODES: Readonly<{
  FAILED_TO_CONNECT: 19001
  FAILED_TO_CLOSE: 19002
  MODEL_NOT_FOUND: 19003
  INVALID_SWARM_OPTIONS: 19004
  STORAGE_FULL: 19005
  INVALID_BLOB_BINDING: 19006
  BLOB_BLOCKS_MISSING: 19007
  BLOB_SEEDED: 19008
  INVALID_OPTIONS: 19009
}>
