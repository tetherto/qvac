import test from 'brittle'
import {
  assertAliasesPointAtConstants,
  generateModelsFileContent,
  MODEL_EXPORT_COMPATIBILITY_ALIASES
} from '@/models/update-models/codegen'
import { groupCompanionSets } from '@/models/update-models/companions'
import type { ProcessedModel } from '@/models/update-models/types'

function model(overrides: Partial<ProcessedModel> = {}): ProcessedModel {
  return {
    registryPath: 'org/model/model.gguf',
    registrySource: 'hf',
    blobCoreKey: 'ab',
    blobBlockOffset: 0,
    blobBlockLength: 1,
    blobByteOffset: 0,
    modelId: 'model.gguf',
    addon: 'llm',
    expectedSize: 1,
    sha256Checksum: 'cd',
    engine: 'llamacpp-completion',
    modelName: 'model',
    quantization: 'Q4_K_M',
    params: '7B',
    tags: [],
    ...overrides
  }
}

function catalogModels(source: string): Array<Record<string, string>> {
  const match = source.match(/export const models = (\[[\s\S]*\n\]) as const satisfies/)
  if (!match?.[1]) throw new Error('models array missing')
  return Function(`"use strict"; return (${match[1]})`)() as Array<Record<string, string>>
}

test('codegen emits registry strings as data', (t) => {
  const quantization = '"); throw new Error("pwned"); //'
  const params = 'a\nb"c\\d'
  const registrySource = 'src"; evil'
  const registryPath = 'path`${x}`'
  const modelId = 'id"\n'
  const output = generateModelsFileContent([
    model({ quantization, params, registrySource, registryPath, modelId })
  ])

  const models = catalogModels(output)
  const entry = models[0]
  if (!entry) throw new Error('catalog entry missing')

  t.is(entry.quantization, quantization)
  t.is(entry.params, params)
  t.is(entry.registrySource, registrySource)
  t.is(entry.registryPath, registryPath)
  t.is(entry.modelId, modelId)
  t.is(entry.engine, 'llamacpp-completion')
})

// Past about 1000 entries, a `find` over the const tuple combined with another
// type, as in `find(...) ?? fallback`, stops compiling (TS2590).
test('codegen looks models up through a RegistryItem[] view of the catalog', (t) => {
  const output = generateModelsFileContent([model()])

  t.ok(output.includes('export const catalog: readonly RegistryItem[] = models;'))
  t.absent(/\bmodels\.find\(/.test(output), 'no lookup searches the const tuple')
  t.is(output.match(/\bcatalog\.find\(/g)?.length, 3, 'name, path and src lookups')
})

test('codegen keeps all TranscribePsy EU Core ML components distinct and private', (t) => {
  const root = 'qvac_models_compiled/ggml/transcribe-psy/2026-11-25/'
  const bundles = [
    ['decoder', 'DECODER'],
    ['encoder-shared', 'ENCODER_SHARED']
  ] as const
  const components = [
    ['analytics/coremldata.bin', 'ANALYTICS_COREMLDATA_BIN'],
    ['coremldata.bin', 'COREMLDATA_BIN'],
    ['model.mil', 'MODEL_MIL'],
    ['weights/weight.bin', 'WEIGHTS_WEIGHT_BIN']
  ] as const
  const paths = bundles.flatMap(([bundle]) =>
    components.map(([file]) => `${root}transcribepsy-250m-eu-${bundle}.mlmodelc/${file}`)
  )
  const primary = model({
    registryPath: 'qvac_models_compiled/ggml/transcribepsy/2026-11-09/transcribepsy-250m-eu.gguf',
    registrySource: 's3',
    modelId: 'transcribepsy-250m-eu.gguf',
    addon: 'parakeet',
    engine: 'parakeet-transcription',
    quantization: 'q8_0',
    params: '250M'
  })
  const grouped = groupCompanionSets([
    primary,
    ...paths.map((registryPath) => model({ ...primary, registryPath, quantization: '' }))
  ])
  const output = generateModelsFileContent(grouped)

  t.alike(
    catalogModels(output).map((entry) => entry.registryPath),
    [primary.registryPath, ...paths]
  )
  t.alike(
    catalogModels(output)
      .slice(1)
      .map((entry) => entry.name),
    bundles.flatMap(([, bundleName]) =>
      components.map(
        ([, fileName]) => `PARAKEET_TRANSCRIBEPSY_250M_EU_${bundleName}_MLMODELC_${fileName}`
      )
    )
  )
  t.alike(
    [...output.matchAll(/^export const (PARAKEET_\w+) =/gm)].map((match) => match[1]),
    ['PARAKEET_TRANSCRIBEPSY_250M_EU_Q8_0']
  )
})

test('codegen gives Stable Diffusion Core ML components stable bundle-qualified names', (t) => {
  const bundles = [
    ['2026-11-19/sd21base_unet_p6', 'SD21BASE_UNET_P6', true],
    ['2026-11-19/sdxs_tae_decoder', 'SDXS_TAE_DECODER', true],
    ['2026-11-19/sdxs_unet_fp16', 'SDXS_UNET_FP16', true],
    ['2026-11-19/taesd_decoder', 'TAESD_DECODER', true],
    ['2026-11-23/sdxl_unet_mixed/sdxl_unet_mixed_chunk1', 'SDXL_UNET_MIXED_CHUNK1', false],
    ['2026-11-23/sdxl_unet_mixed/sdxl_unet_mixed_chunk2', 'SDXL_UNET_MIXED_CHUNK2', false],
    ['2026-11-23/sdxl_unet_p6/sdxl_unet_p6_chunk1', 'SDXL_UNET_P6_CHUNK1', false],
    ['2026-11-23/sdxl_unet_p6/sdxl_unet_p6_chunk2', 'SDXL_UNET_P6_CHUNK2', false],
    ['2026-11-23/taesdxl_decoder_768', 'TAESDXL_DECODER_768', false],
    ['2026-11-23/unets/sdxl_unet_p8', 'UNETS_SDXL_UNET_P8', false]
  ] as const
  const components = [
    ['analytics/coremldata.bin', 'ANALYTICS_COREMLDATA_BIN'],
    ['coremldata.bin', 'COREMLDATA_BIN'],
    ['model.mil', 'MODEL_MIL'],
    ['weights/weight.bin', 'WEIGHTS_WEIGHT_BIN']
  ] as const
  const metadata = ['metadata.json', 'METADATA_JSON'] as const
  const expected = bundles.flatMap(([bundle, prefix, hasMetadata]) =>
    (hasMetadata ? [...components, metadata] : components).map(([file, suffix]) => ({
      registryPath: `qvac_models_compiled/ggml/stable-diffusion/${bundle}.mlmodelc/${file}`,
      name: `DIFFUSION_${prefix}_MLMODELC_${suffix}`
    }))
  )
  const grouped = groupCompanionSets(
    expected.map(({ registryPath }) =>
      model({
        registryPath,
        registrySource: 's3',
        addon: 'diffusion',
        engine: 'sdcpp-generation',
        quantization: '',
        params: ''
      })
    )
  )
  const output = generateModelsFileContent(grouped)
  const entries = (source: string) =>
    catalogModels(source).map(({ registryPath, name }) => ({ registryPath, name }))

  t.alike(entries(output), expected)
  t.alike(entries(generateModelsFileContent(grouped.slice().reverse())), expected.slice().reverse())
  t.absent(/^export const \w+ = \{/m.test(output), 'components stay private')
})

test('codegen names a Core ML component the same in every build and storage location', (t) => {
  const name = (registryPath: string, registrySource = 's3') =>
    catalogModels(
      generateModelsFileContent(
        groupCompanionSets([
          model({ registryPath, registrySource, addon: 'diffusion', engine: 'sdcpp-generation' })
        ])
      )
    )[0]?.name
  const expected = 'DIFFUSION_SD21BASE_UNET_P6_MLMODELC_MODEL_MIL'

  t.is(name('stable-diffusion/2026-11-19/sd21base_unet_p6.mlmodelc/model.mil'), expected)
  t.is(name('stable-diffusion/2026-11-30/sd21base_unet_p6.mlmodelc/model.mil'), expected)
  t.is(name('new/storage/2026-11-30/sd21base_unet_p6.mlmodelc/model.mil'), expected)
  t.is(name('qvac/sd/resolve/abc123/sd21base_unet_p6.mlmodelc/model.mil', 'hf'), expected)
})

test('codegen does not repeat the addon a Core ML bundle name already starts with', (t) => {
  const grouped = groupCompanionSets([
    model({
      registryPath: 'tts/2026-09-30/audio8-codec-decoder.mlmodelc/model.mil',
      addon: 'tts',
      engine: 'tts-ggml'
    }),
    model({
      registryPath: 'parakeet/2026-09-28/parakeet-ctc-0.6b-encoder.mlmodelc/model.mil',
      addon: 'parakeet',
      engine: 'parakeet-transcription'
    })
  ])

  t.alike(
    catalogModels(generateModelsFileContent(grouped)).map(({ name }) => name),
    ['TTS_AUDIO8_CODEC_DECODER_MLMODELC_MODEL_MIL', 'PARAKEET_CTC_0_6B_ENCODER_MLMODELC_MODEL_MIL']
  )
})

test('codegen accepts a literal percent in an S3 diffusion Core ML bundle path', (t) => {
  const grouped = groupCompanionSets([
    model({
      registryPath: 'stable-diffusion/sd21base_unet_50%pruned.mlmodelc/model.mil',
      registrySource: 's3',
      addon: 'diffusion',
      engine: 'sdcpp-generation'
    })
  ])

  const [entry] = catalogModels(generateModelsFileContent(grouped))
  t.is(entry?.name, 'DIFFUSION_SD21BASE_UNET_50_PRUNED_MLMODELC_MODEL_MIL')
})

test('codegen keeps Core ML components with uppercase bundle extensions private', (t) => {
  const grouped = groupCompanionSets([
    model({
      registryPath: 'stable-diffusion/unet.MLMODELC/model.mil',
      addon: 'diffusion',
      engine: 'sdcpp-generation'
    }),
    model({
      registryPath: 'stable-diffusion/unet.MLPACKAGE/Manifest.json',
      addon: 'diffusion',
      engine: 'sdcpp-generation'
    })
  ])
  const output = generateModelsFileContent(grouped)

  t.alike(
    catalogModels(output).map(({ name }) => name),
    ['DIFFUSION_UNET_MLMODELC_MODEL_MIL', 'DIFFUSION_UNET_MLPACKAGE_MANIFEST_JSON']
  )
  t.absent(/^export const \w+ = \{/m.test(output), 'components stay private')
})

test('codegen rejects stable component name collisions before adding a numeric suffix', (t) => {
  const cases = [
    ['diffusion', 'sdcpp-generation', 'resolve/abc', 'sdxl-unet.mlmodelc/model.mil'],
    ['parakeet', 'parakeet-transcription', '2026-10-23', 'parakeet-encoder.mlmodelc/model.mil'],
    ['audiogen', 'audiogen-ggml', '2026-10-28', 'vae-decoder.mlpackage/Manifest.json'],
    ['nmt', 'nmtcpp-translation', 'bergamot-azen', 'build-1/metadata.json']
  ] as const
  for (const [addon, engine, prefix, path] of cases) {
    const grouped = groupCompanionSets(
      [path, path.replace('-', '_')].map((component) =>
        model({ registryPath: `${prefix}/${component}`, addon, engine })
      )
    )
    t.exception(
      () => generateModelsFileContent(grouped),
      /Catalog component name collision:/,
      addon
    )
  }
})

test('codegen catalogs Core ML source-package files without public model exports', (t) => {
  const paths = [
    'acestep/vae-decoder.mlpackage/Manifest.json',
    'acestep/vae-decoder.mlpackage/Data/com.apple.CoreML/model.mlmodel',
    'acestep/vae-decoder.mlpackage/Data/com.apple.CoreML/weights/weight.bin',
    'acestep/vae-decoder.mlmodelc/model.mil',
    'acestep/vae-decoder.mlmodelc/weights/weight.bin'
  ]
  const primary = model({
    registryPath: 'acestep/acestep-v15-turbo-F16.gguf',
    modelId: 'acestep-v15-turbo-F16.gguf',
    addon: 'audiogen',
    engine: 'audiogen-ggml'
  })
  const grouped = groupCompanionSets([
    primary,
    ...paths.map((registryPath) =>
      model({ registryPath, addon: 'audiogen', engine: 'audiogen-ggml' })
    )
  ])
  const output = generateModelsFileContent(grouped)

  t.alike(
    catalogModels(output).map((entry) => entry.registryPath),
    [primary.registryPath, ...paths]
  )
  t.is(
    (output.match(/export const \w+ = \{/g) || []).length,
    1,
    'only the GGUF has a public constant'
  )
  t.alike(
    catalogModels(output).map(({ name }) => name),
    [
      'AUDIOGEN_ACESTEP_V15_TURBO_F16',
      'AUDIOGEN_VAE_DECODER_MLPACKAGE_MANIFEST_JSON',
      'AUDIOGEN_VAE_DECODER_MLPACKAGE_DATA_COM_APPLE_COREML_MODEL_MLMODEL',
      'AUDIOGEN_VAE_DECODER_MLPACKAGE_DATA_COM_APPLE_COREML_WEIGHTS_WEIGHT_BIN',
      'AUDIOGEN_VAE_DECODER_MLMODELC_MODEL_MIL',
      'AUDIOGEN_VAE_DECODER_MLMODELC_WEIGHTS_WEIGHT_BIN'
    ]
  )
})

test('codegen keeps Bergamot metadata private and names it by language pack and build', (t) => {
  const pack = (directory: string, pair: string) => [
    model({
      registryPath: `registry/bergamot/${directory}/model.${pair}.intgemm.alphas.bin`,
      addon: 'nmt',
      engine: 'nmtcpp-translation'
    }),
    model({
      registryPath: `registry/bergamot/${directory}/metadata.json`,
      addon: 'nmt',
      engine: 'nmtcpp-translation'
    })
  ]
  const grouped = groupCompanionSets([
    ...pack('bergamot-azen/2025-12-18', 'azen'),
    ...pack('bergamot-been/2025-12-18', 'been')
  ])
  const names = (entries: ProcessedModel[]) =>
    catalogModels(generateModelsFileContent(entries)).map(({ name }) => name)
  const expected = [
    'BERGAMOT_AZ_EN',
    'BERGAMOT_AZEN_2025_12_18_METADATA',
    'BERGAMOT_BE_EN',
    'BERGAMOT_BEEN_2025_12_18_METADATA'
  ]

  t.alike(names(grouped), expected)
  t.alike(names(grouped.slice().reverse()), expected.slice().reverse())
  t.absent(/^export const \w+_METADATA =/m.test(generateModelsFileContent(grouped)))
})

function wanI2v(resolution: '480p' | '720p'): ProcessedModel {
  return model({
    registryPath: `city96/Wan2.1-I2V-14B-${resolution.toUpperCase()}-gguf/resolve/abc/wan2.1-i2v-14b-${resolution}-Q4_K_M.gguf`,
    modelId: `wan2.1-i2v-14b-${resolution}-Q4_K_M.gguf`,
    addon: 'diffusion',
    engine: 'sdcpp-generation',
    quantization: 'Q4_K_M',
    params: '14B',
    tags: ['generation', 'diffusion', 'video', resolution, 'wan']
  })
}

// Model constants, not the compatibility aliases that spread them.
function exportedNames(source: string): string[] {
  return [...source.matchAll(/^export const (\w+) = \{\n {2}name:/gm)].map((match) => match[1]!)
}

test('codegen names files that would share a name by what their filenames add', (t) => {
  const entries = [wanI2v('480p'), wanI2v('720p')]
  const expected = ['WAN2_1_I2V_14B_480P_Q4_K_M', 'WAN2_1_I2V_14B_720P_Q4_K_M']

  t.alike(exportedNames(generateModelsFileContent(entries)), expected)
  t.alike(
    exportedNames(generateModelsFileContent(entries.slice().reverse())),
    expected.slice().reverse(),
    'registry order does not decide which file gets which name'
  )
})

test('codegen prefers the registry tags that set clashing files apart over their filenames', (t) => {
  const doctr = (file: string, role: string) =>
    model({
      registryPath: `ocr/gguf/doctrf16/2026-05-15/${file}`,
      registrySource: 's3',
      modelId: file,
      addon: 'ocr',
      engine: 'ggml-ocr',
      quantization: '',
      params: '',
      tags: ['ocr', role, 'doctr']
    })
  const output = generateModelsFileContent([
    doctr('crnn_mobilenet_v3_small.gguf', 'recognizer'),
    doctr('db_mobilenet_v3_large.gguf', 'detector')
  ])

  t.alike(exportedNames(output), ['OCR_DOCTR_RECOGNIZER', 'OCR_DOCTR_DETECTOR'])
})

test('codegen fails on a name clash the filenames cannot settle, naming every path', (t) => {
  const tiny = (repo: string) =>
    model({
      registryPath: `${repo}/whisper.cpp/resolve/abc/ggml-tiny.bin`,
      modelId: 'ggml-tiny.bin',
      addon: 'whisper',
      engine: 'whispercpp-transcription',
      quantization: '',
      params: ''
    })

  t.exception(
    () => generateModelsFileContent([tiny('repo1'), tiny('repo2')]),
    /Model export name collision: WHISPER_TINY for repo1\/whisper\.cpp\/resolve\/abc\/ggml-tiny\.bin, repo2\/whisper\.cpp\/resolve\/abc\/ggml-tiny\.bin/
  )
})

test('codegen keeps a public name when only companion files share it', (t) => {
  const dir = 'qvac_models_compiled/chatterbox/mecab-ipadic/'
  const files = ['char.bin', 'dicrc', 'matrix.bin', 'mecabrc', 'sys.dic', 'unk.dic']
  const grouped = groupCompanionSets(
    files.map((file) =>
      model({
        registryPath: `${dir}${file}`,
        registrySource: 's3',
        modelId: file,
        addon: 'tts',
        engine: 'tts-ggml',
        quantization: '',
        params: '',
        tags: ['tts', 'chatterbox', 'mecab', 'ipadic', 'ja', 'dictionary']
      })
    )
  )
  const output = generateModelsFileContent(grouped)

  t.alike(
    catalogModels(output).map(({ name }) => name),
    [
      'TTS_MECAB_IPADIC_CHATTERBOX',
      'TTS_MECAB_IPADIC_CHATTERBOX_DICRC',
      'TTS_MECAB_IPADIC_CHATTERBOX_MATRIX',
      'TTS_MECAB_IPADIC_CHATTERBOX_MECABRC',
      'TTS_MECAB_IPADIC_CHATTERBOX_SYS',
      'TTS_MECAB_IPADIC_CHATTERBOX_UNK'
    ]
  )
  t.alike(exportedNames(output), ['TTS_MECAB_IPADIC_CHATTERBOX'])
})

test('codegen rejects an alias that points at another alias', (t) => {
  t.execution(() => assertAliasesPointAtConstants(MODEL_EXPORT_COMPATIBILITY_ALIASES))
  t.exception(
    () => assertAliasesPointAtConstants({ OLD: 'NEW', NEW: 'NEWER' }),
    /Compatibility alias OLD points to NEW, which is itself an alias; point it at NEWER/
  )
})

test('codegen never gives a retired name to another file', (t) => {
  const retired = model({
    registryPath: 'example/parakeet-0.6b-f16.gguf',
    modelId: 'parakeet-0.6b-f16.gguf',
    addon: 'parakeet',
    engine: 'parakeet-transcription',
    quantization: 'f16',
    params: '0.6B'
  })

  t.exception(
    () => generateModelsFileContent([retired]),
    /PARAKEET_0_6B_F16 for example\/parakeet-0\.6b-f16\.gguf is retired: it stays an alias of PARAKEET_NEMOTRON_0_6B_F16/
  )
})

test('codegen emits each compatibility alias as a deprecated copy of its constant', (t) => {
  const nemotron = model({
    registryPath: 'example/parakeet-nemotron-0.6b-f16.gguf',
    modelId: 'parakeet-nemotron-0.6b-f16.gguf',
    addon: 'parakeet',
    engine: 'parakeet-transcription',
    quantization: 'f16',
    params: '0.6B'
  })
  const output = generateModelsFileContent([nemotron])

  t.alike(exportedNames(output), ['PARAKEET_NEMOTRON_0_6B_F16'])
  t.ok(
    output.includes(
      '/** @deprecated Use `PARAKEET_NEMOTRON_0_6B_F16`. Loads the same model. */\nexport const PARAKEET_0_6B_F16 = {\n  ...PARAKEET_NEMOTRON_0_6B_F16,'
    ),
    'the alias spreads its constant under a deprecation notice'
  )
  t.absent(output.includes('PARAKEET_0_6B_Q8_0'), 'an alias whose model is absent is left out')
})
