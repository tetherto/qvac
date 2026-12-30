import assert from 'node:assert/strict'
import test from 'node:test'

import { generateExportName } from '../models/update-models/naming.ts'
import * as modelConstants from '../src/models/constants.ts'
import { groupCompanionSets } from '../models/update-models/companions.ts'
import {
  assertAliasesPointAtConstants,
  generateModelsFileContent,
  MODEL_EXPORT_COMPATIBILITY_ALIASES
} from '../models/update-models/codegen.ts'
import {
  assertNamesKeepTheirFiles,
  loadPublishedExports,
  loadPublishedNames
} from '../models/update-models/history.ts'
import { synthesizeServeConfig } from '../src/managed/config-synthesizer.ts'

const { allModels } = modelConstants

const inferenceModels: Record<string, unknown> = await import(
  new URL('../../inference/src/models/registry/models.ts', import.meta.url).href
)

const cases = [
  {
    path: 'ggml/parakeet/2026-10-23/parakeet-mosaic.gguf',
    quantization: 'q4_0/q8_0',
    expected: 'PARAKEET_MOSAIC_Q4_0_Q8_0'
  },
  {
    path: 'ggml/parakeet/2026-10-23/parakeet-mosaic-compact.gguf',
    quantization: 'q4_0/q8_0/q3_k/iq3_s',
    expected: 'PARAKEET_MOSAIC_COMPACT_Q4_0_Q8_0_Q3_K_IQ3_S'
  },
  ...['parakeet-mosaic', 'parakeet-mosaic-compact'].flatMap((stem) =>
    [
      { path: 'analytics/coremldata.bin', expected: 'PARAKEET_COREMLDATA' },
      { path: 'coremldata.bin', expected: 'PARAKEET_COREMLDATA' },
      { path: 'model.mil', expected: 'PARAKEET_MODEL' },
      { path: 'weights/weight.bin', expected: 'PARAKEET_WEIGHT' }
    ].map(({ path, expected }) => ({
      path: `ggml/parakeet/2026-10-23/${stem}-encoder.mlmodelc/${path}`,
      quantization: '',
      expected
    }))
  ),
  {
    path: 'ggml/nemotron/2026-10-09/Nemotron-3-Diarization.q8_0.gguf',
    quantization: 'q8_0',
    expected: 'PARAKEET_NEMOTRON_3_DIARIZATION_Q8_0'
  },
  ...['f16', 'q4_0', 'q8_0'].map((quantization) => ({
    path: `ggml/parakeet/2026-09-08/nemotron-3.5-asr-streaming-0.6b.${quantization}.gguf`,
    quantization,
    expected: `PARAKEET_NEMOTRON_0_6B_${quantization.toUpperCase()}`
  })),
  {
    path: 'ggml/indic_conformer/2026-08-07/indic-conformer-ctc.f16.gguf',
    quantization: 'f16',
    expected: 'PARAKEET_INDIC_CONFORMER_CTC_F16'
  },
  {
    path: 'ggml/parakeet/2026-05-11/parakeet-ctc-0.6b.q8_0.gguf',
    quantization: 'q8_0',
    expected: 'PARAKEET_CTC_0_6B_Q8_0'
  },
  {
    path: 'ggml/parakeet/parakeet-tdt-0.6b-v3.f16.gguf',
    quantization: 'f16',
    expected: 'PARAKEET_TDT_0_6B_V3_F16'
  },
  {
    path: 'ggml/parakeet/parakeet-eou-120m-v1.f16.gguf',
    quantization: 'f16',
    expected: 'PARAKEET_EOU_120M_V1_F16'
  },
  {
    path: 'qvac/TranscribePsy-250M-EU-sub-gguf/resolve/92460e0a8e7dc20f2fb126198bdd9eebb9ba2dc7/transcribepsy-250m-eu-sub.gguf',
    quantization: 'q8_0',
    expected: 'PARAKEET_TRANSCRIBEPSY_250M_Q8_0'
  },
  {
    path: 'qvac/TranscribePsy-250M-EU-sub-coreml/resolve/929aa4a3df0ec24232fe206dce5e933caf072897/transcribepsy-250m-eu-sub-coreml.gguf',
    quantization: 'q8_0',
    expected: 'PARAKEET_TRANSCRIBEPSY_250M_COREML_Q8_0'
  },
  // The full 25-language TranscribePsy-250M-EU GGUF: the EU-sub names above
  // predate it and stay, so the region goes on the full model only.
  {
    path: 'ggml/transcribepsy/2026-11-09/transcribepsy-250m-eu.gguf',
    quantization: 'q8_0',
    expected: 'PARAKEET_TRANSCRIBEPSY_250M_EU_Q8_0'
  },
  // TranscribePsy2 keeps its generation, so its EU-sub build does not take
  // the first generation's name.
  ...[
    ['transcribepsy2-250m-eu-sub-q8_0.gguf', 'q8_0', 'PARAKEET_TRANSCRIBEPSY2_250M_Q8_0'],
    ['transcribepsy2-250m-eu-sub-q4_0-imat.gguf', 'q4_0', 'PARAKEET_TRANSCRIBEPSY2_250M_Q4_0'],
    ['transcribepsy2-0.6b-f16.gguf', 'f16', 'PARAKEET_TRANSCRIBEPSY2_0_6B_F16'],
    ['transcribepsy2-0.6b-q5_0-imat.gguf', 'q5_0', 'PARAKEET_TRANSCRIBEPSY2_0_6B_Q5_0'],
    [
      'transcribepsy2-0.6b-cleanmode-q5_0-imat.gguf',
      'q5_0',
      'PARAKEET_TRANSCRIBEPSY2_0_6B_CLEAN_MODE_Q5_0'
    ]
  ].map(([file, quantization, expected]) => ({
    path: `ggml/transcribepsy2/${file}`,
    quantization: quantization!,
    expected: expected!
  })),
  {
    path: 'ggml/parakeet/parakeet-unified-en-0.6b.q8_0.gguf',
    quantization: 'q8_0',
    expected: 'PARAKEET_UNIFIED_0_6B_Q8_0'
  },
  {
    path: 'ggml/parakeet/diar_streaming_sortformer_4spk-v2.1.f16.gguf',
    quantization: 'f16',
    expected: 'PARAKEET_SORTFORMER_4SPK_V2_1_F16'
  },
  {
    path: 'parakeet-tdt-0.6b-v3-onnx/nemo128.onnx',
    quantization: 'fp32',
    expected: 'PARAKEET_TDT_PREPROCESSOR_FP32'
  },
  {
    path: 'parakeet-tdt-0.6b-v3-onnx/encoder-model.onnx.data',
    quantization: 'fp32',
    expected: 'PARAKEET_TDT_ENCODER_DATA_FP32'
  }
]

for (const { path, quantization, expected } of cases) {
  test(`Parakeet naming: ${path}`, () => {
    assert.equal(
      generateExportName({
        path: `qvac_models_compiled/${path}`,
        engine: 'parakeet-transcription',
        name: '',
        quantization,
        params: '',
        tags: [],
        usedNames: new Set()
      }),
      expected
    )
  })
}

test('diffusion naming: a tokenizer.json is named after its model', () => {
  assert.equal(
    generateExportName({
      path: 'OpenMOSS-Team/MOSS-Image-SFT/resolve/f972bd4b4b9e3852133cc5da954d87bc32cd8fb9/tokenizer/tokenizer.json',
      engine: 'sdcpp-generation',
      name: 'MOSS-Image-SFT',
      quantization: '',
      params: '',
      tags: ['tokenizer'],
      usedNames: new Set()
    }),
    'MOSS_IMAGE_SFT_TOKENIZER'
  )
})

const qvacToolCallingTags = ['generation', 'tool-calling', 'qwen3.5', 'instruct', 'qvac']
const qvacToolCallingRepo =
  'am17an/Qwen3.5-9B-toolcall-preview-GGUF/resolve/02fe3b87e1c2ccd5989edadbde131a33bb3ae601'

test('LLM naming: the qvac tag prefixes the export name with QVAC_', () => {
  const name = (tags: string[]): string =>
    generateExportName({
      path: `${qvacToolCallingRepo}/Qwen3.5-9B-9b-v5s1-imat-Q4_K_M.gguf`,
      engine: 'llamacpp-completion',
      name: '',
      quantization: 'q4_k_m',
      params: '9B',
      tags,
      usedNames: new Set()
    })

  assert.equal(name(qvacToolCallingTags), 'QVAC_QWEN3_5_9B_TOOL_CALLING_Q4_K_M')
  assert.equal(
    name(qvacToolCallingTags.filter((tag) => tag !== 'qvac')),
    'QWEN3_5_9B_TOOL_CALLING_Q4_K_M'
  )
})

test('LLM naming: a qvac-tagged projector keeps MMPROJ_ ahead of QVAC_', () => {
  assert.equal(
    generateExportName({
      path: `${qvacToolCallingRepo}/mmproj-Qwen3.5-9B-F16.gguf`,
      engine: 'llamacpp-completion',
      name: '',
      quantization: 'f16',
      params: '9B',
      tags: qvacToolCallingTags,
      usedNames: new Set()
    }),
    'MMPROJ_QVAC_QWEN3_5_9B_TOOL_CALLING_F16'
  )
})

test('generated Parakeet names match the SDK and work in managed config', () => {
  const sdkModels = Object.entries(inferenceModels)
    .filter(([, value]) => typeof (value as { src?: unknown } | null)?.src === 'string')
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, value]) => value as { registryPath: string; name: string; addon: string })
  const namesByPath = new Map(sdkModels.map((model) => [model.registryPath, model.name]))
  const parakeetModels = allModels.filter((model) => model.addon === 'parakeet')
  assert.ok(parakeetModels.length > 0)

  // A catalog sync that adds SDK Parakeet models without the provider's copy
  // leaves managed mode unable to load them.
  const providerPaths = new Set<string>(parakeetModels.map((model) => model.registryPath))
  for (const model of sdkModels) {
    if (model.addon !== 'parakeet' || /(?:^|\/)[^/]+\.mlmodelc\//.test(model.registryPath)) continue
    assert.ok(providerPaths.has(model.registryPath), `${model.name} is in the provider catalog`)
  }

  for (const model of parakeetModels) {
    const sdkName = namesByPath.get(model.registryPath)
    if (/(?:^|\/)[^/]+\.mlmodelc\//.test(model.registryPath)) {
      assert.equal(sdkName, undefined, 'Core ML components are not SDK model constants')
      assert.equal(
        (modelConstants as Record<string, unknown>)[model.name],
        undefined,
        'Core ML components must not be published as standalone provider models'
      )
      continue
    }

    assert.equal(model.name, sdkName, model.registryPath)
    const config = synthesizeServeConfig([model.name])
    assert.equal(config.serve.models[model.name]?.model, sdkName)
  }
})

test('MOSS transcribe constants are transcription models with SDK names that managed mode accepts', () => {
  for (const name of [
    'MOSS_TRANSCRIBE_DIARIZE_F16',
    'MOSS_TRANSCRIBE_DIARIZE_Q5_0',
    'MOSS_TRANSCRIBE_DIARIZE_Q8_0'
  ]) {
    const model = (modelConstants as Record<string, unknown>)[name] as
      (typeof allModels)[number] | undefined
    assert.ok(model, `${name} is exported`)
    assert.equal(model.endpointCategory, 'transcription')
    assert.equal(model.engine, 'moss-transcribe')
    const sdkModel = inferenceModels[name] as { registryPath: string } | undefined
    assert.equal(model.registryPath, sdkModel?.registryPath, `${name} loads the SDK's file`)
    assert.equal(synthesizeServeConfig([name]).serve.models[name]?.model, name)
  }
})

function processed(
  registryPath: string,
  overrides: Partial<Parameters<typeof generateModelsFileContent>[0][number]> = {}
) {
  return {
    registryPath,
    registrySource: 's3',
    modelId: registryPath.split('/').pop()!,
    addon: 'ocr' as const,
    engine: 'ggml-ocr' as const,
    modelName: '',
    tags: [] as string[],
    quantization: '',
    params: '',
    expectedSize: 1,
    sha256Checksum: '',
    blobCoreKey: '',
    blobBlockOffset: 0,
    blobBlockLength: 1,
    blobByteOffset: 0,
    ...overrides
  }
}

function exportedNames(source: string): string[] {
  return [...source.matchAll(/^export const (\w+): ModelConstant<"\w+"> = allModels\[/gm)].map(
    (match) => match[1]!
  )
}

test('naming: a second model with a taken name is an error, not a numbered name', () => {
  const usedNames = new Set<string>()
  const name = (path: string) =>
    generateExportName({
      path,
      engine: 'whispercpp-transcription',
      name: '',
      quantization: '',
      params: '',
      tags: [],
      usedNames
    })

  assert.equal(name('repo1/ggml-tiny.bin'), 'WHISPER_TINY')
  assert.throws(() => name('repo2/ggml-tiny.bin'), /Model export name collision: WHISPER_TINY/)
})

test('codegen names clashing files by their distinguishing tags, else their filenames', () => {
  const output = generateModelsFileContent([
    processed('ocr/doctr/crnn_mobilenet_v3_small.gguf', { tags: ['ocr', 'recognizer', 'doctr'] }),
    processed('ocr/doctr/db_mobilenet_v3_large.gguf', { tags: ['ocr', 'detector', 'doctr'] }),
    ...['tiny_acft_q8_0.bin', 'tiny_en_acft_q8_0.bin'].map((file) =>
      processed(`whisper/ggml-futo/${file}`, {
        addon: 'whisper',
        engine: 'whispercpp-transcription',
        tags: ['transcription', 'ggml', 'whisper-futo']
      })
    )
  ])

  assert.deepEqual(exportedNames(output), [
    'OCR_DOCTR_RECOGNIZER',
    'OCR_DOCTR_DETECTOR',
    'WHISPER_TINY_ACFT_Q8_0',
    'WHISPER_TINY_EN_ACFT_Q8_0'
  ])
  assert.ok(
    output.includes(
      '/** @deprecated Use `OCR_DOCTR_RECOGNIZER`. Loads the same model. */\nexport const OCR_DOCTR:'
    )
  )
})

test('codegen fails on a name clash neither tags nor filenames settle', () => {
  assert.throws(
    () =>
      generateModelsFileContent(
        ['repo1', 'repo2'].map((repo) =>
          processed(`${repo}/ggml-tiny.bin`, {
            addon: 'whisper',
            engine: 'whispercpp-transcription'
          })
        )
      ),
    /Model export name collision: WHISPER_TINY for repo1\/ggml-tiny\.bin, repo2\/ggml-tiny\.bin/
  )
})

test('every renamed provider constant stays a deprecated alias of the file it loaded', () => {
  const exports = modelConstants as Record<string, unknown>
  for (const [legacyName, canonicalName] of Object.entries(MODEL_EXPORT_COMPATIBILITY_ALIASES)) {
    const legacy = exports[legacyName] as { name: string; registryPath: string } | undefined
    const canonical = allModels.find((model) => model.name === canonicalName)
    assert.ok(canonical, `${canonicalName} is in the catalog`)
    assert.equal(legacy?.name, legacyName, `${legacyName} keeps its published name`)
    assert.equal(legacy?.registryPath, canonical.registryPath, `${legacyName} loads the same file`)
  }
})

test('update-models keeps a published name when a sibling leaving the clash would rename it', () => {
  const voices = 'cosy_voice/2026-07-23'
  const current = [
    { name: 'VOICE_ZH', registryPath: `${voices}/voice-zh-2.gguf` },
    { name: 'VOICE_ZH_FEMALE', registryPath: `${voices}/voice-zh-female.gguf` }
  ]
  const published = new Set(['VOICE_ZH', 'VOICE_ZH_FEMALE'])
  const named = [
    { ...processed(`${voices}/voice-zh-2.gguf`), name: 'VOICE_ZH_2' },
    { ...processed(`${voices}/voice-zh-female.gguf`), name: 'VOICE_FEMALE' }
  ]

  assert.throws(
    () => assertNamesKeepTheirFiles(named, current, published, {}),
    /Published names would disappear:\n {2}VOICE_ZH: renamed to VOICE_ZH_2/
  )
  assert.doesNotThrow(() =>
    assertNamesKeepTheirFiles(named, current, published, {
      VOICE_ZH: 'VOICE_ZH_2',
      VOICE_ZH_FEMALE: 'VOICE_FEMALE'
    })
  )
  assert.throws(
    () => assertAliasesPointAtConstants({ OLD: 'NEW', NEW: 'NEWER' }),
    /OLD points to NEW, which is itself an alias; point it at NEWER/
  )
})

test('the published provider catalog lists its constants, not its aliases', () => {
  const published = loadPublishedNames(
    new URL('../src/models/constants.ts', import.meta.url).pathname
  )
  assert.ok(published.has('OCR_DOCTR_RECOGNIZER'))
  assert.ok(!published.has('OCR_DOCTR'))
})

test('the published provider exports carry their source and leave companion files out', () => {
  const catalog = new URL('../src/models/constants.ts', import.meta.url).pathname
  const exports = loadPublishedExports(catalog)
  const names = exports.map((m) => m.name)

  assert.equal(exports.length, loadPublishedNames(catalog).size)
  assert.ok(exports.every((m) => m.registrySource.length > 0))
  assert.ok(!names.includes('BERGAMOT_AR_EN_VOCAB'))
})

test('TranslatePsy Nano packs take the SDK names, with vocab and lex in each set', () => {
  const root = 'qvac/TranslatePsy-AfriNano/resolve/abc/en-xx/Base/intgemm/'
  const grouped = groupCompanionSets(
    ['model.intgemm.alphas.bin', 'vocab.spm', 'lex.50.50.enxx.s2t.bin'].map((file) =>
      processed(`${root}${file}`, {
        addon: 'nmt',
        engine: 'nmtcpp-translation',
        modelName: 'TranslatePsy-AfriNano'
      })
    )
  )
  const output = generateModelsFileContent(grouped)

  assert.deepEqual(exportedNames(output), ['TRANSLATEPSY_AFRINANO_EN_XX_BASE'])
  assert.ok(output.includes('name: "TRANSLATEPSY_AFRINANO_EN_XX_BASE_VOCAB"'))
  assert.ok(output.includes('name: "TRANSLATEPSY_AFRINANO_EN_XX_BASE_LEX"'))
})

test('managed config accepts a deprecated constant name', () => {
  const config = synthesizeServeConfig(['OCR_DOCTR'])
  assert.equal(config.serve.models['OCR_DOCTR']?.model, 'OCR_DOCTR')
})

test('provider constants share the SDK name of every file both catalogs export', () => {
  // SDK constants under their current names, not the compatibility aliases.
  const sdkCatalogNames = new Set(
    (inferenceModels['models'] as readonly { name: string }[]).map((model) => model.name)
  )
  const sdkNameByPath = new Map(
    Object.entries(inferenceModels)
      .filter(([name, value]) => {
        const model = value as { src?: unknown; name?: unknown } | null
        return typeof model?.src === 'string' && model.name === name && sdkCatalogNames.has(name)
      })
      .map(([name, value]) => [(value as { registryPath: string }).registryPath, name])
  )
  const providerExports = Object.entries(modelConstants as Record<string, unknown>).filter(
    ([name, value]) =>
      typeof (value as { src?: unknown } | null)?.src === 'string' &&
      (value as { name: string }).name === name &&
      !(name in MODEL_EXPORT_COMPATIBILITY_ALIASES)
  )

  for (const [name, value] of providerExports) {
    const sdkName = sdkNameByPath.get((value as { registryPath: string }).registryPath)
    if (sdkName !== undefined) assert.equal(name, sdkName)
  }
})

test('Parakeet Core ML components are excluded from the generated provider catalog', () => {
  const component = {
    registryPath: 'parakeet/encoder.mlmodelc/weights/weight.bin',
    registrySource: 's3',
    modelId: 'weight.bin',
    addon: 'parakeet' as const,
    engine: 'parakeet-transcription' as const,
    modelName: 'encoder',
    tags: [],
    quantization: '',
    params: '',
    expectedSize: 1,
    sha256Checksum: '',
    blobCoreKey: '',
    blobBlockOffset: 0,
    blobBlockLength: 1,
    blobByteOffset: 0
  }
  const [processed] = groupCompanionSets([component])
  assert.equal(processed?.isCompanionOnly, true)
  const output = generateModelsFileContent([processed!])
  assert.equal(output.includes(component.registryPath), false, 'bundle components are excluded')
  assert.equal(
    allModels.some((model) => model.registryPath.includes('.mlmodelc/')),
    false
  )
})
