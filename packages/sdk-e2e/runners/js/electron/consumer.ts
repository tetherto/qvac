import { ImageEmbeddingExecutor } from '../shared/executors/image-embedding-executor.js'
import { InstanceSegmentationExecutor } from '../shared/executors/instance-segmentation-executor.js'
import { SpeakerAwareExecutor } from '../shared/executors/node/speaker-aware-executor.js'
import { DecisionExecutor } from '../shared/executors/decision-executor.js'
import { RerankExecutor } from '../shared/executors/rerank-executor.js'
import { RpcServerExecutor } from '../shared/executors/rpc-server-executor.js'
import * as os from 'node:os'
import mqtt from 'mqtt'
import {
  ConsumerBase,
  createExecutor,
  loadConfig,
  loadTests,
  buildMqttConnectionConfig,
  buildMqttOptions,
  logMqttConnectionSecurity,
  startNodeMemoryPoller,
  type TestDefinition
} from '@qvac/test-suite'
import { createScratchDirectory, createStepBindings } from '../shared/step-bindings.js'
import { macosMajorFromDarwinRelease } from '../shared/utils/host-os-major.js'
import { profiler } from '@qvac/sdk'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { ResourceManager } from '../shared/resource-manager.js'
import { resolveBootstrapDeps, resolveBootstrapModels } from '../shared/bootstrap-deps.js'
import { ModelLoadingExecutor } from '../shared/executors/model-loading-executor.js'
import { CompletionExecutor } from '../shared/executors/completion-executor.js'
import { ToolsExecutor } from '../shared/executors/tools-executor.js'
import { DeferredToolsExecutor } from '../shared/executors/deferred-tools-executor.js'
import { TranslationExecutor } from '../shared/executors/translation-executor.js'
import { TranslationBergamotCacheExecutor } from '../shared/executors/translation-bergamot-cache-executor.js'
import { ShardedModelExecutor } from '../shared/executors/sharded-model-executor.js'
import { HttpEmbeddingExecutor } from '../shared/executors/http-embedding-executor.js'
import { SpeculativeDecodingExecutor } from '../shared/executors/speculative-decoding-executor.js'
import { KvCacheExecutor } from '../shared/executors/kv-cache-executor.js'
import { EmbeddingExecutor } from '../shared/executors/embedding-executor.js'
import { TranscriptionExecutor } from '../shared/executors/node/transcription-executor.js'
import { TranscribeStreamEventsExecutor } from '../shared/executors/node/transcribe-stream-events-executor.js'
import { VectorIndexExecutor } from '../shared/executors/vector-index-executor.js'
import { OcrExecutor } from '../shared/executors/node/ocr-executor.js'
import { ClassificationExecutor } from '../shared/executors/node/classification-executor.js'
import { ConfigReloadExecutor } from '../shared/executors/node/config-reload-executor.js'
import { NodeLoggingExecutor } from '../shared/executors/node/logging-executor.js'
import { RegistryExecutor } from '../shared/executors/registry-executor.js'
import { ModelInfoExecutor } from '../shared/executors/model-info-executor.js'
import { ModelFitExecutor } from '../shared/executors/model-fit-executor.js'
import { WrongModelExecutor } from '../shared/executors/wrong-model-executor.js'
import { ErrorExecutor } from '../shared/executors/error-executor.js'
import { PathTraversalExecutor } from '../shared/executors/path-traversal-executor.js'
import { TtsExecutor } from '../shared/executors/tts-executor.js'
import { ParakeetStreamExecutor } from '../shared/executors/node/parakeet-stream-executor.js'
import { ParakeetExecutor } from '../shared/executors/node/parakeet-executor.js'
import { BciExecutor } from '../shared/executors/node/bci-executor.js'
import { VisionExecutor } from '../shared/executors/node/vision-executor.js'
import { DownloadExecutor } from '../shared/executors/download-executor.js'
import { DownloadResilienceExecutor } from '../shared/executors/node/download-resilience-executor.js'
import { LifecycleExecutor } from '../shared/executors/lifecycle-executor.js'
import { SystemResourcesExecutor } from '../shared/executors/system-resources-executor.js'
import { ConfigExecutor } from '../shared/executors/config-executor.js'
import { BatchCompletionExecutor } from '../shared/executors/batch-completion-executor.js'
import { NodeCancellationExecutor } from '../shared/executors/node/cancellation-executor.js'
import { SessionExecutor } from '../shared/executors/session-executor.js'
import { NodeSharedRuntimeExecutor } from '../shared/executors/node/shared-runtime-executor.js'
import { WorkerCrashExecutor } from '../shared/executors/node/worker-crash-executor.js'
import { PluginExecutor } from '../shared/executors/plugin-executor.js'
import { SnapStorageExecutor } from '../shared/executors/node/snap-storage-executor.js'
import { runSnapRefreshProbe as executeSnapRefreshProbe } from './snap-refresh-probe.js'

import * as MODEL_CONSTANTS from '@qvac/sdk'
import { RESOURCE_TABLE } from '../../../catalog/resource-table.js'
import { applyResourceTable } from '../../../catalog/resource-table-types.js'
import { policyFor } from '../../../catalog/platform-policy.js'

/** Where the shared table's `$asset` placeholders point on this platform. */
function resolveTableAsset(kind: string, file: string): string {
  return path.resolve(process.cwd(), `assets/${kind}`, file)
}

// Download plan and unload settling come from the shared platform policy, not from a literal here
// -- see catalog/platform-policy.ts.
const resources = new ResourceManager(policyFor('electron'))

// One table, shared with every other client, applied here. The runner owns the label this leg
// registers with and publishes it, so the table and the skip decisions cannot disagree. Without
// it -- a framework older than the runner change -- both fall back to the bare family.
applyResourceTable(
  RESOURCE_TABLE,
  process.env['QVAC_TEST_PLATFORM'] ?? 'electron',
  (dep, definition) => resources.define(dep, definition as never),
  {
    const: (name) => (MODEL_CONSTANTS as Record<string, unknown>)[name],
    asset: (kind, file) => resolveTableAsset(kind, file)
  }
)

function readJsonConfig(configPath: string) {
  return JSON.parse(fs.readFileSync(configPath, 'utf8')) as Record<string, unknown>
}

function resolveElectronRuntimeDir() {
  const snapCommon = process.env['SNAP_USER_COMMON']
  return snapCommon ? path.join(snapCommon, 'qvac-test-runtime') : process.cwd()
}

function resolveBatchMediaPath(inputPath: string) {
  const fileName = inputPath.split('/').pop()
  if (!fileName) return inputPath
  return path.resolve(process.cwd(), 'assets/images', fileName)
}

function ensureElectronE2EConfig() {
  const configDir = process.cwd()
  const runtimeDir = resolveElectronRuntimeDir()
  const electronFixturePath = path.resolve(configDir, 'fixtures/qvac.config.electron.json')
  const e2eFixturePath = path.resolve(configDir, 'fixtures/qvac.config.e2e.json')
  const existingPath = process.env['QVAC_CONFIG_PATH']
  const electronFixtureConfig = readJsonConfig(electronFixturePath)
  const e2eFixtureConfig = readJsonConfig(e2eFixturePath)
  const existingConfig =
    existingPath && fs.existsSync(existingPath) ? readJsonConfig(existingPath) : {}
  const mergedConfig = {
    ...electronFixtureConfig,
    ...e2eFixtureConfig,
    ...existingConfig
  }
  fs.mkdirSync(runtimeDir, { recursive: true })
  const generatedPath = path.resolve(runtimeDir, 'qvac.config.e2e.generated.json')

  fs.writeFileSync(generatedPath, `${JSON.stringify(mergedConfig, null, 2)}\n`)
  process.env['QVAC_CONFIG_PATH'] = generatedPath

  if (existingPath) {
    console.log(
      `📦 Electron e2e config merged ${electronFixturePath}, ${e2eFixturePath}, and ${existingPath}; using ${generatedPath}`
    )
  } else {
    console.log(`📦 Electron e2e config set to ${generatedPath}`)
  }
}

export async function bootstrap(filteredTests?: TestDefinition[]) {
  ensureElectronE2EConfig()

  const allowedDeps = resolveBootstrapDeps(filteredTests)
  await resources.downloadAllOnce(console.log, {
    allowedDeps,
    // Standalone bootstrap only
    onlyModels: filteredTests ? undefined : resolveBootstrapModels()
  })
}

export async function runSnapRefreshProbe() {
  await executeSnapRefreshProbe(ensureElectronE2EConfig)
}

// Registered unconditionally: the catalog declares the snap-storage tests skipped everywhere but
// the Snap leg, and the consumer decides that before it dispatches to any executor, so this never
// runs outside Snap.
const snapStorageHandler = new SnapStorageExecutor()

const stepBindings = createStepBindings(resources)

export const executor = createExecutor({
  handlers: [
    new ImageEmbeddingExecutor(resources),
    new InstanceSegmentationExecutor(resources, (file) =>
      fs.promises.readFile(resolveTableAsset('images', file))
    ),
    new SpeakerAwareExecutor(resources),
    new DecisionExecutor(resources),
    new RerankExecutor(resources),
    snapStorageHandler,
    // What Electron excludes -- resource-heavy suites, and anything that asserts on worker
    // processes outside the packaged app lifecycle -- is declared in the catalog now; see
    // catalog/platform-skips.ts.
    new ModelLoadingExecutor(resources),
    new BatchCompletionExecutor(resources, {
      resolveMediaPath: resolveBatchMediaPath
    }),
    new CompletionExecutor(resources),
    new TranscriptionExecutor(resources),
    new TranscribeStreamEventsExecutor(resources),
    new EmbeddingExecutor(resources),
    new VectorIndexExecutor(resources, createScratchDirectory),
    new ModelInfoExecutor(resources),
    new ModelFitExecutor(
      resources,
      false,
      process.platform,
      process.platform === 'darwin' ? macosMajorFromDarwinRelease(os.release()) : undefined
    ),
    new WrongModelExecutor(resources),
    new ErrorExecutor(resources),
    new PathTraversalExecutor(),
    new ToolsExecutor(resources),
    new DeferredToolsExecutor(resources),

    // Must precede TranslationExecutor — patterns overlap, dispatch is first-match-wins.
    new TranslationBergamotCacheExecutor(),
    new TranslationExecutor(resources),
    new ShardedModelExecutor(resources),
    new OcrExecutor(resources),
    new ClassificationExecutor(resources),
    new TtsExecutor(resources),
    new ConfigReloadExecutor(resources),
    new NodeLoggingExecutor(resources),
    new RegistryExecutor(resources),
    new HttpEmbeddingExecutor(resources),
    new SpeculativeDecodingExecutor(resources),
    new KvCacheExecutor(resources),
    new ParakeetStreamExecutor(resources),
    new ParakeetExecutor(resources),
    new BciExecutor(resources),
    new VisionExecutor(resources),
    // Must precede DownloadExecutor — its /^download-/ pattern also matches
    // download-resilience-*, and dispatch is first-match-wins.
    new DownloadResilienceExecutor(),
    new DownloadExecutor(),
    new LifecycleExecutor(resources),
    new RpcServerExecutor(),
    new SystemResourcesExecutor(),
    new ConfigExecutor(),
    new NodeCancellationExecutor(resources),
    new SessionExecutor(resources),
    new NodeSharedRuntimeExecutor(resources),
    new WorkerCrashExecutor(resources),
    new PluginExecutor(resources)
  ],
  profiling: {
    init: () => profiler.enable({ mode: 'summary', includeServerBreakdown: true }),
    exportData: () => profiler.exportJSON()
  }
})

// A definition carrying `steps` is run by the shared interpreter instead of the executor above.
executor.stepBindings = stepBindings

export async function startElectronConsumer() {
  const runId = process.env['QVAC_TEST_RUN_ID']
  const configDir = process.env['QVAC_TEST_CONFIG_DIR']
  const platform = process.env['QVAC_TEST_PLATFORM'] ?? 'electron'
  const mqttBrokerOverride = process.env['QVAC_TEST_MQTT_BROKER']

  if (!runId) {
    throw new Error('QVAC_TEST_RUN_ID is required')
  }
  if (!configDir) {
    throw new Error('QVAC_TEST_CONFIG_DIR is required')
  }

  const config = await loadConfig(configDir)
  const testDefinitions = await loadTests(config, configDir)
  const mqttConfig = buildMqttConnectionConfig(config)
  if (mqttBrokerOverride) {
    mqttConfig.brokerUrl = mqttBrokerOverride
  }

  const consumerId = `consumer-${platform}-${os.hostname()}-${Date.now()}`
  const mqttOptions = buildMqttOptions(mqttConfig, configDir)
  mqttOptions.clientId = consumerId
  mqttOptions.clean = false
  mqttOptions.manualConnect = true
  logMqttConnectionSecurity(mqttConfig.brokerUrl, mqttOptions)
  const client = mqtt.connect(mqttConfig.brokerUrl, mqttOptions)

  if (executor.initProfiling) {
    executor.initProfiling()
    console.log('📈 Profiling enabled')
  }

  const memoryPoller = startNodeMemoryPoller({ client, runId, consumerId, platform })
  if (memoryPoller) {
    console.log('📈 Memory poller enabled (publishing rss to qvac/app-memory)')
  }

  const consumer = new ConsumerBase(
    client,
    consumerId,
    platform,
    runId,
    executor,
    {
      log: (msg) => console.log(msg),
      onBootstrap: bootstrap,
      updateStats: () => {},
      onShutdown: () => memoryPoller?.stop()
    },
    testDefinitions
  )

  consumer.setupMqttHandlers()
  client.connect()

  const shutdown = () => {
    memoryPoller?.stop()
    consumer.forceShutdown()
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}
