import fs from 'node:fs'
import path from 'node:path'
import { loadConfig } from '@/config'

/**
 * The appName the SDK worker will run under, from the config it reads: the file
 * `QVAC_CONFIG_PATH` names when it exists, otherwise the one serve loaded. `undefined`
 * when that config sets none, and the worker falls back to `QVAC_APP_NAME`.
 */
export async function workerAppName(
  serveConfig: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env
): Promise<string | undefined> {
  let config = serveConfig
  const configPath = env['QVAC_CONFIG_PATH']
  if (configPath && fs.existsSync(path.resolve(configPath))) {
    try {
      config = (await loadConfig(path.resolve(configPath))) as Record<string, unknown>
    } catch {
      // The worker fails on the same file and reports it; serve keeps its own view.
    }
  }
  return typeof config['appName'] === 'string' ? config['appName'] : undefined
}
