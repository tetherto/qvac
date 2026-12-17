import fs from 'bare-fs'
import path from 'bare-path'
import os from 'bare-os'
import { getQvacPath } from '@/utils/qvac-paths'
import {
  CacheDirNotAbsoluteError,
  CacheDirNotWritableError,
  ConfigAlreadySetError
} from '@/errors/index'
import type { QvacConfig, RuntimeContext, CanonicalModelType } from '@/schemas/index'
import { getEngineLogger, setGlobalConsoleOutput, setGlobalLogLevel } from '@/logging/index'

export {
  CANONICAL_TO_ALIAS,
  MODEL_CONFIG_SCHEMAS,
  BUILTIN_DEVICE_PATTERNS,
  matchesPattern,
  findAllMatchingPatterns,
  getDefaultsFromPattern,
  resolveModelConfigWithContext
} from '@/runtime/model-config-utils'

import {
  BUILTIN_DEVICE_PATTERNS,
  resolveModelConfigWithContext
} from '@/runtime/model-config-utils'

const logger = getEngineLogger()

// ============================================
// Global configuration
// ============================================

const configRegistry: QvacConfig = {
  cacheDirectory: undefined,
  appName: undefined,
  swarmRelays: undefined,
  loggerLevel: undefined,
  loggerConsoleOutput: undefined,
  httpDownloadConcurrency: undefined,
  requireHttpChecksum: undefined,
  requireSecureTransport: undefined,
  modelFitPolicy: undefined,
  registryDownloadMaxRetries: undefined,
  registryStreamTimeoutMs: undefined,
  fitStubBudgetMs: undefined,
  deviceDefaults: undefined
}

let configIsSet = false

/**
 * Sets the QVAC configuration. This can only be called ONCE during initialization.
 * After the first call, the config becomes immutable and any subsequent calls will throw.
 *
 * @param config - The configuration to set
 * @throws {ConfigAlreadySetError} If config has already been set
 * @throws {CacheDirNotAbsoluteError} If cacheDirectory is not an absolute path
 * @throws {CacheDirNotWritableError} If cacheDirectory is not writable
 */
export function setConfig(config: QvacConfig) {
  // Enforce immutability - config can only be set once
  if (configIsSet) {
    throw new ConfigAlreadySetError()
  }

  if (config.cacheDirectory !== undefined && config.cacheDirectory !== null) {
    if (!path.isAbsolute(config.cacheDirectory)) {
      throw new CacheDirNotAbsoluteError()
    }

    try {
      fs.mkdirSync(config.cacheDirectory, { recursive: true })

      // Unique per process: processes starting together share the folder.
      const testFile = path.join(config.cacheDirectory, `.qvac-test-${os.pid()}-${Date.now()}`)
      fs.writeFileSync(testFile, 'test')
      fs.unlinkSync(testFile)
    } catch (error) {
      throw new CacheDirNotWritableError(
        config.cacheDirectory,
        error instanceof Error ? error.message : String(error),
        error
      )
    }

    configRegistry.cacheDirectory = config.cacheDirectory
    logger.info(`✅ Cache directory set to: ${config.cacheDirectory}`)
  }

  if (config.appName !== undefined && config.appName !== null) {
    configRegistry.appName = config.appName
    logger.info(`✅ App name set to: ${config.appName}`)
  }

  if (config.swarmRelays !== undefined && config.swarmRelays !== null) {
    configRegistry.swarmRelays = config.swarmRelays
    logger.info(`✅ Swarm relays configured: ${config.swarmRelays.length} relay(s)`)
  }

  if (config.loggerLevel !== undefined && config.loggerLevel !== null) {
    configRegistry.loggerLevel = config.loggerLevel
    setGlobalLogLevel(config.loggerLevel)
    logger.info(`Log level set to: ${config.loggerLevel}`)
  }

  if (config.loggerConsoleOutput !== undefined && config.loggerConsoleOutput !== null) {
    configRegistry.loggerConsoleOutput = config.loggerConsoleOutput
    setGlobalConsoleOutput(config.loggerConsoleOutput)
    logger.info(`Console output ${config.loggerConsoleOutput ? 'enabled' : 'disabled'}`)
  }

  if (config.httpDownloadConcurrency !== undefined && config.httpDownloadConcurrency !== null) {
    configRegistry.httpDownloadConcurrency = config.httpDownloadConcurrency
    logger.info(`HTTP download concurrency set to: ${config.httpDownloadConcurrency}`)
  }

  if (config.requireHttpChecksum !== undefined && config.requireHttpChecksum !== null) {
    configRegistry.requireHttpChecksum = config.requireHttpChecksum
    logger.info(`Require HTTP checksum: ${config.requireHttpChecksum}`)
  }

  if (config.requireSecureTransport !== undefined && config.requireSecureTransport !== null) {
    configRegistry.requireSecureTransport = config.requireSecureTransport
    logger.info(`Require secure transport: ${config.requireSecureTransport}`)
  }

  if (config.modelFitPolicy !== undefined && config.modelFitPolicy !== null) {
    configRegistry.modelFitPolicy = config.modelFitPolicy
    logger.info(`Model fit policy: ${config.modelFitPolicy}`)
  }

  if (
    config.registryDownloadMaxRetries !== undefined &&
    config.registryDownloadMaxRetries !== null
  ) {
    configRegistry.registryDownloadMaxRetries = config.registryDownloadMaxRetries
    logger.info(`✅ Registry download max retries set to: ${config.registryDownloadMaxRetries}`)
  }

  if (config.registryStreamTimeoutMs !== undefined && config.registryStreamTimeoutMs !== null) {
    configRegistry.registryStreamTimeoutMs = config.registryStreamTimeoutMs
    logger.info(`✅ Registry stream timeout set to: ${config.registryStreamTimeoutMs}ms`)
  }

  if (config.fitStubBudgetMs !== undefined && config.fitStubBudgetMs !== null) {
    configRegistry.fitStubBudgetMs = config.fitStubBudgetMs
    logger.info(`✅ Fit stub budget set to: ${config.fitStubBudgetMs}ms`)
  }

  if (config.deviceDefaults !== undefined && config.deviceDefaults !== null) {
    configRegistry.deviceDefaults = config.deviceDefaults
    logger.info(`✅ Device defaults configured: ${config.deviceDefaults.length} pattern(s)`)
  }

  if (config.seeding !== undefined && config.seeding !== null) {
    configRegistry.seeding = config.seeding
    logger.info(`Seeding ${config.seeding.enabled === false ? 'disabled' : 'enabled'}`)
  }

  if (config.deadlines !== undefined && config.deadlines !== null) {
    configRegistry.deadlines = config.deadlines
    logger.info('✅ Request deadlines configured')
  }

  // Mark config as set - now it's immutable
  configIsSet = true
}

export function getConfig(): QvacConfig {
  return { ...configRegistry }
}

/**
 * Whether config has been set (injected by a host or resolved from disk). A host
 * that pushes config uses this to keep `initializeConfig` from resolving again —
 * a second `setConfig` would throw {@link ConfigAlreadySetError}.
 */
export function isConfigSet(): boolean {
  return configIsSet
}

function getDefaultCacheDir() {
  return getQvacPath('models')
}

export function getConfiguredCacheDir(): string {
  return configRegistry.cacheDirectory || getDefaultCacheDir()
}

// ============================================
// Runtime context
// ============================================

let context: RuntimeContext = {}
let isSet = false

export function setRuntimeContext(ctx: RuntimeContext) {
  if (isSet) return
  context = ctx
  isSet = true
}

export function getRuntimeContext(): RuntimeContext {
  return context
}

export function isMobile(): boolean {
  return context.runtime === 'react-native'
}

export function isAndroid(): boolean {
  return context.platform === 'android'
}

export function isIOS(): boolean {
  return context.platform === 'ios'
}

// ============================================
// Model config resolution
// ============================================

export function resolveModelConfig<T>(
  modelType: CanonicalModelType,
  userInput: Record<string, unknown>
): T {
  const ctx = getRuntimeContext()
  const userPatterns = getConfig().deviceDefaults ?? []

  return resolveModelConfigWithContext<T>(
    modelType,
    userInput,
    ctx,
    userPatterns,
    BUILTIN_DEVICE_PATTERNS,
    (log) => {
      if (log.appliedPatterns.length > 0) {
        logger.debug(`[device-defaults] ${modelType}: applied [${log.appliedPatterns.join(' → ')}]`)
      }
    }
  )
}
