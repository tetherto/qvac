import { QvacErrorBase } from '@qvac/error'
import { SessionInvalidatedError as InferenceSessionInvalidatedError } from '@qvac/inference/surface'
import { SDK_CLIENT_ERROR_CODES } from '@/schemas/sdk-errors-client'
import { SDK_SERVER_ERROR_CODES } from '@/schemas/sdk-errors-server'
import { createErrorOptions } from './errors-base'

// ============== Response Validation Errors ==============

export class InvalidResponseError extends QvacErrorBase {
  constructor(expected: string, cause?: unknown) {
    super(createErrorOptions(SDK_CLIENT_ERROR_CODES.INVALID_RESPONSE_TYPE, [expected], cause))
  }
}

export class InvalidOperationError extends QvacErrorBase {
  constructor(cause?: unknown) {
    super(
      createErrorOptions(SDK_CLIENT_ERROR_CODES.INVALID_OPERATION_IN_RESPONSE, undefined, cause)
    )
  }
}

export class StreamEndedError extends QvacErrorBase {
  constructor(cause?: unknown) {
    super(
      createErrorOptions(SDK_CLIENT_ERROR_CODES.STREAM_ENDED_WITHOUT_RESPONSE, undefined, cause)
    )
  }
}

export class InvalidAudioChunkError extends QvacErrorBase {
  constructor(cause?: unknown) {
    super(createErrorOptions(SDK_CLIENT_ERROR_CODES.INVALID_AUDIO_CHUNK_TYPE, undefined, cause))
  }
}

export class InvalidToolsArrayError extends QvacErrorBase {
  constructor(cause?: unknown) {
    super(createErrorOptions(SDK_CLIENT_ERROR_CODES.INVALID_TOOLS_ARRAY, undefined, cause))
  }
}

export class InvalidToolSchemaError extends QvacErrorBase {
  constructor(details: string, cause?: unknown) {
    super(createErrorOptions(SDK_CLIENT_ERROR_CODES.INVALID_TOOL_SCHEMA, [details], cause))
  }
}

export class OCRFailedError extends QvacErrorBase {
  constructor(details?: string, cause?: unknown) {
    super(
      createErrorOptions(SDK_CLIENT_ERROR_CODES.OCR_FAILED, details ? [details] : undefined, cause)
    )
  }
}

export class ModelTypeRequiredError extends QvacErrorBase {
  constructor(cause?: unknown) {
    super(createErrorOptions(SDK_CLIENT_ERROR_CODES.MODEL_TYPE_REQUIRED, undefined, cause))
  }
}

export class ModelSrcTypeMismatchError extends QvacErrorBase {
  constructor(inferred: string, resolved: string, cause?: unknown) {
    super(
      createErrorOptions(
        SDK_CLIENT_ERROR_CODES.MODEL_SRC_TYPE_MISMATCH,
        [inferred, resolved],
        cause
      )
    )
  }
}

// ============== RPC Communication Errors ==============

export class RPCNoHandlerError extends QvacErrorBase {
  constructor(requestType: string, cause?: unknown) {
    super(createErrorOptions(SDK_CLIENT_ERROR_CODES.RPC_NO_HANDLER, [requestType], cause))
  }
}

export class RPCRequestNotSentError extends QvacErrorBase {
  constructor(cause?: unknown) {
    super(createErrorOptions(SDK_CLIENT_ERROR_CODES.RPC_REQUEST_NOT_SENT, undefined, cause))
  }
}

export class RPCResponseStreamNotCreatedError extends QvacErrorBase {
  constructor(cause?: unknown) {
    super(
      createErrorOptions(SDK_CLIENT_ERROR_CODES.RPC_RESPONSE_STREAM_NOT_CREATED, undefined, cause)
    )
  }
}

export class RPCConnectionFailedError extends QvacErrorBase {
  constructor(details: string, cause?: unknown) {
    super(createErrorOptions(SDK_CLIENT_ERROR_CODES.RPC_CONNECTION_FAILED, [details], cause))
  }
}

/**
 * The worker ended without being asked to. On the worker errors `recoverable`
 * means what it means on the endpoint errors: the same call, made again, can
 * succeed. Here a new worker starts, with a new `runtimeId`; unless
 * `recovery` is `manual` it gets the sessions and models back. It is false
 * after several losses in a row and for a worker that was told to stop, as by
 * Ctrl-C, when nothing is restored, and for a React Native worklet that ended before its cleanup finished: no worker can start
 * in that process again.
 */
export class WorkerCrashedError extends QvacErrorBase {
  public readonly exitCode: number | null
  public readonly exitSignal: NodeJS.Signals | null
  public readonly recoverable: boolean

  constructor(
    exitCode: number | null,
    exitSignal: NodeJS.Signals | null,
    cause?: unknown,
    recoverable = true
  ) {
    super(
      createErrorOptions(
        SDK_CLIENT_ERROR_CODES.WORKER_CRASHED,
        [String(exitCode), String(exitSignal)],
        cause
      )
    )
    this.exitCode = exitCode
    this.exitSignal = exitSignal
    this.recoverable = recoverable
  }
}

/**
 * A worker that failed to start: before signalling ready, or while applying its
 * configuration. `cause` is the worker's own error. `exitCode` and `exitSignal`
 * are set when the worker process exited without one.
 */
export class WorkerStartupError extends QvacErrorBase {
  public readonly exitCode: number | null
  public readonly exitSignal: NodeJS.Signals | null
  /** The worker did not finish starting within `rpcInitTimeoutMs`. */
  public readonly timedOut: boolean
  /** The end of a desktop worker process's stderr, when it wrote any. */
  public readonly stderrTail: string | undefined
  /**
   * False when no worker can start in this process again and the app has to
   * be relaunched: a React Native worklet that stopped before its cleanup
   * finished.
   */
  public readonly recoverable: boolean

  constructor(
    details: string,
    failure: {
      exitCode: number | null
      exitSignal: NodeJS.Signals | null
      timedOut: boolean
      stderrTail?: string | undefined
      recoverable?: boolean
    },
    cause?: unknown
  ) {
    super(createErrorOptions(SDK_CLIENT_ERROR_CODES.WORKER_STARTUP_FAILED, [details], cause))
    this.exitCode = failure.exitCode
    this.exitSignal = failure.exitSignal
    this.timedOut = failure.timedOut
    this.stderrTail = failure.stderrTail
    this.recoverable = failure.recoverable ?? true
  }
}

/**
 * The owner closed the runtime. The next call starts a new worker, except
 * after a React Native worklet that had to be stopped before its cleanup
 * finished: then `recoverable` is false and the app has to be relaunched.
 */
export class WorkerShutdownError extends QvacErrorBase {
  public readonly recoverable: boolean

  constructor(cause?: unknown, recoverable = true) {
    super(createErrorOptions(SDK_CLIENT_ERROR_CODES.WORKER_SHUTDOWN, undefined, cause))
    this.recoverable = recoverable
  }
}

/**
 * The session handle can no longer reach its worker-side session: the caller
 * closed it, the owner shut the runtime down, the worker exited, or the
 * connection to a runtime in another process ended (`disconnected`). Raised
 * locally, before any wire traffic. A subclass of the `@qvac/inference` class
 * that keeps the SDK's code.
 */
export class SessionInvalidatedError extends InferenceSessionInvalidatedError {
  protected static override readonly errorCode: number = SDK_CLIENT_ERROR_CODES.SESSION_INVALIDATED
}

/**
 * `connectSession()` on a host that cannot open the runtime's socket: React
 * Native JavaScript, and Bare, where programs use `connectSession` of
 * `@qvac/inference`.
 */
export class SessionConnectUnavailableError extends QvacErrorBase {
  readonly host: string

  constructor(host: string, cause?: unknown) {
    super(createErrorOptions(SDK_CLIENT_ERROR_CODES.SESSION_CONNECT_UNAVAILABLE, [host], cause))
    this.host = host
  }
}

/** A model id that a now-invalid session loaded; the model is gone with it. */
export class ModelHandleInvalidatedError extends QvacErrorBase {
  readonly modelId: string
  readonly sessionId: string

  constructor(modelId: string, sessionId: string, cause?: unknown) {
    super(
      createErrorOptions(
        SDK_CLIENT_ERROR_CODES.MODEL_HANDLE_INVALIDATED,
        [modelId, sessionId],
        cause
      )
    )
    this.modelId = modelId
    this.sessionId = sessionId
  }
}

// ============== Build/Bundle Errors ==============

export class SDKNotFoundInNodeModulesError extends QvacErrorBase {
  constructor(cause?: unknown) {
    super(
      createErrorOptions(SDK_CLIENT_ERROR_CODES.SDK_NOT_FOUND_IN_NODE_MODULES, undefined, cause)
    )
  }
}

export class MultipleSDKInstallationsError extends QvacErrorBase {
  constructor(packages: string, cause?: unknown) {
    super(createErrorOptions(SDK_CLIENT_ERROR_CODES.MULTIPLE_SDK_INSTALLATIONS, [packages], cause))
  }
}

export class WorkerFileNotFoundError extends QvacErrorBase {
  constructor(workerPath: string, cause?: unknown) {
    super(createErrorOptions(SDK_CLIENT_ERROR_CODES.WORKER_FILE_NOT_FOUND, [workerPath], cause))
  }
}

export class BundleVerificationFailedError extends QvacErrorBase {
  constructor(bundlePath: string, cause?: unknown) {
    super(
      createErrorOptions(SDK_CLIENT_ERROR_CODES.BUNDLE_VERIFICATION_FAILED, [bundlePath], cause)
    )
  }
}

export class BundleFailedError extends QvacErrorBase {
  constructor(entryPath: string, cause: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause)
    super(createErrorOptions(SDK_CLIENT_ERROR_CODES.BUNDLE_FAILED, [entryPath, reason], cause))
  }
}

export class BarePackNodeUnsupportedError extends QvacErrorBase {
  constructor(nodeVersion: string, requiredRange: string, cause?: unknown) {
    super(
      createErrorOptions(
        SDK_CLIENT_ERROR_CODES.BARE_PACK_NODE_UNSUPPORTED,
        [nodeVersion, requiredRange],
        cause
      )
    )
  }
}

export class BundleTargetNotInstalledError extends QvacErrorBase {
  constructor(target: string, packageName: string, cause?: unknown) {
    super(
      createErrorOptions(
        SDK_CLIENT_ERROR_CODES.BUNDLE_TARGET_NOT_INSTALLED,
        [target, packageName],
        cause
      )
    )
  }
}

export class BundleTargetUnsupportedError extends QvacErrorBase {
  constructor(
    target: string,
    packageName: string,
    installedVersion: string,
    requiredRange: string,
    cause?: unknown
  ) {
    super(
      createErrorOptions(
        SDK_CLIENT_ERROR_CODES.BUNDLE_TARGET_UNSUPPORTED,
        [target, packageName, installedVersion, requiredRange],
        cause
      )
    )
  }
}

export class ReactNativeBareKitUnsupportedError extends QvacErrorBase {
  constructor(installedVersion: string, requiredRange: string, cause?: unknown) {
    super(
      createErrorOptions(
        SDK_CLIENT_ERROR_CODES.REACT_NATIVE_BARE_KIT_UNSUPPORTED,
        [installedVersion, requiredRange],
        cause
      )
    )
  }
}

export class InvalidPluginSpecifierError extends QvacErrorBase {
  constructor(specifiers: string[], cause?: unknown) {
    const list = specifiers.map((s) => `  - ${s}`).join('\n')
    super(createErrorOptions(SDK_CLIENT_ERROR_CODES.INVALID_PLUGIN_SPECIFIER, [list], cause))
  }
}

export class UnknownCapabilityError extends QvacErrorBase {
  constructor(unknown: string[], known: string[], cause?: unknown) {
    super(
      createErrorOptions(
        SDK_CLIENT_ERROR_CODES.UNKNOWN_CAPABILITY,
        [unknown.join(', '), known.join(', ')],
        cause
      )
    )
  }
}

export class NativeDependencyConflictError extends QvacErrorBase {
  constructor(conflicts: string[], cause?: unknown) {
    const list = conflicts.map((conflict) => `  - ${conflict}`).join('\n')
    super(createErrorOptions(SDK_CLIENT_ERROR_CODES.NATIVE_DEPENDENCY_CONFLICT, [list], cause))
  }
}

export class BareImportsMapNotFoundError extends QvacErrorBase {
  constructor(sdkName: string, expectedPath: string, cause?: unknown) {
    super(
      createErrorOptions(
        SDK_CLIENT_ERROR_CODES.BARE_IMPORTS_MAP_NOT_FOUND,
        [sdkName, expectedPath],
        cause
      )
    )
  }
}

/**
 * Addon platform packages are missing and cannot be installed automatically:
 * no supported package manager was detected, two installed versions of one
 * addon need the same package, or an addon names an invalid package.
 * `dependencies` maps each missing package to the exact version to pin.
 */
export class HostPrebuildsInstallRefusedError extends QvacErrorBase {
  public readonly dependencies: Record<string, string>

  constructor(reason: string, dependencies: Record<string, string>, cause?: unknown) {
    super(
      createErrorOptions(
        SDK_CLIENT_ERROR_CODES.HOST_PREBUILDS_INSTALL_REFUSED,
        [reason, formatDependencyPins(dependencies)],
        cause
      )
    )
    this.dependencies = dependencies
  }
}

/** The package manager ran but the missing addon platform packages are still not installed. */
export class HostPrebuildsInstallFailedError extends QvacErrorBase {
  public readonly dependencies: Record<string, string>

  constructor(details: string, dependencies: Record<string, string>, cause?: unknown) {
    super(
      createErrorOptions(
        SDK_CLIENT_ERROR_CODES.HOST_PREBUILDS_INSTALL_FAILED,
        [details, formatDependencyPins(dependencies)],
        cause
      )
    )
    this.dependencies = dependencies
  }
}

export class AddonLinkFailedError extends QvacErrorBase {
  constructor(hosts: string[], cause: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause)
    super(
      createErrorOptions(
        SDK_CLIENT_ERROR_CODES.ADDON_LINK_FAILED,
        [hosts.join(', '), reason],
        cause
      )
    )
  }
}

export class HostPrebuildsMissingError extends QvacErrorBase {
  public readonly dependencies: Record<string, string>

  constructor(dependencies: Record<string, string>, cause?: unknown) {
    super(
      createErrorOptions(
        SDK_CLIENT_ERROR_CODES.HOST_PREBUILDS_MISSING,
        [formatDependencyPins(dependencies)],
        cause
      )
    )
    this.dependencies = dependencies
  }
}

function formatDependencyPins(dependencies: Record<string, string>) {
  return Object.entries(dependencies)
    .map(([name, version]) => `    "${name}": "${version}"`)
    .join(',\n')
}

export class ConfigFileNotFoundError extends QvacErrorBase {
  constructor(searchPaths: string, cause?: unknown) {
    super(createErrorOptions(SDK_CLIENT_ERROR_CODES.CONFIG_FILE_NOT_FOUND, [searchPaths], cause))
  }
}

export class ConfigFileInvalidError extends QvacErrorBase {
  constructor(filePath: string, reason: string, cause?: unknown) {
    super(createErrorOptions(SDK_CLIENT_ERROR_CODES.CONFIG_FILE_INVALID, [filePath, reason], cause))
  }
}

export class ConfigFileParseFailedError extends QvacErrorBase {
  constructor(filePath: string, error: string, cause?: unknown) {
    super(
      createErrorOptions(SDK_CLIENT_ERROR_CODES.CONFIG_FILE_PARSE_FAILED, [filePath, error], cause)
    )
  }
}

export class ConfigValidationFailedError extends QvacErrorBase {
  constructor(errors: string, cause?: unknown) {
    super(createErrorOptions(SDK_CLIENT_ERROR_CODES.CONFIG_VALIDATION_FAILED, [errors], cause))
  }
}

export class RequestValidationFailedError extends QvacErrorBase {
  constructor(errors: string, cause?: unknown) {
    super(createErrorOptions(SDK_CLIENT_ERROR_CODES.REQUEST_VALIDATION_FAILED, [errors], cause))
  }
}

// ============== Operation Errors (Client-side wrappers for server operations) ==============
// These are used by client API to throw errors based on server responses
// They reference server error codes but are thrown on client side

export class ModelUnloadFailedError extends QvacErrorBase {
  constructor(modelId?: string, cause?: unknown) {
    super(
      createErrorOptions(
        SDK_SERVER_ERROR_CODES.MODEL_UNLOAD_FAILED,
        modelId ? [modelId] : undefined,
        cause
      )
    )
  }
}

export class EmbedFailedError extends QvacErrorBase {
  constructor(details?: string, cause?: unknown) {
    super(
      createErrorOptions(
        SDK_SERVER_ERROR_CODES.EMBED_FAILED,
        details ? [details] : undefined,
        cause
      )
    )
  }
}

export class TranscriptionFailedError extends QvacErrorBase {
  constructor(details?: string, cause?: unknown) {
    super(
      createErrorOptions(
        SDK_SERVER_ERROR_CODES.TRANSCRIPTION_FAILED,
        details ? [details] : undefined,
        cause
      )
    )
  }
}

export class TextToSpeechStreamFailedError extends QvacErrorBase {
  constructor(details?: string, cause?: unknown) {
    super(
      createErrorOptions(
        SDK_SERVER_ERROR_CODES.TEXT_TO_SPEECH_STREAM_FAILED,
        details ? [details] : undefined,
        cause
      )
    )
  }
}

export class CancelFailedError extends QvacErrorBase {
  constructor(details?: string, cause?: unknown) {
    super(
      createErrorOptions(
        SDK_SERVER_ERROR_CODES.CANCEL_FAILED,
        details ? [details] : undefined,
        cause
      )
    )
  }
}

export class DownloadAssetFailedError extends QvacErrorBase {
  constructor(details?: string, cause?: unknown) {
    super(
      createErrorOptions(
        SDK_SERVER_ERROR_CODES.DOWNLOAD_ASSET_FAILED,
        details ? [details] : undefined,
        cause
      )
    )
  }
}

export class DownloadCancelledError extends QvacErrorBase {
  constructor(cause?: unknown) {
    super(createErrorOptions(SDK_SERVER_ERROR_CODES.DOWNLOAD_CANCELLED, undefined, cause))
  }
}

export class ChecksumValidationFailedError extends QvacErrorBase {
  constructor(fileName: string, cause?: unknown) {
    super(createErrorOptions(SDK_SERVER_ERROR_CODES.CHECKSUM_VALIDATION_FAILED, [fileName], cause))
  }
}

export class HTTPError extends QvacErrorBase {
  constructor(status: number, statusText: string, cause?: unknown) {
    super(createErrorOptions(SDK_SERVER_ERROR_CODES.HTTP_ERROR, [status, statusText], cause))
  }
}

export class ModelLoadFailedError extends QvacErrorBase {
  constructor(details?: string, cause?: unknown) {
    super(
      createErrorOptions(
        SDK_SERVER_ERROR_CODES.MODEL_LOAD_FAILED,
        details ? [details] : undefined,
        cause
      )
    )
  }
}

export class CleanupStorageFailedError extends QvacErrorBase {
  constructor(details?: string, cause?: unknown) {
    super(
      createErrorOptions(
        SDK_SERVER_ERROR_CODES.CLEANUP_STORAGE_FAILED,
        details ? [details] : undefined,
        cause
      )
    )
  }
}

export class DeleteCacheFailedError extends QvacErrorBase {
  constructor(details?: string, cause?: unknown) {
    super(
      createErrorOptions(
        SDK_SERVER_ERROR_CODES.DELETE_CACHE_FAILED,
        details ? [details] : undefined,
        cause
      )
    )
  }
}

export class InvalidDeleteCacheParamsError extends QvacErrorBase {
  constructor(cause?: unknown) {
    super(createErrorOptions(SDK_SERVER_ERROR_CODES.INVALID_DELETE_CACHE_PARAMS, undefined, cause))
  }
}

export class SetConfigFailedError extends QvacErrorBase {
  constructor(details?: string, cause?: unknown) {
    super(
      createErrorOptions(
        SDK_SERVER_ERROR_CODES.SET_CONFIG_FAILED,
        details ? [details] : undefined,
        cause
      )
    )
  }
}

// ============== QVAC Model Registry Operation Errors ==============
// Registry client errors (19,001-20,000) are re-thrown directly from @qvac/registry-client
// Only SDK-specific errors are defined here

export class ModelRegistryQueryFailedError extends QvacErrorBase {
  constructor(details?: string, cause?: unknown) {
    super(
      createErrorOptions(
        SDK_SERVER_ERROR_CODES.QVAC_MODEL_REGISTRY_QUERY_FAILED,
        details ? [details] : undefined,
        cause
      )
    )
  }
}

// ============== Profiler Errors ==============

export class ProfilerInvalidCapacityError extends QvacErrorBase {
  constructor(minCapacity: number, cause?: unknown) {
    super(
      createErrorOptions(SDK_CLIENT_ERROR_CODES.PROFILER_INVALID_CAPACITY, [minCapacity], cause)
    )
  }
}
