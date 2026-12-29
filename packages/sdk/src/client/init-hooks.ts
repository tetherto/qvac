import type { ProcessExit, QvacConfig, RuntimeContext } from '@qvac/inference/surface'
import { getClientLogger, setGlobalLogLevel, setGlobalConsoleOutput } from '@/logging'
import { SetConfigFailedError } from '@/utils/errors-client'
import { setRecoveryMode } from '@/client/recovery'

const logger = getClientLogger()

type ResolveConfigFn = () => Promise<QvacConfig | undefined>

// Minimal RPC interface for config initialization
// Using loose types to avoid Buffer type conflicts between Node/Bare runtimes
interface RPCClient {
  request(command: number): any
}

function applyClientLoggerSettings(config: QvacConfig) {
  if (config.loggerLevel !== undefined) {
    setGlobalLogLevel(config.loggerLevel)
  }
  if (config.loggerConsoleOutput !== undefined) {
    setGlobalConsoleOutput(config.loggerConsoleOutput)
  }
}

async function sendInitMessage(
  rpc: RPCClient,
  config: QvacConfig | undefined,
  runtimeContext: RuntimeContext,
  homeDir: string,
  processExits: readonly ProcessExit[]
): Promise<number | undefined> {
  const initMessage = {
    type: '__init_config',
    config,
    runtimeContext,
    homeDir,
    ...(processExits.length > 0 && { processExits })
  }

  const req = rpc.request(1)
  req.send(JSON.stringify(initMessage), 'utf8')
  const response = await req.reply('utf8')
  const parsed = JSON.parse(response.toString()) as {
    success: boolean
    error?: string
    pid?: number
  }

  if (!parsed.success) {
    throw new SetConfigFailedError(parsed.error ?? 'Unknown error')
  }
  return parsed.pid
}

/**
 * Sends the worker its first message: config, runtime context and the folder
 * that holds `.qvac`. Config is loaded once and becomes immutable on the
 * worker side.
 *
 * @param rpc - The RPC client instance
 * @param resolveConfig - Runtime-specific config resolver function
 * @param runtimeContext - Runtime context (platform, device info)
 * @param homeDir - Folder the worker keeps `.qvac` in
 * @param processExits - Ends of earlier worker processes whose cause the host knows
 * @returns The worker's process id, to name it by in a later `processExits`
 */
export async function initializeConfig(
  rpc: RPCClient,
  resolveConfig: ResolveConfigFn,
  runtimeContext: RuntimeContext,
  homeDir: string,
  processExits: readonly ProcessExit[] = []
): Promise<number | undefined> {
  const config = await resolveConfig()
  setRecoveryMode(config?.recovery)

  if (config) {
    applyClientLoggerSettings(config)
    logger.info('📦 Initializing SDK config')
  }

  logger.info('📱 Runtime context:', runtimeContext)

  try {
    const pid = await sendInitMessage(rpc, config, runtimeContext, homeDir, processExits)
    logger.info('✅ Initialization complete')
    return pid
  } catch (error) {
    logger.error('❌ Initialization failed:', error)
    throw error
  }
}

/**
 * Legacy function for backward compatibility
 * @deprecated Use initializeConfig instead
 */
export function replayConfigIfCached() {
  logger.warn(
    '⚠️ replayConfigIfCached is deprecated and has no effect. Config is now loaded from file during initialization.'
  )
}
