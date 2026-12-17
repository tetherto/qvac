import assert from 'node:assert/strict'
import test from 'node:test'

import {
  deprecationDoc,
  generateModelsFileContent,
  nameCatalogModels
} from '../models/update-models/codegen.ts'
import {
  changedDeprecationNotices,
  keepPublishedDeprecated,
  parseDeprecationNotices
} from '../models/update-models/deprecation.ts'
import type { ProcessedModel } from '../models/update-models/types.ts'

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

function deprecatedQ4(): ProcessedModel {
  return makeModel({
    registryPath: OLD_PATH,
    quantization: 'Q4_0',
    deprecated: true,
    replacedBy: `${HF_PREFIX}${NEW_PATH}`,
    deprecationReason: REASON
  })
}

function activeQ8(): ProcessedModel {
  return makeModel({ registryPath: NEW_PATH })
}

function keep(deprecatedRows: ProcessedModel[], active: ProcessedModel[], publishedName: string) {
  return keepPublishedDeprecated([...deprecatedRows, ...active], active, [
    { name: publishedName, registryPath: OLD_PATH }
  ])
}

function variant(tag: string, overrides: Partial<ProcessedModel> = {}): ProcessedModel {
  return makeModel({
    registryPath: `org/sd/resolve/rev1/sd-${tag}-Q4_0.gguf`,
    quantization: 'Q4_0',
    tags: [tag],
    ...overrides
  })
}

function variantInDirectory(tag: string, overrides: Partial<ProcessedModel> = {}): ProcessedModel {
  return makeModel({
    registryPath: `org/sd/resolve/rev1/${tag}/sd-Q4_0.gguf`,
    quantization: 'Q4_0',
    tags: [tag],
    ...overrides
  })
}

function deprecatedShard(revision: string, index: number): ProcessedModel {
  return makeModel({
    registryPath: `org/sd/resolve/${revision}/sd-Q4_0-0000${index}-of-00002.gguf`,
    quantization: 'Q4_0',
    deprecated: true,
    isShardPart: true,
    shardInfo: {
      isSharded: true,
      baseFilename: 'sd-Q4_0',
      currentShard: index,
      totalShards: 2,
      extension: '.gguf'
    }
  })
}

test('a published deprecated model keeps its name and points at its replacement', () => {
  const active = [activeQ8()]
  const replacement = nameCatalogModels(active)[0]!.name

  const kept = keep([deprecatedQ4()], active, PUBLISHED_NAME)

  assert.equal(kept.length, 1)
  assert.equal(kept[0]!.name, PUBLISHED_NAME)
  assert.equal(kept[0]!.registryPath, OLD_PATH, 'still loads the deprecated file')
  assert.deepEqual(kept[0]!.deprecation, { replacement, reason: REASON })
})

test('a deprecated model the catalog never published stays out', () => {
  const kept = keepPublishedDeprecated([deprecatedQ4(), activeQ8()], [activeQ8()], [])

  assert.equal(kept.length, 0)
})

test('a new revision of the same file takes over the name', () => {
  const successor = makeModel({
    registryPath: 'org/sd/resolve/rev2/sd-Q4_0.gguf',
    quantization: 'Q4_0'
  })
  const successorName = nameCatalogModels([successor])[0]!.name

  const kept = keep([deprecatedQ4()], [successor], successorName)

  assert.equal(kept.length, 0)
})

test('deprecating one of two models that share a base name keeps the other name', () => {
  const pair = [variant('inst'), variant('base')]
  const [instName, baseName] = nameCatalogModels(pair).map((m) => m.name)
  const deprecatedInst = variant('inst', { deprecated: true })
  const activeBase = variant('base')

  const kept = keepPublishedDeprecated(
    [deprecatedInst, activeBase],
    [activeBase],
    [
      { name: instName!, registryPath: deprecatedInst.registryPath },
      { name: baseName!, registryPath: activeBase.registryPath }
    ]
  )
  const names = nameCatalogModels([activeBase, ...kept]).map((m) => m.name)

  assert.notEqual(instName, baseName, 'the pair is told apart by its tags')
  assert.deepEqual(names, [baseName, instName], 'both published names survive the deprecation')
})

test('a same-named file in another directory does not take over a tagged name', () => {
  const pair = [variantInDirectory('inst'), variantInDirectory('base')]
  const [instName, baseName] = nameCatalogModels(pair).map((m) => m.name)
  const deprecatedInst = variantInDirectory('inst', { deprecated: true })
  const activeBase = variantInDirectory('base')

  const kept = keepPublishedDeprecated(
    [deprecatedInst, activeBase],
    [activeBase],
    [
      { name: instName!, registryPath: deprecatedInst.registryPath },
      { name: baseName!, registryPath: activeBase.registryPath }
    ]
  )
  const names = nameCatalogModels([activeBase, ...kept]).map((m) => m.name)

  assert.deepEqual(names, [baseName, instName], 'both published names survive the deprecation')
})

test('a new revision takes over its name while its deprecated sibling stays', () => {
  const pair = [variant('inst'), variant('base')]
  const [instName, baseName] = nameCatalogModels(pair).map((m) => m.name)
  const deprecatedInst = variant('inst', { deprecated: true })
  const deprecatedBase = variant('base', { deprecated: true })
  const newInst = variant('inst', { registryPath: 'org/sd/resolve/rev2/sd-inst-Q4_0.gguf' })

  const kept = keepPublishedDeprecated(
    [deprecatedInst, deprecatedBase, newInst],
    [newInst],
    [
      { name: instName!, registryPath: deprecatedInst.registryPath },
      { name: baseName!, registryPath: deprecatedBase.registryPath }
    ]
  )
  const named = nameCatalogModels([newInst, ...kept]).map((m) => [m.name, m.registryPath])

  assert.deepEqual(
    named,
    [
      [instName, newInst.registryPath],
      [baseName, deprecatedBase.registryPath]
    ],
    'the new revision takes the tagged name and the sibling keeps its own'
  )
})

test('a new revision that gains a tag leaves the old constant in place', () => {
  const lone = variant('inst')
  const loneName = nameCatalogModels([lone])[0]!.name
  const deprecatedInst = variant('inst', { deprecated: true })
  const newInst = variant('inst', { registryPath: 'org/sd/resolve/rev2/sd-inst-Q4_0.gguf' })
  const base = variant('base')

  const kept = keepPublishedDeprecated(
    [deprecatedInst, newInst, base],
    [newInst, base],
    [{ name: loneName, registryPath: deprecatedInst.registryPath }]
  )
  const named = nameCatalogModels([newInst, base, ...kept])
  const [newInstName, baseName] = nameCatalogModels([newInst, base]).map((m) => m.name)

  assert.deepEqual(
    named.map((m) => [m.name, m.registryPath]),
    [
      [newInstName, newInst.registryPath],
      [baseName, base.registryPath],
      [loneName, deprecatedInst.registryPath]
    ],
    'the published name stays on the deprecated file'
  )
})

test('each revision of a deprecated sharded model groups its own shards', () => {
  const rows = [
    deprecatedShard('rev1', 1),
    deprecatedShard('rev1', 2),
    deprecatedShard('rev2', 1),
    deprecatedShard('rev2', 2)
  ]
  const publishedPath = rows[2]!.registryPath

  const kept = keepPublishedDeprecated(
    rows,
    [],
    [{ name: PUBLISHED_NAME, registryPath: publishedPath }]
  )

  assert.equal(kept.length, 1)
  assert.equal(kept[0]!.registryPath, publishedPath)
  assert.deepEqual(
    kept[0]!.shardMetadata?.map((s) => s.filename),
    [rows[2]!.modelId, rows[3]!.modelId],
    'only the published revision shards'
  )
})

test('codegen keeps active names and marks the retained export deprecated', () => {
  const active = [activeQ8()]
  const activeName = nameCatalogModels(active)[0]!.name
  const kept = keep([deprecatedQ4()], active, PUBLISHED_NAME)

  const output = generateModelsFileContent([...active, ...kept])

  assert.ok(
    output.includes(`export const ${activeName}: ModelConstant<"chat">`),
    'active export keeps its name'
  )
  assert.ok(
    output.includes(
      `/** @deprecated Use \`${activeName}\`. Norm scales at 4 bits * / drift. */\nexport const ${PUBLISHED_NAME}: ModelConstant<"chat">`
    ),
    'retained export carries the deprecation notice'
  )
  assert.ok(output.includes(`registryPath: "${OLD_PATH}"`), 'catalog lists the deprecated file')
})

test('deprecationDoc without a replacement names the registry', () => {
  assert.equal(deprecationDoc({}), '/** @deprecated Deprecated in the model registry. */\n')
  assert.equal(deprecationDoc(undefined), '')
})

test('a retained model keeps the active files of its companion set', () => {
  const onnxPath = 'org/ocr/rev1/model.onnx'
  const dataPath = `${onnxPath}_data`
  const primary = makeModel({ registryPath: onnxPath, deprecated: true })
  const companion = makeModel({ registryPath: dataPath })

  const kept = keepPublishedDeprecated(
    [primary, companion],
    [companion],
    [{ name: PUBLISHED_NAME, registryPath: onnxPath }]
  )

  assert.equal(kept.length, 1)
  assert.ok(
    kept[0]!.companionSet?.files.some((f) => f.registryPath === dataPath),
    'the active companion file stays in the retained set'
  )
})

test('a new deprecation notice counts as a catalog change', () => {
  const active = [activeQ8()]
  const kept = keep([deprecatedQ4()], active, PUBLISHED_NAME)
  const named = nameCatalogModels([...active, ...kept])
  const regenerated = parseDeprecationNotices(generateModelsFileContent([...active, ...kept]))

  assert.deepEqual(changedDeprecationNotices(named, new Map()), [PUBLISHED_NAME])
  assert.deepEqual(changedDeprecationNotices(named, regenerated), [])
})
