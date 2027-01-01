import fs from 'node:fs'
import path from 'node:path'
import { loadConfig } from '@/config'

/**
 * The config the SDK worker reads: the file `QVAC_CONFIG_PATH` names when it
 * exists, otherwise the one serve loaded.
 */
async function workerConfig(
  serveConfig: Record<string, unknown>,
  env: NodeJS.ProcessEnv
): Promise<Record<string, unknown>> {
  const configPath = env['QVAC_CONFIG_PATH']
  if (configPath && fs.existsSync(path.resolve(configPath))) {
    try {
      return (await loadConfig(path.resolve(configPath))) as Record<string, unknown>
    } catch {
      // The worker fails on the same file and reports it; serve keeps its own view.
    }
  }
  return serveConfig
}

/**
 * The appName the SDK worker will run under, from the config it reads.
 * `undefined` when that config sets none, and the worker falls back to `QVAC_APP_NAME`.
 */
export async function workerAppName(
  serveConfig: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env
): Promise<string | undefined> {
  const config = await workerConfig(serveConfig, env)
  return typeof config['appName'] === 'string' ? config['appName'] : undefined
}

/**
 * The homeDirectory the SDK worker will keep `.qvac` in, from the config it reads.
 * `undefined` when that config sets none, and the worker falls back to `QVAC_HOME_DIR`.
 */
export async function workerHomeDirectory(
  serveConfig: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env
): Promise<string | undefined> {
  const config = await workerConfig(serveConfig, env)
  return typeof config['homeDirectory'] === 'string' ? config['homeDirectory'] : undefined
}
