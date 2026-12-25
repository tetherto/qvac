import type { AddressInfo } from 'node:net'
import path from 'node:path'
import type { FastifyInstance } from 'fastify'
import closeWithGrace from 'close-with-grace'

import { createLogger } from '@/logger'
import type { Logger } from '@/logger'
import { findConfigFile, loadConfig } from '@/config'
import { workerAppName, workerHomeDirectory } from '@/serve/lib/worker-app-name'
import { parseServeConfig, unknownServeKeys } from '@/serve/core/config'
import { setHuggingFaceToken } from '@qvac/sdk'
import { resolveServeApiKey } from '@/serve/core/api-key'
import { hfTokenBeforeLoad, resolveServeHfToken } from '@/serve/core/hf-token'
import {
  checkAdminExposure,
  checkNetworkExposure,
  ServeOptionsError,
  validateServeStartup
} from '@/serve/core/startup'
import { createModelRegistry } from '@/serve/core/model-registry'
import { createEphemeralFilesStore } from '@/serve/core/stores/ephemeral-files'
import {
  createLoadManager,
  defaultLoadFn,
  shareKvCacheByDefault,
  type LoadModelFn
} from '@/serve/core/load-manager'
import { preloadModels, shouldRefuseStart } from '@/serve/core/lifecycle'
import { createSdkWarnings } from '@/serve/core/sdk-warnings'
import type { QvacContext } from '@/serve/core/context'
import { createCoreServer } from '@/serve/core/server'
import { writeReadySignal } from '@/serve/core/ready-signal'
import {
  extensionBanners,
  extensionSummary,
  mountExtensions,
  setupExtensions,
  type ServeExtension
} from '@/serve/core/extensions'
import { EXTENSIONS, resolveExtensions } from '@/serve/extensions'

export interface StartServerOptions {
  projectRoot: string
  config?: string | undefined
  port: number
  host: string
  model?: string[] | undefined
  apiKey?: string | undefined
  /** Path to a file holding the bearer key, so it stays out of the process argv. */
  apiKeyFile?: string | undefined
  /** Path to a file holding the Hugging Face access token; `HF_TOKEN` is read when unset. */
  hfTokenFile?: string | undefined
  allowUnauthenticated?: boolean | undefined
  cors?: boolean | undefined
  corsOrigins?: string[] | undefined
  /** Hostnames accepted in the Host header beyond loopback, IP literals and the bind host. */
  allowedHosts?: string[] | undefined
  /** Accept any Host header, turning off the DNS-rebinding check. */
  allowAnyHost?: boolean | undefined
  /** Allow the admin-only routes: runtime suspend and resume, fine-tuning jobs. */
  enableAdmin?: boolean | undefined
  publicBaseUrl?: string | undefined
  verbose?: boolean | undefined
  /** Silence the logger entirely. Useful when capturing the OpenAPI spec or
   * when other tooling consumes stdout. */
  quiet?: boolean | undefined
  docs?: boolean | undefined
  lazyLoad?: boolean | undefined
  loadConcurrency?: number | undefined
  loadTimeoutMs?: number | null | undefined
  cancelLoadOnDisconnect?: boolean | undefined
  /** Extension names to mount. Defaults to every registered extension. */
  extensions?: string[] | undefined
  /** Per-extension options, keyed by extension name, passed to its `setup`. */
  extensionOptions?: Record<string, unknown> | undefined
  loadModelOverride?: QvacContext['loadModelOverride']
  /** Inherited descriptor that receives the bound port once the server listens. */
  readyFd?: number | undefined
}

export async function buildServer(options: StartServerOptions): Promise<FastifyInstance> {
  return (await buildServerParts(options)).app
}

async function buildServerParts(
  options: StartServerOptions
): Promise<{ app: FastifyInstance; extensions: ServeExtension[] }> {
  const logger = createLogger(options.quiet ? 'silent' : options.verbose ? 'debug' : 'info')
  const extensions = resolveExtensions(options.extensions)

  const configPath = findConfigFile(options.projectRoot, options.config)
  const rawConfig = configPath ? ((await loadConfig(configPath)) as Record<string, unknown>) : {}
  const typedConfig = rawConfig as Parameters<typeof parseServeConfig>[0]
  // The SDK worker takes its config's appName and homeDirectory first; the KV
  // cache sweeper and the default vector store folder follow them.
  const appName = await workerAppName(rawConfig)
  const homeDirectory = await workerHomeDirectory(rawConfig)
  // Checked as the SDK client checks it, before anything starts: the KV cache
  // sweeper and the default vector store folder would otherwise take a
  // relative or ~ value against serve's working folder.
  if (homeDirectory !== undefined && !path.isAbsolute(homeDirectory)) {
    throw new ServeOptionsError(
      'homeDirectory',
      `homeDirectory must be an absolute path, got "${homeDirectory}"`
    )
  }
  if (appName !== undefined) process.env['QVAC_APP_NAME'] = appName
  if (homeDirectory !== undefined) process.env['QVAC_HOME_DIR'] = homeDirectory
  // Every registered extension validates its own `serve.<name>` block, whether
  // or not it is mounted.
  const serveConfig = parseServeConfig(typedConfig, options, EXTENSIONS)
  for (const key of unknownServeKeys(typedConfig, EXTENSIONS)) {
    logger.warn(`Ignoring unknown config key: serve.${key}`)
  }
  validateServeStartup(serveConfig.cors.origins, options)
  const { apiKey, warning: apiKeyWarning } = resolveServeApiKey(options)
  if (apiKeyWarning !== undefined) logger.warn(apiKeyWarning)
  const { token: hfToken, warning: hfTokenWarning } = resolveServeHfToken(options)
  if (hfTokenWarning !== undefined) logger.warn(hfTokenWarning)
  // Emitted here, while options resolve, so an operator sees it before the
  // socket opens rather than after a preload that can run for minutes.
  const exposureWarning = checkNetworkExposure({ ...options, apiKey })
  if (exposureWarning !== undefined) logger.warn(exposureWarning)
  checkAdminExposure({ host: options.host, apiKey, enableAdmin: serveConfig.enableAdmin })
  const registry = createModelRegistry()

  // The load fn resolves the override lazily via this ref, so the manager can be
  // built before the context (loadManager is a real required field, no placeholder)
  // while tests can still swap the override post-build through the accessor below.
  const overrideRef: { current: QvacContext['loadModelOverride'] } = {
    current: options.loadModelOverride
  }
  const sdkWarnings = createSdkWarnings(logger)
  const loadWithSdkWarnings: LoadModelFn = (opts) => {
    sdkWarnings.ensure()
    return defaultLoadFn(opts)
  }
  const beforeLoad = hfTokenBeforeLoad(hfToken, setHuggingFaceToken)
  const loadManager = createLoadManager(
    registry,
    logger,
    {
      concurrency: serveConfig.load.concurrency,
      timeoutMs: serveConfig.load.timeoutMs,
      shareKvCacheAcrossKeys: shareKvCacheByDefault(options.host, apiKey),
      ...(beforeLoad !== undefined && { beforeLoad })
    },
    () => overrideRef.current ?? loadWithSdkWarnings
  )

  const qvacContext: QvacContext = {
    registry,
    serveConfig,
    loadManager,
    logger,
    files: createEphemeralFilesStore(undefined, {
      onEvict: (id, reason) => {
        logger.warn(`ephemeral file evicted id=${id} reason=${reason}`)
      }
    }),
    extensions: {},
    runtime: { state: 'active', pending: 0, epoch: 0 },
    get loadModelOverride() {
      return overrideRef.current
    },
    set loadModelOverride(fn) {
      overrideRef.current = fn
    }
  }

  await setupExtensions(qvacContext, extensions, options.extensionOptions ?? {})

  const app = await createCoreServer(qvacContext, {
    host: options.host,
    port: options.port,
    apiKey,
    docs: options.docs,
    corsOrigins: serveConfig.cors.origins,
    allowedHosts: serveConfig.allowedHosts,
    publicBaseUrl: serveConfig.publicBaseUrl,
    extensions
  })
  app.addHook('preClose', (done) => {
    sdkWarnings.stop()
    done()
  })

  await mountExtensions(app, extensions)

  return { app, extensions }
}

export async function startServer(options: StartServerOptions): Promise<FastifyInstance> {
  const { app, extensions } = await buildServerParts(options)

  // Resolve plugin registrations (decorators, route table) but DON'T listen
  // yet — that way the imperative preload below can use `app.qvac` while
  // keeping the port closed until models are ready, matching the pre-Fastify
  // semantics that the e2e suite depends on.
  await app.ready()
  const preload = await preloadModels(
    app.qvac.serveConfig,
    app.qvac.registry,
    app.qvac.logger,
    app.qvac.loadManager
  )
  if (shouldRefuseStart(app.qvac.serveConfig.load, preload)) {
    await app.close().catch(() => {})
    throw new Error(`All ${preload.attempted} preload model(s) failed to load; refusing to start.`)
  }
  for (const banner of extensionBanners(app.qvac, extensions)) {
    app.qvac.logger.warn(banner)
  }
  if (app.qvac.serveConfig.enableAdmin) {
    app.qvac.logger.warn(
      'admin endpoints enabled: any client that passes auth can suspend and resume the runtime and run fine-tuning jobs'
    )
  }

  closeWithGrace({ delay: 10_000 }, async ({ signal }) => {
    app.log.info?.({ signal }, 'shutdown signal received')
    await app.close()
  })

  await app.listen({ port: options.port, host: options.host })
  const { port } = app.server.address() as AddressInfo
  app.qvac.logger.info(`QVAC API server listening on http://${options.host}:${port}`)
  if (options.readyFd !== undefined) {
    writeReadySignal(options.readyFd, { port, pid: process.pid })
  }
  app.qvac.logger.info(extensionSummary(extensions))
  logStartupSummary(app, app.qvac.logger)
  return app
}

function logStartupSummary(app: FastifyInstance, logger: Logger): void {
  logger.info('')
  logger.info('Endpoints:')
  const routes = app
    .printRoutes({ commonPrefix: false })
    .split('\n')
    .filter((l) => l.trim().length > 0)
  for (const line of routes) {
    logger.info(`  ${line}`)
  }
  logger.info('')
}
