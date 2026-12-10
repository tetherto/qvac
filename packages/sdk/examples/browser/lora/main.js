/* global document, navigator, window */

import { close, completion, loadModel, models, mountBrowserFiles, unloadModel } from '@qvac/sdk'

const MODEL_URL =
  'https://huggingface.co/unsloth/Qwen3.5-0.8B-GGUF/resolve/6ab461498e2023f6e3c1baea90a8f0fe38ab64d0/Qwen3.5-0.8B-Q8_0.gguf'
// Where the finetuning page saves its adapter, in the browser's private storage.
const ADAPTER_PATH = '/qvac-examples/finetune/trained-lora-adapter.gguf'

const $ = (selector) => document.querySelector(selector)

function log(message) {
  $('#log').textContent += `${new Date().toLocaleTimeString()} ${message}\n`
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

function formatProgress(progress) {
  const mb = (bytes) => (bytes / 1e6).toFixed(0)
  return `Downloading ${progress.percentage.toFixed(0)}%: ${mb(progress.downloaded)} / ${mb(progress.total)} MB`
}

// Without a WebGPU adapter that has shader-f16, the engine runs on the CPU.
// The examples index explains how to enable WebGPU in Chrome on Linux.
async function checkWebGpu() {
  let ready = false
  for (const powerPreference of ['high-performance', 'low-power']) {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference }).catch(() => null)
    ready ||= adapter?.features.has('shader-f16') ?? false
  }
  $('#readiness').textContent = ready ? 'WebGPU ready' : 'No WebGPU with shader-f16: CPU only'
  $('#readiness').className = `status ${ready ? 'ready' : 'failed'}`
  log(ready ? '▸ WebGPU with shader-f16 is available' : '✖ No WebGPU with shader-f16: CPU only')
}

// QVAC registry models a browser can load: unsharded LLMs served from Hugging
// Face, smallest first, up to 4 GB a choice. Whether one fits a device depends
// on its storage, memory and load settings.
const MAX_REGISTRY_BYTES = 4e9

function registrySource(model) {
  return `registry://${model.registrySource}/${model.registryPath}`
}

function sizeLabel(bytes) {
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${(bytes / 1e6).toFixed(0)} MB`
}

const browserModels = models
  .filter(
    (model) =>
      model.addon === 'llm' &&
      model.registrySource === 'hf' &&
      !model.shardMetadata &&
      model.expectedSize <= MAX_REGISTRY_BYTES
  )
  .sort((a, b) => a.expectedSize - b.expectedSize)
const isProjector = (model) => model.name.startsWith('MMPROJ_')
const isDraft = (model) => /_(MTP|DFLASH\d*|DSPARK)_/.test(model.name)

// Picking a choice puts its sources in the source fields; the default stays until then.
function fillRegistryPicker(choices, onPick) {
  const select = $('#model-registry')
  const none = document.createElement('option')
  none.value = ''
  none.textContent = `Choose one of ${choices.length} registry models up to 4 GB`
  select.append(none)
  for (const [index, choice] of choices.entries()) {
    const option = document.createElement('option')
    option.value = String(index)
    option.textContent = choice.label
    select.append(option)
  }
  select.addEventListener('change', () => {
    if (select.value !== '') onPick(choices[Number(select.value)])
  })
}

const registryChoices = browserModels
  .filter((model) => !isProjector(model) && !isDraft(model))
  .map((model) => ({
    label: `${model.name} · ${sizeLabel(model.expectedSize)}`,
    model: registrySource(model)
  }))

$('#model-url').value = MODEL_URL
fillRegistryPicker(registryChoices, (choice) => {
  $('#model-url').value = choice.model
  // A picked file wins over the URL, so clear it for the registry choice to load.
  $('#model-files').value = ''
})
$('#adapter-path').value = ADAPTER_PATH

let baseId
let loraId

async function modelSource() {
  const [file] = $('#model-files').files
  return file ? (await mountBrowserFiles([file]))[0] : $('#model-url').value
}

// lora takes a file path: an OPFS path, or a picked file mounted in the worker.
async function adapterPath() {
  const [file] = $('#adapter-files').files
  return file ? (await mountBrowserFiles([file]))[0] : $('#adapter-path').value
}

async function load() {
  $('#load').disabled = true
  try {
    const modelSrc = await modelSource()
    const onProgress = (progress) => ($('#load-status').textContent = formatProgress(progress))
    // The same weights load twice: once plain, once with the adapter applied.
    baseId = await loadModel({
      modelSrc,
      modelType: 'llamacpp-completion',
      modelConfig: { ctxSize: 2048 },
      onProgress
    })
    loraId = await loadModel({
      modelSrc,
      modelType: 'llamacpp-completion',
      modelConfig: { ctxSize: 2048, lora: await adapterPath() }
    })
    $('#load-status').textContent = `Loaded ${baseId} and ${loraId}`
    log(`▸ Loaded the base model and the model with the adapter`)
    $('#run').disabled = false
    $('#unload').disabled = false
  } catch (error) {
    $('#load-status').textContent = `✖ ${errorMessage(error)}`
    log(`✖ Load failed: ${errorMessage(error)}`)
    if (baseId) {
      await unloadModel({ modelId: baseId, clearStorage: false }).catch((unloadError) =>
        log(`✖ Unload failed: ${errorMessage(unloadError)}`)
      )
    }
    baseId = undefined
    $('#load').disabled = false
  }
}

async function answer(modelId, output) {
  const result = completion({
    modelId,
    history: [{ role: 'user', content: $('#prompt').value }],
    stream: true,
    generationParams: { temperature: 0, predict: 64, reasoningBudget: 0 }
  })
  $(output).textContent = ''
  for await (const token of result.tokenStream) $(output).textContent += token
}

async function run() {
  $('#run').disabled = true
  try {
    await answer(baseId, '#base-output')
    await answer(loraId, '#lora-output')
    log('▸ compared the answers')
  } catch (error) {
    log(`✖ ${errorMessage(error)}`)
  } finally {
    // Unload may have run meanwhile.
    $('#run').disabled = !loraId
  }
}

async function unload() {
  // Each id is cleared once unloaded, so a retry after a failure skips it.
  if (baseId) await unloadModel({ modelId: baseId, clearStorage: false })
  baseId = undefined
  if (loraId) await unloadModel({ modelId: loraId, clearStorage: false })
  loraId = undefined
  log('▸ Unloaded both models')
  $('#run').disabled = true
  $('#unload').disabled = true
  $('#load').disabled = false
}

$('#load').addEventListener('click', () => void load())
$('#run').addEventListener('click', () => void run())
$('#unload').addEventListener('click', () =>
  unload().catch((error) => log(`✖ Unload failed: ${errorMessage(error)}`))
)
// Ends the worker, and with it the engine, when the page goes away. A page the
// browser kept for Back navigation comes back without its worker, so it reloads
// instead of showing a model that is no longer loaded.
window.addEventListener('pagehide', () => void close().catch(() => {}))
window.addEventListener('pageshow', (event) => {
  if (event.persisted) window.location.reload()
})
void checkWebGpu()
