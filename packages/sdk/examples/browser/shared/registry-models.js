/* global document */

import { models } from '@qvac/sdk'

// Registry models a browser can load: LLMs served over HTTPS from Hugging
// Face, up to MAX_BYTES per choice. Larger ones outgrow a browser's storage
// and memory, and every sharded one is tens of gigabytes.
const MAX_BYTES = 4e9

const loadable = models
  .filter(
    (model) =>
      model.addon === 'llm' &&
      model.registrySource === 'hf' &&
      !model.shardMetadata &&
      model.expectedSize <= MAX_BYTES
  )
  .sort((a, b) => a.expectedSize - b.expectedSize)

const isProjector = (model) => model.name.startsWith('MMPROJ_')
const isDraft = (model) => /_(MTP|DFLASH\d*|DSPARK)_/.test(model.name)

// The name without its quantization, such as QWEN3_5_0_8B_MULTIMODAL.
function stem(model) {
  const suffix = `_${model.quantization.toUpperCase()}`
  return model.name.endsWith(suffix) ? model.name.slice(0, -suffix.length) : model.name
}

function source(model) {
  return `registry://${model.registrySource}/${model.registryPath}`
}

function size(bytes) {
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${(bytes / 1e6).toFixed(0)} MB`
}

/** Chat models, each one file. */
export function chatModels() {
  return loadable
    .filter((model) => !isProjector(model) && !isDraft(model))
    .map((model) => ({
      label: `${model.name} · ${size(model.expectedSize)}`,
      model: source(model)
    }))
}

/** Multimodal models, each with the smallest projector made for the same model. */
export function multimodalModels() {
  const pairs = loadable.flatMap((model) => {
    if (isProjector(model) || !model.name.includes('_MULTIMODAL')) return []
    const projector = loadable.find(
      (candidate) => isProjector(candidate) && stem(candidate) === `MMPROJ_${stem(model)}`
    )
    if (!projector) return []
    const total = model.expectedSize + projector.expectedSize
    if (total > MAX_BYTES) return []
    return [
      {
        label: `${model.name} + ${projector.name} · ${size(total)}`,
        model: source(model),
        projection: source(projector),
        size: total
      }
    ]
  })
  return pairs.sort((a, b) => a.size - b.size)
}

/** Multi-token-prediction draft heads, each with the smallest model it drafts for. */
export function mtpDraftModels() {
  const pairs = loadable.flatMap((draft) => {
    const base = /^(.*)_MTP_/.exec(draft.name)?.[1]
    if (!base) return []
    const model = loadable.find(
      (candidate) =>
        !isProjector(candidate) && !isDraft(candidate) && candidate.name.startsWith(`${base}_`)
    )
    if (!model) return []
    const total = model.expectedSize + draft.expectedSize
    if (total > MAX_BYTES) return []
    return [
      {
        label: `${model.name} + ${draft.name} · ${size(total)}`,
        model: source(model),
        draft: source(draft),
        size: total
      }
    ]
  })
  return pairs.sort((a, b) => a.size - b.size)
}

// Fills `select` with `choices`; picking one hands it to `onPick`, which puts
// its sources in the page's source fields. The page's default stays until then.
export function registryPicker(select, choices, onPick) {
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
