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
import { activeEntries, groupRegistryRows } from '../models/update-models/grouping.ts'
import type { ProcessedModel } from '../models/update-models/types.ts'

const HF_PREFIX = 'https://huggingface.co/'
const HF_SOURCE = 'hf'
const OLD_PATH = 'org/sd/resolve/rev1/sd-Q4_0.gguf'
const NEW_PATH = 'org/sd/resolve/rev1/sd-Q8_0.gguf'
const PUBLISHED_NAME = 'SD_1B_Q4_0'
const REASON = 'Norm scales at 4 bits */ drift.'

function makeModel(overrides: Partial<ProcessedModel> & { registryPath: string }): ProcessedModel {
  return {
    registrySource: HF_SOURCE,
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
    { name: publishedName, registryPath: OLD_PATH, registrySource: HF_SOURCE }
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

function bergamotFiles(entries: ProcessedModel[], root: string): string[] {
  const model = entries.find((m) => m.registryPath === `${root}model.enit.intgemm.alphas.bin`)!
  return model.companionSet!.files.map((f) => f.registryPath)
}

function shard(revision: string, index: number, deprecated = true): ProcessedModel {
  return makeModel({
    registryPath: `org/sd/resolve/${revision}/sd-Q4_0-0000${index}-of-00002.gguf`,
    quantization: 'Q4_0',
    deprecated,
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
      { name: instName!, registryPath: deprecatedInst.registryPath, registrySource: HF_SOURCE },
      { name: baseName!, registryPath: activeBase.registryPath, registrySource: HF_SOURCE }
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
      { name: instName!, registryPath: deprecatedInst.registryPath, registrySource: HF_SOURCE },
      { name: baseName!, registryPath: activeBase.registryPath, registrySource: HF_SOURCE }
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
      { name: instName!, registryPath: deprecatedInst.registryPath, registrySource: HF_SOURCE },
      { name: baseName!, registryPath: deprecatedBase.registryPath, registrySource: HF_SOURCE }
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
    [{ name: loneName, registryPath: deprecatedInst.registryPath, registrySource: HF_SOURCE }]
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
  const rows = [shard('rev1', 1), shard('rev1', 2), shard('rev2', 1), shard('rev2', 2)]
  const publishedPath = rows[2]!.registryPath

  const kept = keepPublishedDeprecated(
    groupRegistryRows(rows),
    [],
    [{ name: PUBLISHED_NAME, registryPath: publishedPath, registrySource: HF_SOURCE }]
  )

  assert.equal(kept.length, 1)
  assert.equal(kept[0]!.registryPath, publishedPath)
  assert.deepEqual(
    kept[0]!.shardMetadata?.map((s) => s.filename),
    [rows[2]!.modelId, rows[3]!.modelId],
    'only the published revision shards'
  )
})

test('deprecating either shard takes the whole model out of the active catalog', () => {
  for (const deprecatedIndex of [1, 2]) {
    const rows = [shard('rev1', 1, deprecatedIndex === 1), shard('rev1', 2, deprecatedIndex === 2)]
    const entries = groupRegistryRows(rows)

    const kept = keepPublishedDeprecated(entries, activeEntries(entries), [
      { name: PUBLISHED_NAME, registryPath: rows[0]!.registryPath, registrySource: HF_SOURCE }
    ])

    assert.deepEqual(activeEntries(entries), [], `shard ${deprecatedIndex} leaves no partial model`)
    assert.deepEqual(
      kept.map((m) => [m.name, m.shardMetadata?.length]),
      [[PUBLISHED_NAME, 2]],
      `shard ${deprecatedIndex} keeps one complete model`
    )
  }
})

test('a same-file revision that drops a naming tag takes over the name', () => {
  const deprecatedInst = makeModel({
    registryPath: 'org/sd/resolve/rev1/sd-Q4_0.gguf',
    quantization: 'Q4_0',
    tags: ['inst'],
    deprecated: true
  })
  const successor = makeModel({
    registryPath: 'org/sd/resolve/rev2/sd-Q4_0.gguf',
    quantization: 'Q4_0'
  })
  const publishedName = nameCatalogModels([deprecatedInst])[0]!.name

  const kept = keepPublishedDeprecated(
    [deprecatedInst, successor],
    [successor],
    [{ name: publishedName, registryPath: deprecatedInst.registryPath, registrySource: HF_SOURCE }]
  )

  assert.equal(kept.length, 0)
  assert.equal(nameCatalogModels([successor, ...kept])[0]!.name, publishedName)
})

test('a deprecated row elsewhere does not inherit a published name by path alone', () => {
  const onS3 = { ...deprecatedQ4(), registrySource: 's3' }

  const kept = keepPublishedDeprecated(
    [onS3, activeQ8()],
    [activeQ8()],
    [{ name: PUBLISHED_NAME, registryPath: OLD_PATH, registrySource: HF_SOURCE }]
  )

  assert.equal(kept.length, 0)
})

test('a deprecated ONNX data file does not displace the active companion choice', () => {
  const onnxPath = 'org/ocr/rev1/model.onnx'
  const activeData = `${onnxPath}.data`
  const deprecatedData = `${onnxPath}_data`
  const entries = groupRegistryRows([
    makeModel({ registryPath: onnxPath }),
    makeModel({ registryPath: activeData }),
    makeModel({ registryPath: deprecatedData, deprecated: true })
  ])
  const active = activeEntries(entries)
  const model = active.find((m) => m.registryPath === onnxPath)!
  const files = model.companionSet!.files.map((f) => f.registryPath)

  assert.ok(files.includes(activeData), 'the active data file stays selected')
  assert.ok(
    !active.some((m) => m.registryPath === deprecatedData),
    'the deprecated data file stays out'
  )
  assert.ok(
    active.find((m) => m.registryPath === activeData)!.isCompanionOnly,
    'the active data file stays a companion'
  )
})

test('an active translation model keeps a deprecated vocabulary it still needs', () => {
  const root = 'org/bergamot/rev1/'
  const vocab = `${root}vocab.enit.spm`
  const active = activeEntries(
    groupRegistryRows([
      makeModel({ registryPath: `${root}model.enit.intgemm.alphas.bin` }),
      makeModel({ registryPath: `${root}lex.50.50.enit.s2t.bin` }),
      makeModel({ registryPath: vocab, deprecated: true })
    ])
  )
  const files = bergamotFiles(active, root)

  assert.ok(files.includes(vocab), 'the set keeps the vocabulary')
  assert.ok(
    active.find((m) => m.registryPath === vocab)?.isCompanionOnly,
    'the vocabulary stays a companion'
  )
})

test('an active vocabulary pair is not joined by a deprecated shared vocabulary', () => {
  const root = 'org/bergamot/rev1/'
  const active = activeEntries(
    groupRegistryRows([
      makeModel({ registryPath: `${root}model.enit.intgemm.alphas.bin` }),
      makeModel({ registryPath: `${root}srcvocab.enit.spm` }),
      makeModel({ registryPath: `${root}trgvocab.enit.spm` }),
      makeModel({ registryPath: `${root}vocab.enit.spm`, deprecated: true })
    ])
  )
  const files = bergamotFiles(active, root)

  assert.ok(
    files.includes(`${root}srcvocab.enit.spm`) && files.includes(`${root}trgvocab.enit.spm`),
    'the active pair stays'
  )
  assert.ok(!files.includes(`${root}vocab.enit.spm`), 'the deprecated shared vocabulary stays out')
})

test('replacedBy matches the registry source and decoded path', () => {
  const encoded = makeModel({ registryPath: 'org/sd/resolve/rev1/sd model-Q8_0.gguf' })
  const onS3 = makeModel({
    registryPath: 'models/sd/sd-F16.gguf',
    registrySource: 's3',
    quantization: 'F16'
  })
  const active = [encoded, onS3]
  const names = nameCatalogModels(active).map((m) => m.name)
  const replacedBy = [
    `${HF_PREFIX}org/sd/resolve/rev1/sd%20model-Q8_0.gguf`,
    's3:///models/sd/sd-F16.gguf'
  ]

  const replacements = replacedBy.map(
    (url) =>
      keepPublishedDeprecated([{ ...deprecatedQ4(), replacedBy: url }, ...active], active, [
        { name: PUBLISHED_NAME, registryPath: OLD_PATH, registrySource: HF_SOURCE }
      ])[0]!.deprecation?.replacement
  )

  assert.deepEqual(replacements, names)
})

test('a replacement deprecated in turn still names its retained constant', () => {
  const replacementName = 'SD_1B_Q8_0'
  const replacement = { ...activeQ8(), deprecated: true }

  const kept = keepPublishedDeprecated(
    [deprecatedQ4(), replacement],
    [],
    [
      { name: PUBLISHED_NAME, registryPath: OLD_PATH, registrySource: HF_SOURCE },
      { name: replacementName, registryPath: NEW_PATH, registrySource: HF_SOURCE }
    ]
  )

  assert.equal(
    kept.find((m) => m.registryPath === OLD_PATH)!.deprecation?.replacement,
    replacementName
  )
})

test('replacedBy does not match a row whose path is only a suffix of it', () => {
  const suffix = makeModel({ registryPath: NEW_PATH, tags: ['origin'] })
  const mirrored = makeModel({ registryPath: `mirror/${NEW_PATH}`, tags: ['mirror'] })
  const active = [suffix, mirrored]
  const mirroredName = nameCatalogModels(active)[1]!.name

  const kept = keepPublishedDeprecated(
    [{ ...deprecatedQ4(), replacedBy: `${HF_PREFIX}mirror/${NEW_PATH}` }, ...active],
    active,
    [{ name: PUBLISHED_NAME, registryPath: OLD_PATH, registrySource: HF_SOURCE }]
  )

  assert.equal(kept[0]!.deprecation?.replacement, mirroredName)
})

test('a row without an OpenAI endpoint cannot take over a published name', () => {
  const embedding = makeModel({
    registryPath: 'org/e/resolve/rev1/e-Q8_0.gguf',
    engine: 'llamacpp-embedding',
    deprecated: true
  })
  const reranker = makeModel({
    registryPath: 'org/e/resolve/rev2/e-Q8_0.gguf',
    engine: 'llamacpp-rerank'
  })
  const publishedName = nameCatalogModels([{ ...embedding, deprecated: false }])[0]!.name
  const entries = groupRegistryRows([embedding, reranker])
  const active = activeEntries(entries)

  const kept = keepPublishedDeprecated(entries, active, [
    { name: publishedName, registryPath: embedding.registryPath, registrySource: HF_SOURCE }
  ])

  assert.deepEqual(active, [], 'the reranker never reaches the catalog')
  assert.ok(
    generateModelsFileContent([...active, ...kept]).includes(`export const ${publishedName}`),
    'the embedding keeps its published export'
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
  const entries = groupRegistryRows([
    makeModel({ registryPath: onnxPath, deprecated: true }),
    makeModel({ registryPath: dataPath })
  ])
  const active = activeEntries(entries)

  const kept = keepPublishedDeprecated(entries, active, [
    { name: PUBLISHED_NAME, registryPath: onnxPath, registrySource: HF_SOURCE }
  ])
  const dataName = nameCatalogModels([...active, ...kept]).find(
    (m) => m.registryPath === dataPath
  )!.name

  assert.equal(kept.length, 1)
  assert.ok(
    kept[0]!.companionSet?.files.some((f) => f.registryPath === dataPath),
    'the active companion file stays in the retained set'
  )
  assert.deepEqual(
    active.map((m) => [m.registryPath, m.isCompanionOnly]),
    [[dataPath, true]],
    'the active companion file stays companion-only'
  )
  assert.ok(
    !generateModelsFileContent([...active, ...kept]).includes(`export const ${dataName}`),
    'the companion file is not exported on its own'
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
