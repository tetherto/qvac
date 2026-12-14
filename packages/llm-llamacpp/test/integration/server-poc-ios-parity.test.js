'use strict'

// Additional validation probe on the isolated iOS branch. Existing capability suites are unchanged.
const fs = require('bare-fs')
const os = require('bare-os')
const Llm = require('../../index.js')
const { ensureModelPath, getMediaPath, safeTest } = require('./utils')

safeTest(
  'iOS shared-server controlled CPU and Metal workloads',
  {
    skip: os.platform() !== 'ios',
    timeout: 1200000
  },
  async (t) => {
    const textModel = await ensureModelPath({ modelName: 'Qwen3-0.6B-Q8_0.gguf' })
    const imageModel = await ensureModelPath({ modelName: 'Qwen3.5-0.8B-Q8_0.gguf' })
    const projection = await ensureModelPath({ modelName: 'mmproj-Qwen3.5-0.8B-F16.gguf' })
    const imagePath = getMediaPath('elephant.jpg')
    const imageBytes = new Uint8Array(fs.readFileSync(imagePath))
    const rounds = Number(os.getEnv('QVAC_IOS_POC_ROUNDS') || '1')
    if (!Number.isInteger(rounds) || rounds < 1 || rounds > 5)
      throw new Error('Invalid controlled sample count')
    for (let round = 0; round < rounds; round++) {
      // Alternate backend order; each sample creates, warms and unloads a fresh model instance.
      for (const backend of round % 2 ? ['metal', 'cpu'] : ['cpu', 'metal']) {
        for (const kind of ['text', 'image']) {
          const model = new Llm({
            files: {
              model: [kind === 'text' ? textModel : imageModel],
              ...(kind === 'image' ? { projectionModel: projection } : {})
            },
            config: {
              device: backend === 'cpu' ? 'cpu' : 'gpu',
              ...(backend === 'metal' ? { backend: 'metal' } : {}),
              gpu_layers: '999',
              ctx_size: '4096',
              threads: '4',
              threads_batch: '4',
              parallel: '1',
              n_predict: '128',
              temp: '0',
              seed: '7',
              reasoning_budget: '0',
              cache_share_across_keys: 'false',
              image_tile_mode: 'disabled'
            },
            opts: { stats: true }
          })
          try {
            await model.load()
            const content = `Read this background: ${'The harbour lamp is green. '.repeat(128)}\nRepeat green with a space after each word.`
            const history = [
              { role: 'system', content: 'Follow the requested output format.' },
              {
                role: 'user',
                content:
                  kind === 'image'
                    ? [
                        { type: 'media', content: imageBytes },
                        { type: 'text', text: content }
                      ]
                    : content
              }
            ]
            const options = {
              generationParams: {
                predict: 128,
                temp: 0,
                seed: 7,
                reasoning_budget: 0,
                grammar: 'root ::= "green " root'
              }
            }
            async function request() {
              let output = '',
                firstTokenMs = null
              const start = Date.now()
              const response = await model.run(history, options)
              response.onUpdate((chunk) => {
                if (chunk && firstTokenMs === null) firstTokenMs = Date.now() - start
                output += chunk
              })
              await response.await()
              return { output, wallMs: Date.now() - start, firstTokenMs, stats: response.stats }
            }
            await request()
            const measured = await request()
            t.ok(
              /^(green )+g?r?e?e?n? ?$/.test(measured.output),
              `${backend} ${kind}: controlled output`
            )
            t.is(measured.stats.generatedTokens, 128, 'same generated work')
            t.is(
              measured.stats.backendDevice,
              backend === 'cpu' ? 'cpu' : 'gpu',
              'requested backend actually ran'
            )
            t.ok(
              measured.stats.promptTokens > 0 && measured.stats.TPS > 0 && measured.stats.ppTPS > 0,
              'cold prefill and generation counters'
            )
            if (kind === 'image') t.ok(measured.stats.visionEncodeTiles > 0, 'image encoder ran')
            console.log(
              'IOS_SERVER_POC_SAMPLE ' + JSON.stringify({ round, backend, kind, measured })
            )
            if (kind === 'image' && round === 0) {
              for (const image of [imagePath, imageBytes]) {
                const response = await model.run(
                  [
                    {
                      role: 'user',
                      content: [
                        { type: 'media', content: image },
                        {
                          type: 'text',
                          text: 'Name the animal in this picture. Answer with one word.'
                        }
                      ]
                    }
                  ],
                  { generationParams: { predict: 32, temp: 0, seed: 7 } }
                )
                let output = ''
                response.onUpdate((chunk) => {
                  output += chunk
                })
                await response.await()
                t.ok(
                  output.toLowerCase().includes('elephant'),
                  `${backend}: actual image recognition: ${output}`
                )
                console.log(
                  'IOS_SERVER_POC_IMAGE ' +
                    JSON.stringify({
                      backend,
                      input: typeof image === 'string' ? 'path' : 'bytes',
                      output,
                      stats: response.stats
                    })
                )
              }
            }
          } finally {
            await model.unload()
          }
        }
      }
    }
  }
)
