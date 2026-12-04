import test from 'brittle'
import {
  deprecationDoc,
  generateModelsFileContent,
  nameCatalogModels
} from '@/models/update-models/codegen'
import {
  changedDeprecationNotices,
  DEPRECATION_WINDOW_DAYS,
  keepPublishedDeprecated,
  parseDeprecationNotices
} from '@/models/update-models/deprecation'
import type { ProcessedModel } from '@/models/update-models/types'

const NOW = new Date('2026-12-04T00:00:00.000Z')
const MS_PER_DAY = 24 * 60 * 60 * 1000
const RECENT = new Date(NOW.getTime() - MS_PER_DAY).toISOString()
const EXPIRED = new Date(NOW.getTime() - (DEPRECATION_WINDOW_DAYS + 1) * MS_PER_DAY).toISOString()
const HF_PREFIX = 'https://huggingface.co/'
const OLD_PATH = 'org/sd/resolve/rev1/sd-Q4_0.gguf'
const NEW_PATH = 'org/sd/resolve/rev1/sd-Q8_0.gguf'
const PUBLISHED_NAME = 'SD_1B_Q4_0'
const REASON = 'Norm scales at 4 bits */ drift.'

function makeModel(overrides: Partial<ProcessedModel> & { registryPath: string }): ProcessedModel {
  return {
    registrySource: 'hf',
    modelId: overrides.registryPath.split('/').pop() || '',
    addon: 'llm',
    engine: 'llamacpp-completion',
    modelName: 'sd',
    quantization: 'Q8_0',
    params: '1B',
    tags: [],
    expectedSize: 1000,
    sha256Checksum: overrides.registryPath,
    blobCoreKey: 'key',
    blobBlockOffset: 0,
    blobBlockLength: 1,
    blobByteOffset: 0,
    ...overrides
  }
}

function deprecatedQ4(deprecatedAt: string): ProcessedModel {
  return makeModel({
    registryPath: OLD_PATH,
    quantization: 'Q4_0',
    deprecated: true,
    deprecatedAt,
    replacedBy: `${HF_PREFIX}${NEW_PATH}`,
    deprecationReason: REASON
  })
}

function activeQ8(): ProcessedModel {
  return makeModel({ registryPath: NEW_PATH })
}

function keep(deprecatedRows: ProcessedModel[], active: ProcessedModel[], publishedName: string) {
  return keepPublishedDeprecated(
    [...deprecatedRows, ...active],
    active,
    [{ name: publishedName, registryPath: OLD_PATH }],
    NOW
  )
}

test('a published deprecated model keeps its name and points at its replacement', (t) => {
  const active = [activeQ8()]
  const replacement = nameCatalogModels(active)[0]!.name

  const kept = keep([deprecatedQ4(RECENT)], active, PUBLISHED_NAME)

  t.is(kept.length, 1)
  t.is(kept[0]!.name, PUBLISHED_NAME)
  t.is(kept[0]!.registryPath, OLD_PATH, 'still loads the deprecated file')
  t.alike(kept[0]!.deprecation, { replacement, reason: REASON })
})

test('a deprecated model the catalog never published stays out', (t) => {
  const kept = keepPublishedDeprecated([deprecatedQ4(RECENT), activeQ8()], [activeQ8()], [], NOW)

  t.is(kept.length, 0)
})

test('a deprecated model leaves when an active model takes its name', (t) => {
  const successor = makeModel({
    registryPath: 'org/sd/resolve/rev2/sd-Q4_0.gguf',
    quantization: 'Q4_0'
  })
  const successorName = nameCatalogModels([successor])[0]!.name

  const kept = keep([deprecatedQ4(RECENT)], [successor], successorName)

  t.is(kept.length, 0)
})

test('a deprecated model leaves once its deprecation window has passed', (t) => {
  const kept = keep([deprecatedQ4(EXPIRED)], [activeQ8()], PUBLISHED_NAME)

  t.is(kept.length, 0)
})

test('codegen keeps active names and marks the retained export deprecated', (t) => {
  const active = [activeQ8()]
  const activeName = nameCatalogModels(active)[0]!.name
  const kept = keep([deprecatedQ4(RECENT)], active, PUBLISHED_NAME)

  const output = generateModelsFileContent([...active, ...kept])

  t.ok(output.includes(`export const ${activeName} = {`), 'active export keeps its name')
  t.ok(
    output.includes(
      `/** @deprecated Use \`${activeName}\`. Norm scales at 4 bits * / drift. */\nexport const ${PUBLISHED_NAME} = {`
    ),
    'retained export carries the deprecation notice'
  )
  t.ok(output.includes(`registryPath: "${OLD_PATH}"`), 'catalog lists the deprecated file')
})

test('deprecationDoc without a replacement names the registry', (t) => {
  t.is(deprecationDoc({}), '/** @deprecated Deprecated in the model registry. */\n')
  t.is(deprecationDoc(undefined), '')
})

test('a retained model keeps the active files of its companion set', (t) => {
  const onnxPath = 'org/ocr/rev1/model.onnx'
  const dataPath = `${onnxPath}_data`
  const primary = makeModel({ registryPath: onnxPath, deprecated: true, deprecatedAt: RECENT })
  const companion = makeModel({ registryPath: dataPath })

  const kept = keepPublishedDeprecated(
    [primary, companion],
    [companion],
    [{ name: PUBLISHED_NAME, registryPath: onnxPath }],
    NOW
  )

  t.is(kept.length, 1)
  t.ok(
    kept[0]!.companionSet?.files.some((f) => f.registryPath === dataPath),
    'the active companion file stays in the retained set'
  )
})

test('a published deprecated model without a deprecation date stops the generator', (t) => {
  t.exception(() => keep([deprecatedQ4('')], [activeQ8()], PUBLISHED_NAME), /valid deprecatedAt/)
})

test('a new deprecation notice counts as a catalog change', (t) => {
  const active = [activeQ8()]
  const kept = keep([deprecatedQ4(RECENT)], active, PUBLISHED_NAME)
  const named = nameCatalogModels([...active, ...kept])
  const regenerated = parseDeprecationNotices(generateModelsFileContent([...active, ...kept]))

  t.alike(changedDeprecationNotices(named, new Map()), [PUBLISHED_NAME])
  t.alike(changedDeprecationNotices(named, regenerated), [])
})
