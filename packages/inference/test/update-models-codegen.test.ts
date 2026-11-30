import test from 'brittle'
import { generateModelsFileContent } from '@/models/update-models/codegen'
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
      components.map(([, fileName]) => `PARAKEET_TRANSCRIBEPSY_250M_EU_${bundleName}_${fileName}`)
    )
  )
  t.alike(
    [...output.matchAll(/^export const (PARAKEET_\w+) =/gm)].map((match) => match[1]),
    ['PARAKEET_TRANSCRIBEPSY_250M_EU_Q8_0']
  )
})

test('codegen gives Stable Diffusion Core ML components stable bundle-qualified names', (t) => {
  const bundles = [
    ['2026-11-19/sd21base_unet_p6', '2026_11_19_SD21BASE_UNET_P6', true],
    ['2026-11-19/sdxs_tae_decoder', '2026_11_19_SDXS_TAE_DECODER', true],
    ['2026-11-19/sdxs_unet_fp16', '2026_11_19_SDXS_UNET_FP16', true],
    ['2026-11-19/taesd_decoder', '2026_11_19_TAESD_DECODER', true],
    [
      '2026-11-23/sdxl_unet_mixed/sdxl_unet_mixed_chunk1',
      '2026_11_23_SDXL_UNET_MIXED_SDXL_UNET_MIXED_CHUNK1',
      false
    ],
    [
      '2026-11-23/sdxl_unet_mixed/sdxl_unet_mixed_chunk2',
      '2026_11_23_SDXL_UNET_MIXED_SDXL_UNET_MIXED_CHUNK2',
      false
    ],
    [
      '2026-11-23/sdxl_unet_p6/sdxl_unet_p6_chunk1',
      '2026_11_23_SDXL_UNET_P6_SDXL_UNET_P6_CHUNK1',
      false
    ],
    [
      '2026-11-23/sdxl_unet_p6/sdxl_unet_p6_chunk2',
      '2026_11_23_SDXL_UNET_P6_SDXL_UNET_P6_CHUNK2',
      false
    ],
    ['2026-11-23/taesdxl_decoder_768', '2026_11_23_TAESDXL_DECODER_768', false]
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
      name: `QVAC_MODELS_COMPILED_GGML_STABLE_DIFFUSION_${prefix}_MLMODELC_${suffix}`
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

test('codegen keeps dated copies of a diffusion Core ML bundle distinct', (t) => {
  const grouped = groupCompanionSets(
    ['2026-11-19', '2026-11-30'].map((date) =>
      model({
        registryPath: `stable-diffusion/${date}/sd21base_unet_p6.mlmodelc/model.mil`,
        registrySource: 's3',
        addon: 'diffusion',
        engine: 'sdcpp-generation'
      })
    )
  )
  const names = (entries: ProcessedModel[]) =>
    catalogModels(generateModelsFileContent(entries)).map(({ name }) => name)
  const expected = [
    'STABLE_DIFFUSION_2026_11_19_SD21BASE_UNET_P6_MLMODELC_MODEL_MIL',
    'STABLE_DIFFUSION_2026_11_30_SD21BASE_UNET_P6_MLMODELC_MODEL_MIL'
  ]

  t.alike(names(grouped), expected)
  t.alike(names(grouped.slice().reverse()), expected.slice().reverse())
  t.alike(names(grouped.slice(0, 1)), expected.slice(0, 1))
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
  t.is(entry?.name, 'STABLE_DIFFUSION_SD21BASE_UNET_50_PRUNED_MLMODELC_MODEL_MIL')
})

test('codegen rejects a Core ML diffusion name collision before adding a numeric suffix', (t) => {
  const component = (registryPath: string) =>
    model({ registryPath, addon: 'diffusion', engine: 'sdcpp-generation' })
  const grouped = groupCompanionSets([
    component('org/sdxl/resolve/abc/sdxl-unet.mlmodelc/model.mil'),
    component('org/sdxl/resolve/abc/sdxl_unet.mlmodelc/model.mil')
  ])

  t.exception(
    () => generateModelsFileContent(grouped),
    /Core ML component name collision: ORG_SDXL_RESOLVE_ABC_SDXL_UNET_MLMODELC_MODEL_MIL.*sdxl_unet\.mlmodelc\/model\.mil/
  )
})

test('codegen catalogs Core ML source-package files without public model exports', (t) => {
  const paths = [
    'acestep/vae-decoder.mlpackage/Manifest.json',
    'acestep/vae-decoder.mlpackage/Data/com.apple.CoreML/model.mlmodel',
    'acestep/vae-decoder.mlpackage/Data/com.apple.CoreML/weights/weight.bin'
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
  t.absent(output.includes('export const AUDIOGEN_MANIFEST ='))
  t.absent(output.includes('export const AUDIOGEN_MODEL ='))
})
