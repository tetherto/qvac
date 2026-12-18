import { addCodes, isCodeRegistered, type ErrorCodesMap } from '@qvac/error'
// Load @qvac/inference's registration first, then add only codes not already present, so a
// shared @qvac/error instance (packed consumers, the Bare worker) is not double-registered.
import '@qvac/inference/surface'

// Client-side error codes (50,001-52,000 range for this SDK)
export const SDK_CLIENT_ERROR_CODES = {
  // Response Validation Errors (50,001-50,199)
  INVALID_RESPONSE_TYPE: 50001,
  INVALID_OPERATION_IN_RESPONSE: 50002,
  STREAM_ENDED_WITHOUT_RESPONSE: 50003,
  INVALID_AUDIO_CHUNK_TYPE: 50004,
  INVALID_TOOLS_ARRAY: 50005,
  INVALID_TOOL_SCHEMA: 50006,
  OCR_FAILED: 50007,
  MODEL_TYPE_REQUIRED: 50008,
  MODEL_SRC_TYPE_MISMATCH: 50009,
  REQUEST_VALIDATION_FAILED: 50010,

  // RPC Communication Errors (50,200-50,399)
  RPC_NO_HANDLER: 50200,
  RPC_REQUEST_NOT_SENT: 50201,
  RPC_RESPONSE_STREAM_NOT_CREATED: 50202,
  RPC_CONNECTION_FAILED: 50203,
  WORKER_CRASHED: 50205,
  WORKER_SHUTDOWN: 50206,
  WORKER_STARTUP_FAILED: 50207,
  SESSION_INVALIDATED: 50208,
  MODEL_HANDLE_INVALIDATED: 50209,
  SESSION_CONNECT_UNAVAILABLE: 50210,

  // Build/Bundle Errors (50,600-50,799)
  SDK_NOT_FOUND_IN_NODE_MODULES: 50600,
  WORKER_FILE_NOT_FOUND: 50601,

  CONFIG_FILE_NOT_FOUND: 50602,
  CONFIG_FILE_INVALID: 50603,
  CONFIG_FILE_PARSE_FAILED: 50604,
  CONFIG_VALIDATION_FAILED: 50605,
  MULTIPLE_SDK_INSTALLATIONS: 50607,
  BUNDLE_VERIFICATION_FAILED: 50609,
  INVALID_PLUGIN_SPECIFIER: 50612,
  BARE_IMPORTS_MAP_NOT_FOUND: 50613,
  HOST_PREBUILDS_INSTALL_REFUSED: 50615,
  HOST_PREBUILDS_INSTALL_FAILED: 50616,
  ADDON_LINK_FAILED: 50617,
  BARE_PACK_NODE_UNSUPPORTED: 50618,
  HOST_PREBUILDS_MISSING: 50619,
  REACT_NATIVE_BARE_KIT_UNSUPPORTED: 50620,
  BUNDLE_FAILED: 50621,
  BUNDLE_TARGET_NOT_INSTALLED: 50622,
  BUNDLE_TARGET_UNSUPPORTED: 50623,
  UNKNOWN_CAPABILITY: 50624,
  BACKEND_SELECTION_REJECTED: 50625,
  NATIVE_DEPENDENCY_CONFLICT: 50626,

  // Profiler Errors (50,800-50,899)
  PROFILER_INVALID_CAPACITY: 50800
} as const

const clientErrorDefinitions: ErrorCodesMap = {
  // Response Validation Errors (50,001-50,199)
  [SDK_CLIENT_ERROR_CODES.INVALID_RESPONSE_TYPE]: {
    name: 'INVALID_RESPONSE_TYPE',
    message: (expected: string) => `Invalid response type received, expected: ${expected}`
  },
  [SDK_CLIENT_ERROR_CODES.INVALID_OPERATION_IN_RESPONSE]: {
    name: 'INVALID_OPERATION_IN_RESPONSE',
    message: 'Invalid operation type in response'
  },
  [SDK_CLIENT_ERROR_CODES.STREAM_ENDED_WITHOUT_RESPONSE]: {
    name: 'STREAM_ENDED_WITHOUT_RESPONSE',
    message: 'Stream ended without receiving final response'
  },
  [SDK_CLIENT_ERROR_CODES.INVALID_AUDIO_CHUNK_TYPE]: {
    name: 'INVALID_AUDIO_CHUNK_TYPE',
    message: 'Invalid audio chunk type received'
  },
  [SDK_CLIENT_ERROR_CODES.INVALID_TOOLS_ARRAY]: {
    name: 'INVALID_TOOLS_ARRAY',
    message: 'Invalid tools array provided'
  },
  [SDK_CLIENT_ERROR_CODES.INVALID_TOOL_SCHEMA]: {
    name: 'INVALID_TOOL_SCHEMA',
    message: (details: string) => `Invalid tool schema: ${details}`
  },
  [SDK_CLIENT_ERROR_CODES.OCR_FAILED]: {
    name: 'OCR_FAILED',
    message: (details?: string) => `OCR operation failed${details ? `: ${details}` : ''}`
  },
  [SDK_CLIENT_ERROR_CODES.MODEL_TYPE_REQUIRED]: {
    name: 'MODEL_TYPE_REQUIRED',
    message:
      'modelType is required: modelSrc is a plain string or lacks an engine/addon descriptor that can be inferred. Pass an explicit canonical modelType (e.g. "llamacpp-completion", "whispercpp-transcription", "nmtcpp-translation", "llamacpp-embedding", "tts-ggml", "ggml-ocr", "parakeet-transcription", "sdcpp-generation") or use a model constant that carries engine metadata.'
  },
  [SDK_CLIENT_ERROR_CODES.MODEL_SRC_TYPE_MISMATCH]: {
    name: 'MODEL_SRC_TYPE_MISMATCH',
    message: (inferred: string, resolved: string) =>
      `modelSrc describes "${inferred}", but modelType resolves to "${resolved}". Omit modelType to infer it automatically, or pass a matching modelType.`
  },
  [SDK_CLIENT_ERROR_CODES.REQUEST_VALIDATION_FAILED]: {
    name: 'REQUEST_VALIDATION_FAILED',
    message: (errors: string) => `Invalid request:\n${errors}`
  },

  // RPC Communication Errors (50,200-50,399)
  [SDK_CLIENT_ERROR_CODES.RPC_NO_HANDLER]: {
    name: 'RPC_NO_HANDLER',
    message: (requestType: string) =>
      `No handler function registered for request type: ${requestType}`
  },
  [SDK_CLIENT_ERROR_CODES.RPC_REQUEST_NOT_SENT]: {
    name: 'RPC_REQUEST_NOT_SENT',
    message: 'Cannot perform operation - request has not been sent yet'
  },
  [SDK_CLIENT_ERROR_CODES.RPC_RESPONSE_STREAM_NOT_CREATED]: {
    name: 'RPC_RESPONSE_STREAM_NOT_CREATED',
    message: 'Cannot perform operation - response stream not created'
  },
  [SDK_CLIENT_ERROR_CODES.RPC_CONNECTION_FAILED]: {
    name: 'RPC_CONNECTION_FAILED',
    message: (details: string) => `RPC connection failed: ${details}`
  },
  [SDK_CLIENT_ERROR_CODES.WORKER_CRASHED]: {
    name: 'WORKER_CRASHED',
    message: (code: string, signal: string) =>
      `Bare worker exited mid-request (code=${code}, signal=${signal}) — in-flight calls were aborted`
  },
  [SDK_CLIENT_ERROR_CODES.WORKER_SHUTDOWN]: {
    name: 'WORKER_SHUTDOWN',
    message: () => `SDK is shutting down — in-flight RPC call aborted`
  },
  [SDK_CLIENT_ERROR_CODES.SESSION_INVALIDATED]: {
    name: 'SESSION_INVALIDATED',
    message: (sessionId: string, reason: string) =>
      `Session "${sessionId}" is no longer usable (${reason}); open a new session`
  },
  [SDK_CLIENT_ERROR_CODES.MODEL_HANDLE_INVALIDATED]: {
    name: 'MODEL_HANDLE_INVALIDATED',
    message: (modelId: string, sessionId: string) =>
      `Model "${modelId}" is no longer loaded: the runtime or session that held it ("${sessionId}") is gone; load it again`
  },
  [SDK_CLIENT_ERROR_CODES.SESSION_CONNECT_UNAVAILABLE]: {
    name: 'SESSION_CONNECT_UNAVAILABLE',
    message: (host: string) =>
      `connectSession() is not available on ${host}; a Bare program connects with connectSession of @qvac/inference, and an iOS or Android app uses openSession()`
  },
  [SDK_CLIENT_ERROR_CODES.WORKER_STARTUP_FAILED]: {
    name: 'WORKER_STARTUP_FAILED',
    message: (details: string) => details
  },

  // Build/Bundle Errors (50,600-50,799)
  [SDK_CLIENT_ERROR_CODES.SDK_NOT_FOUND_IN_NODE_MODULES]: {
    name: 'SDK_NOT_FOUND_IN_NODE_MODULES',
    message:
      'QVAC SDK not found in node_modules. Checked: @qvac/sdk, @tetherto/sdk-mono, @tetherto/sdk-dev'
  },
  [SDK_CLIENT_ERROR_CODES.WORKER_FILE_NOT_FOUND]: {
    name: 'WORKER_FILE_NOT_FOUND',
    message: (workerPath: string) => `Worker file not found at ${workerPath}`
  },

  [SDK_CLIENT_ERROR_CODES.CONFIG_FILE_NOT_FOUND]: {
    name: 'CONFIG_FILE_NOT_FOUND',
    message: (searchPaths: string) =>
      `Config file not found. Searched: ${searchPaths}. Create qvac.config.json, qvac.config.js, or qvac.config.ts in your project root.`
  },
  [SDK_CLIENT_ERROR_CODES.CONFIG_FILE_INVALID]: {
    name: 'CONFIG_FILE_INVALID',
    message: (filePath: string, reason: string) =>
      `Config file at ${filePath} is invalid: ${reason}`
  },
  [SDK_CLIENT_ERROR_CODES.CONFIG_FILE_PARSE_FAILED]: {
    name: 'CONFIG_FILE_PARSE_FAILED',
    message: (filePath: string, error: string) =>
      `Failed to parse config file at ${filePath}: ${error}`
  },
  [SDK_CLIENT_ERROR_CODES.CONFIG_VALIDATION_FAILED]: {
    name: 'CONFIG_VALIDATION_FAILED',
    message: (errors: string) => `Config validation failed: ${errors}`
  },
  [SDK_CLIENT_ERROR_CODES.MULTIPLE_SDK_INSTALLATIONS]: {
    name: 'MULTIPLE_SDK_INSTALLATIONS',
    message: (packages: string) =>
      `Multiple QVAC SDK installations found: ${packages}. Remove all but one to avoid conflicts.`
  },
  [SDK_CLIENT_ERROR_CODES.BUNDLE_VERIFICATION_FAILED]: {
    name: 'BUNDLE_VERIFICATION_FAILED',
    message: (bundlePath: string) =>
      `Native addon verification failed for ${bundlePath}. The cause lists the failing addons and hosts; resolve them before shipping.`
  },
  [SDK_CLIENT_ERROR_CODES.BUNDLE_FAILED]: {
    name: 'BUNDLE_FAILED',
    message: (entryPath: string, reason: string) =>
      `Bundling the worker failed\n\n  Entry file: ${entryPath}\n  Reason: ${reason}`
  },
  [SDK_CLIENT_ERROR_CODES.BARE_PACK_NODE_UNSUPPORTED]: {
    name: 'BARE_PACK_NODE_UNSUPPORTED',
    message: (nodeVersion: string, requiredRange: string) =>
      `Bundling needs Node ${requiredRange}; found Node v${nodeVersion}. Upgrade Node and run the bundle again.`
  },
  [SDK_CLIENT_ERROR_CODES.INVALID_PLUGIN_SPECIFIER]: {
    name: 'INVALID_PLUGIN_SPECIFIER',
    message: (specifiers: string) =>
      `Invalid plugin specifiers (must end with /plugin):\n${specifiers}`
  },
  [SDK_CLIENT_ERROR_CODES.BARE_IMPORTS_MAP_NOT_FOUND]: {
    name: 'BARE_IMPORTS_MAP_NOT_FOUND',
    message: (sdkName: string, expectedPath: string) =>
      `bare-imports.json not found.\n\n  Expected at: ${expectedPath}\n\n  Make sure ${sdkName} is installed in your project.`
  },
  [SDK_CLIENT_ERROR_CODES.HOST_PREBUILDS_INSTALL_REFUSED]: {
    name: 'HOST_PREBUILDS_INSTALL_REFUSED',
    message: (reason: string, dependencies: string) =>
      `Cannot install the addon platform packages automatically: ${reason}.` +
      (dependencies
        ? `\n\n  Add them to the dependencies in package.json, pinned to these exact versions, and reinstall:\n${dependencies}`
        : '')
  },
  [SDK_CLIENT_ERROR_CODES.HOST_PREBUILDS_INSTALL_FAILED]: {
    name: 'HOST_PREBUILDS_INSTALL_FAILED',
    message: (details: string, dependencies: string) =>
      `Installing the addon platform packages failed: ${details}` +
      (dependencies
        ? `\n\n  Fix the error, or add them to the dependencies in package.json, pinned to these exact versions, and reinstall:\n${dependencies}`
        : '')
  },
  [SDK_CLIENT_ERROR_CODES.ADDON_LINK_FAILED]: {
    name: 'ADDON_LINK_FAILED',
    message: (hosts: string, reason: string) =>
      `Linking the native addons failed\n\n  Hosts: ${hosts}\n  Reason: ${reason}`
  },
  [SDK_CLIENT_ERROR_CODES.HOST_PREBUILDS_MISSING]: {
    name: 'HOST_PREBUILDS_MISSING',
    message: (dependencies: string) =>
      "Bundling failed: split addons resolve their native code through `#host-addon`, which needs each host's platform package installed." +
      `\n\n  Add them to the dependencies in package.json, pinned to these exact versions, and reinstall. installMissingPrebuilds does this for phone hosts; npm installs another desktop host's package only with --force:\n${dependencies}`
  },
  [SDK_CLIENT_ERROR_CODES.REACT_NATIVE_BARE_KIT_UNSUPPORTED]: {
    name: 'REACT_NATIVE_BARE_KIT_UNSUPPORTED',
    message: (installedVersion: string, requiredRange: string) =>
      `The react-native worker bundle needs react-native-bare-kit ${requiredRange}; found ${installedVersion}. ` +
      'Upgrade react-native-bare-kit and run the bundle again.'
  },
  [SDK_CLIENT_ERROR_CODES.BUNDLE_TARGET_NOT_INSTALLED]: {
    name: 'BUNDLE_TARGET_NOT_INSTALLED',
    message: (target: string, packageName: string) =>
      `The ${target} target needs ${packageName}, which the project does not have. Install it and run the bundle again.`
  },
  [SDK_CLIENT_ERROR_CODES.BUNDLE_TARGET_UNSUPPORTED]: {
    name: 'BUNDLE_TARGET_UNSUPPORTED',
    message: (
      target: string,
      packageName: string,
      installedVersion: string,
      requiredRange: string
    ) =>
      `The ${target} target needs ${packageName} ${requiredRange}; found ${installedVersion}. ` +
      `Upgrade ${packageName} and run the bundle again.`
  },
  [SDK_CLIENT_ERROR_CODES.UNKNOWN_CAPABILITY]: {
    name: 'UNKNOWN_CAPABILITY',
    message: (unknown: string, known: string) =>
      `No built-in plugin provides ${unknown}. Built-in capability IDs: ${known}`
  },
  [SDK_CLIENT_ERROR_CODES.BACKEND_SELECTION_REJECTED]: {
    name: 'BACKEND_SELECTION_REJECTED',
    message: (reasons: string) => `The backend selection cannot be applied:\n${reasons}`
  },
  [SDK_CLIENT_ERROR_CODES.NATIVE_DEPENDENCY_CONFLICT]: {
    name: 'NATIVE_DEPENDENCY_CONFLICT',
    message: (conflicts: string) =>
      `Native addons that an app holds one copy of differ between workers:\n${conflicts}`
  },

  // Profiler Errors (50,800-50,899)
  [SDK_CLIENT_ERROR_CODES.PROFILER_INVALID_CAPACITY]: {
    name: 'PROFILER_INVALID_CAPACITY',
    message: (minCapacity: number) => `Ring buffer capacity must be at least ${minCapacity}`
  }
}

const clientDefinitionsToRegister: ErrorCodesMap = Object.fromEntries(
  Object.entries(clientErrorDefinitions).filter(([code]) => !isCodeRegistered(Number(code)))
)
addCodes(clientDefinitionsToRegister, { name: 'qvac-sdk-client', version: '1.2.0' })

export { clientErrorDefinitions as SDK_CLIENT_ERROR_DEFINITIONS }
