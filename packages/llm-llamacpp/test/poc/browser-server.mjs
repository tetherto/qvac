import { once } from 'node:events'
import { createReadStream, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    variant: { type: 'string', default: 'wasm32' },
    batch: { type: 'boolean', default: false },
    'large-heap': { type: 'boolean', default: false },
    'nvidia-f16': { type: 'boolean', default: false },
    'adapter-luid': { type: 'string' },
    projector: { type: 'string' },
    'build-worker': { type: 'string' },
    worker: { type: 'string' },
    fit: { type: 'string' },
    'fit-budget-mib': { type: 'string', default: '840' },
    training: { type: 'string' },
    'image-cache': { type: 'boolean', default: false },
    'read-engine': { type: 'string' },
    'read-worker': { type: 'string' },
    generation: { type: 'boolean', default: false },
    'spec-n-short': { type: 'boolean', default: false }
  }
})
const [prebuildDirectory, modelPath, device = 'cpu'] = positionals
const { variant } = values
const batch = values.batch
const largeHeap = values['large-heap']
const nvidia = values['nvidia-f16']
const adapterLuid = values['adapter-luid']
const projector = values.projector
const fitSuite = values.fit
const fitBudgetMib = Number(values['fit-budget-mib'])
const imageCache = values['image-cache']
const trainingSuite = values.training
const generationSuite = values.generation
const specNShort = values['spec-n-short']

async function bundleWorker() {
  const { build } = await import('esbuild')
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL('./browser-server-worker.js', import.meta.url))],
    write: false,
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: 'es2022',
    plugins: [
      {
        name: 'browser-test-engine',
        setup(builder) {
          builder.onResolve({ filter: /prebuilds\/web\/llm-llamacpp(-64)?\.mjs$/ }, (args) => ({
            path: `/engine/${args.path.split('/').pop()}`,
            external: true
          }))
        }
      }
    ]
  })
  return outputFiles[0].text
}

if (values['build-worker']) {
  writeFileSync(values['build-worker'], await bundleWorker())
  process.exit(0)
}

if (
  !prebuildDirectory ||
  !modelPath ||
  positionals.length > 3 ||
  !['cpu', 'gpu'].includes(device) ||
  !['wasm32', 'memory64'].includes(variant) ||
  (largeHeap && (variant !== 'memory64' || device !== 'cpu' || projector || batch)) ||
  (imageCache && (!projector || batch || largeHeap)) ||
  (!imageCache && (values['read-engine'] || values['read-worker'])) ||
  (fitSuite &&
    (!['assess', 'load'].includes(fitSuite) ||
      device !== 'gpu' ||
      batch ||
      imageCache ||
      largeHeap)) ||
  (trainingSuite &&
    (!['complete', 'pause-resume'].includes(trainingSuite) ||
      batch ||
      imageCache ||
      largeHeap ||
      projector ||
      fitSuite)) ||
  (fitSuite === 'load' &&
    (!Number.isSafeInteger(fitBudgetMib) || fitBudgetMib <= 0 || projector)) ||
  ((generationSuite || specNShort) &&
    (batch || imageCache || largeHeap || fitSuite || trainingSuite)) ||
  (generationSuite && (specNShort || projector)) ||
  (specNShort && !projector) ||
  (nvidia && device !== 'gpu') ||
  (adapterLuid && (!nvidia || process.platform !== 'win32' || !/^-?\d+,\d+$/.test(adapterLuid)))
) {
  throw new Error(
    'Usage: node test/poc/browser-server.mjs WASM_PREBUILDS MODEL_GGUF [cpu|gpu] ' +
      '[--variant wasm32|memory64] [--large-heap] [--nvidia-f16] [--adapter-luid HIGH,LOW] ' +
      '[--projector GGUF] [--batch] [--worker BUNDLE] [--fit assess|load] [--fit-budget-mib MIB] ' +
      '[--training complete|pause-resume] ' +
      '[--generation] [--spec-n-short --projector DRAFT_GGUF] ' +
      '[--image-cache [--read-engine WASM_PREBUILDS] [--read-worker BUNDLE]]'
  )
}

const require = createRequire(import.meta.url)
const { chromium } = require(process.env.QVAC_PLAYWRIGHT_MODULE || 'playwright')
const engine = resolve(prebuildDirectory)
const basename = variant === 'memory64' ? 'llm-llamacpp-64' : 'llm-llamacpp'
const files = new Map([
  [`/engine/${basename}.mjs`, [join(engine, `${basename}.mjs`), 'application/javascript']],
  [`/engine/${basename}.wasm`, [join(engine, `${basename}.wasm`), 'application/wasm']],
  ['/model.gguf', [resolve(modelPath), 'application/octet-stream']]
])
if (imageCache) {
  const readEngine = resolve(values['read-engine'] ?? prebuildDirectory)
  files.set(`/engine-read/${basename}.mjs`, [
    join(readEngine, `${basename}.mjs`),
    'application/javascript'
  ])
  files.set(`/engine-read/${basename}.wasm`, [
    join(readEngine, `${basename}.wasm`),
    'application/wasm'
  ])
}
if (projector) files.set('/projector.gguf', [resolve(projector), 'application/octet-stream'])
for (const [file] of files.values()) statSync(file)

const workerSource = values.worker ? readFileSync(values.worker, 'utf8') : await bundleWorker()
const readWorkerSource = values['read-worker']
  ? readFileSync(values['read-worker'], 'utf8')
  : workerSource

const http = createServer((request, response) => {
  if (request.url === '/') {
    response.setHeader('content-type', 'text/html')
    response.end('<!doctype html><title>Fabric Wasm proof</title>')
  } else if (request.url === '/worker.mjs' || (imageCache && request.url === '/worker-read.mjs')) {
    response.setHeader('content-type', 'application/javascript')
    response.end(request.url === '/worker-read.mjs' ? readWorkerSource : workerSource)
  } else if (files.has(request.url)) {
    const [file, type] = files.get(request.url)
    response.setHeader('content-type', type)
    response.setHeader('content-length', statSync(file).size)
    createReadStream(file)
      .on('error', (error) => response.destroy(error))
      .pipe(response)
  } else {
    response.writeHead(404).end()
  }
})

http.listen(0, '127.0.0.1')
await once(http, 'listening')
let browser
try {
  const args = nvidia ? ['--enable-dawn-features=vulkan_enable_f16_on_nvidia'] : []
  if (nvidia && process.platform === 'linux') {
    args.push(
      '--enable-unsafe-webgpu',
      '--use-angle=vulkan',
      '--use-vulkan=native',
      '--disable-vulkan-surface',
      '--enable-features=Vulkan'
    )
  }
  if (nvidia && process.platform === 'win32') {
    if (adapterLuid) args.push(`--use-adapter-luid=${adapterLuid}`)
    else args.push('--force-high-performance-gpu')
  }
  browser = await chromium.launch({ executablePath: process.env.QVAC_CHROMIUM_EXECUTABLE, args })
  const page = await browser.newPage()
  await page.goto(`http://127.0.0.1:${http.address().port}/`)
  const result = await page.evaluate(
    async (options) => {
      const run = (workerPath, engineUrl, phase) =>
        new Promise((resolve, reject) => {
          const worker = new globalThis.Worker(workerPath, { type: 'module' })
          const timeout =
            options.vision || options.trainingSuite || options.specNShort ? 360_000 : 240_000
          const timer = setTimeout(() => finish('Browser Worker proof timed out'), timeout)
          function finish(error, result) {
            clearTimeout(timer)
            worker.terminate()
            if (error) reject(new Error(error))
            else resolve(result)
          }
          worker.onerror = (event) => finish(event.message)
          worker.onmessage = ({ data }) => finish(data.error, data.result)
          worker.postMessage({ ...options, engineUrl, phase })
        })
      if (options.trainingSuite) {
        const engineUrl = options.engineUrl
        const worker = (phase) => run('/worker.mjs', engineUrl, phase)
        const pause = options.trainingSuite === 'pause-resume' ? await worker('pause') : undefined
        const training = await worker(pause ? 'resume' : 'complete')
        const read = await worker('read')
        if (
          read.savedAdapter.bytes !== training.savedAdapter.bytes ||
          read.savedAdapter.sha256 !== training.savedAdapter.sha256
        ) {
          throw new Error('Fresh Worker adapter differs from the saved adapter')
        }
        return { pause, training, read }
      }
      if (!options.imageCache) return run('/worker.mjs', options.engineUrl)
      // A fresh reader Worker sees only the writer's persisted files on the shared origin.
      const write = await run('/worker.mjs', options.engineUrl, 'write')
      const read = await run('/worker-read.mjs', options.readEngineUrl, 'read')
      return { write, read }
    },
    {
      device,
      batch,
      largeHeap,
      nvidia,
      vision: !!projector,
      imageCache,
      trainingSuite,
      fitSuite,
      fitBudgetMib,
      generationSuite,
      specNShort,
      engineUrl: `/engine/${basename}.mjs`,
      readEngineUrl: `/engine-read/${basename}.mjs`
    }
  )
  console.log(JSON.stringify({ device, variant, browser: browser.version(), ...result }, null, 2))
} finally {
  await browser?.close()
  await new Promise((resolve) => http.close(resolve))
}
