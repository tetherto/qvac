export { createQvac, qvac } from './provider.js'
export type {
  ManagedQvacProvider,
  QvacExternalOptions,
  QvacManagedModel,
  QvacManagedOptions,
  QvacOptions,
  QvacProvider
} from './types.js'

// Managed-mode errors, so callers can `instanceof`-check what `createQvac({
// mode: 'managed' })` throws instead of string-matching messages. These are
// plain Error subclasses with no heavy imports, so external-mode users pay
// nothing for the re-export.
export {
  CliNotFoundError,
  CliUpgradeRequiredError,
  DuplicateManagedModelError,
  MultipleDefaultManagedModelsError,
  PortAllocationFailedError,
  QvacManagedModeError,
  ServeConnectionLostError,
  ServeExitedError,
  ServeResponseTimeoutError,
  ServeSpawnFailedError,
  ServeStartTimeoutError,
  ServeUnverifiedError,
  UnknownManagedModelError
} from './managed/errors.js'
export type { QvacManagedErrorCode, ServeUnverifiedReason } from './managed/errors.js'

export type { EndpointCategory, ModelConstant } from './models/types.js'
export { allModels } from './models/constants.js'
export * as models from './models/index.js'
