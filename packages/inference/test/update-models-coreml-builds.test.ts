import test from 'brittle'
import { models as catalog } from '@/models/registry/models'
import { nameCatalogModels } from '@/models/update-models/codegen'
import { keepNewestCoremlBuilds } from '@/models/update-models/coreml-builds'
import type { ProcessedModel } from '@/models/update-models/types'

function model(registryPath: string, registrySource = 's3'): ProcessedModel {
  return {
    registryPath,
    registrySource,
    blobCoreKey: 'ab',
    blobBlockOffset: 0,
    blobBlockLength: 1,
    blobByteOffset: 0,
    modelId: registryPath.split('/').pop() || registryPath,
    addon: 'diffusion',
    expectedSize: 1,
    sha256Checksum: 'cd',
    engine: 'sdcpp-generation',
    modelName: '',
    quantization: '',
    params: '',
    tags: []
  }
}

const paths = (entries: ProcessedModel[]) => entries.map((entry) => entry.registryPath)

test('keepNewestCoremlBuilds keeps only the newest dated build of each bundle', (t) => {
  const entries = [
    model('sd/2026-11-19/unet.mlmodelc/model.mil'),
    model('sd/2026-11-19/unet.mlmodelc/weights/weight.bin'),
    model('sd/2026-11-19/vae.mlmodelc/model.mil'),
    model('sd/2026-11-30/unet.mlmodelc/model.mil'),
    model('sd/2026-11-30/unet.mlmodelc/weights/weight.bin'),
    model('sd/2026-11-19/sd-unet.gguf')
  ]

  t.alike(paths(keepNewestCoremlBuilds(entries)), [
    'sd/2026-11-19/vae.mlmodelc/model.mil',
    'sd/2026-11-30/unet.mlmodelc/model.mil',
    'sd/2026-11-30/unet.mlmodelc/weights/weight.bin',
    'sd/2026-11-19/sd-unet.gguf'
  ])
  t.alike(
    paths(keepNewestCoremlBuilds(entries.slice().reverse())),
    [
      'sd/2026-11-19/sd-unet.gguf',
      'sd/2026-11-30/unet.mlmodelc/weights/weight.bin',
      'sd/2026-11-30/unet.mlmodelc/model.mil',
      'sd/2026-11-19/vae.mlmodelc/model.mil'
    ],
    'the order of registry entries does not matter'
  )
})

test('Klein multifunction chunks keep their published names across the storage move', (t) => {
  const oldRoot = 'qvac_models_compiled/coreml/flux2-klein-4b/2026-12-03/klein4b_mf'
  const newRoot = 'qvac_models_compiled/ggml/flux2-klein-4b/2026-12-24/klein4b_mf'
  const rows = [1, 2, 3, 4, 5].flatMap((chunk) =>
    ['analytics/coremldata.bin', 'coremldata.bin', 'model.mil', 'weights/weight.bin'].map((file) =>
      model(`${oldRoot}/chunk${chunk}.mlmodelc/${file}`)
    )
  )
  const rebuilt = rows.map(({ registryPath }) =>
    model(registryPath.replace(`${oldRoot}/`, `${newRoot}/flux2_klein_4b_mf_`))
  )
  const kept = keepNewestCoremlBuilds([...rows, ...rebuilt])
  t.alike(paths(kept), paths(rebuilt))
  const names = (entries: ProcessedModel[]) => nameCatalogModels(entries).map((m) => m.name)
  t.alike(names(kept), names(rows))
  t.is(new Set(names(kept)).size, 20)
})

test('keepNewestCoremlBuilds tells bundles apart by directory and source', (t) => {
  const entries = [
    model('sd/2026-11-19/a/unet.mlmodelc/model.mil'),
    model('sd/2026-11-23/b/unet.mlmodelc/model.mil'),
    model('sd/2026-11-19/unet.mlpackage/Manifest.json'),
    model('sd/2026-11-23/unet.mlmodelc/model.mil'),
    model('sd/2026-11-19/unet.mlmodelc/model.mil', 'hf')
  ]

  t.alike(paths(keepNewestCoremlBuilds(entries)), paths(entries))
})

test('keepNewestCoremlBuilds rejects builds it cannot order', (t) => {
  t.exception(
    () =>
      keepNewestCoremlBuilds([
        model('qvac/sd/resolve/aaa/unet.mlmodelc/model.mil', 'hf'),
        model('qvac/sd/resolve/bbb/unet.mlmodelc/model.mil', 'hf')
      ]),
    /cannot be ordered: resolve\/aaa, resolve\/bbb/
  )
  t.exception(
    () =>
      keepNewestCoremlBuilds([
        model('sd/unet.mlmodelc/model.mil'),
        model('sd/2026-11-19/unet.mlmodelc/model.mil')
      ]),
    /cannot be ordered/
  )
})

test('keepNewestCoremlBuilds fails when layout.ts stages an older build', (t) => {
  const bundle = 'parakeet-tdt-0.6b-v3-encoder.mlmodelc/model.mil'
  const pinned = model(`qvac_models_compiled/ggml/parakeet/2026-09-28/${bundle}`)
  const newer = model(`qvac_models_compiled/ggml/parakeet/2026-12-10/${bundle}`)

  t.exception(
    () => keepNewestCoremlBuilds([pinned, newer]),
    /stages parakeet-tdt-0\.6b-v3-encoder from qvac_models_compiled\/ggml\/parakeet\/2026-09-28\/, but the newest build in the registry is 2026-12-10/
  )
  t.alike(paths(keepNewestCoremlBuilds([pinned])), [pinned.registryPath])
  t.alike(paths(keepNewestCoremlBuilds([])), [], 'an unpublished pinned bundle is not an error')
})

test('the catalog keeps the build each Core ML family stages from', (t) => {
  const entries = catalog.map((entry) => model(entry.registryPath, entry.registrySource))

  t.alike(paths(keepNewestCoremlBuilds(entries)), paths(entries))
})
