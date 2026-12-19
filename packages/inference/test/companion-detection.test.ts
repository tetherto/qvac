import test from 'brittle'
import { nameCatalogModels } from '@/models/update-models/codegen'
import { groupCompanionSets } from '@/models/update-models/companions'
import {
  TTS_COSYVOICE3_LLM_COSYVOICE_Q4_0,
  TTS_COSYVOICE3_LLM_COSYVOICE_Q8_0,
  getModelByPath
} from '@/models/registry'
import type { ProcessedModel } from '@/models/update-models/types'

function makeModel(overrides: Partial<ProcessedModel> & { registryPath: string }): ProcessedModel {
  return {
    registrySource: 'hf',
    modelId: overrides.registryPath.split('/').pop() || '',
    addon: 'parakeet',
    engine: 'parakeet-transcription',
    modelName: 'test',
    quantization: 'fp32',
    params: '',
    tags: [],
    expectedSize: 1000,
    sha256Checksum: 'abc123',
    blobCoreKey: 'key',
    blobBlockOffset: 0,
    blobBlockLength: 1,
    blobByteOffset: 0,
    ...overrides
  }
}

test('groupCompanionSets: pairs .onnx with _data companion', (t) => {
  const primary = makeModel({ registryPath: 'repo/model.onnx' })
  const data = makeModel({ registryPath: 'repo/model.onnx_data' })

  const result = groupCompanionSets([primary, data])

  t.ok(result[0]!.companionSet, 'primary has companionSet')
  t.is(result[0]!.companionSet!.primaryKey, 'modelPath')
  t.is(result[0]!.companionSet!.files.length, 2)
  t.is(result[0]!.companionSet!.files[0]!.primary, true)
  t.is(result[0]!.companionSet!.files[0]!.targetName, 'model.onnx')
  t.is(result[0]!.companionSet!.files[1]!.targetName, 'model.onnx_data')
  t.absent(result[0]!.isCompanionOnly)
  t.is(result[1]!.isCompanionOnly, true)
})

test('groupCompanionSets: pairs .onnx with .data companion', (t) => {
  const primary = makeModel({ registryPath: 'repo/encoder.onnx' })
  const data = makeModel({ registryPath: 'repo/encoder.onnx.data' })

  const result = groupCompanionSets([primary, data])

  t.ok(result[0]!.companionSet, 'primary has companionSet')
  t.is(result[0]!.companionSet!.files[1]!.targetName, 'encoder.onnx.data')
  t.is(result[1]!.isCompanionOnly, true)
})

test('groupCompanionSets: onnx without companion gets no companionSet', (t) => {
  const standalone = makeModel({ registryPath: 'repo/decoder.onnx' })

  const result = groupCompanionSets([standalone])

  t.absent(result[0]!.companionSet)
  t.absent(result[0]!.isCompanionOnly)
  t.is(result.length, 1)
})

test('groupCompanionSets: non-onnx files are skipped', (t) => {
  const gguf = makeModel({ registryPath: 'repo/model.gguf' })
  const bin = makeModel({ registryPath: 'repo/vocab.txt' })

  const result = groupCompanionSets([gguf, bin])

  t.absent(result[0]!.companionSet)
  t.absent(result[0]!.isCompanionOnly)
  t.absent(result[1]!.companionSet)
  t.absent(result[1]!.isCompanionOnly)
})

test('groupCompanionSets: cross-source models are not paired', (t) => {
  const primary = makeModel({
    registryPath: 'repo/model.onnx',
    registrySource: 'hf'
  })
  const data = makeModel({
    registryPath: 'repo/model.onnx_data',
    registrySource: 'github'
  })

  const result = groupCompanionSets([primary, data])

  t.absent(result[0]!.companionSet)
  t.absent(result[0]!.isCompanionOnly)
  t.absent(result[1]!.isCompanionOnly)
})

test('groupCompanionSets: setKey is deterministic', (t) => {
  const primary = makeModel({ registryPath: 'repo/model.onnx' })
  const data = makeModel({ registryPath: 'repo/model.onnx_data' })

  const result1 = groupCompanionSets([{ ...primary }, { ...data }])
  const result2 = groupCompanionSets([{ ...primary }, { ...data }])

  t.ok(result1[0]!.companionSet!.setKey)
  t.is(result1[0]!.companionSet!.setKey, result2[0]!.companionSet!.setKey)
  t.is(result1[0]!.companionSet!.setKey.length, 16)
})

// --- Bergamot companion detection ---

test('groupCompanionSets: bergamot shared vocab (4-file set)', (t) => {
  const dir = 'bergamot/bergamot-enfr/2025-01-01/'
  const model = makeModel({ registryPath: `${dir}model.enfr.intgemm.alphas.bin` })
  const lex = makeModel({ registryPath: `${dir}lex.50.50.enfr.s2t.bin` })
  const vocab = makeModel({ registryPath: `${dir}vocab.enfr.spm` })
  const meta = makeModel({ registryPath: `${dir}metadata.json` })

  const result = groupCompanionSets([model, lex, vocab, meta])

  t.ok(result[0]!.companionSet, 'primary has companionSet')
  t.is(result[0]!.companionSet!.primaryKey, 'modelPath')
  t.is(result[0]!.companionSet!.files.length, 4)
  t.is(result[0]!.companionSet!.files[0]!.primary, true)
  t.is(result[0]!.companionSet!.files[0]!.targetName, 'model.enfr.intgemm.alphas.bin')
  t.absent(result[0]!.isCompanionOnly)
  t.is(result[1]!.isCompanionOnly, true)
  t.is(result[2]!.isCompanionOnly, true)
  t.is(result[3]!.isCompanionOnly, true)

  const keys = result[0]!.companionSet!.files.map((f) => f.key)
  t.is(keys[0], 'modelPath')
  t.is(keys[1], 'lexPath')
  t.is(keys[2], 'sharedVocabPath')
  t.is(keys[3], 'metadataPath')
})

test('groupCompanionSets: bergamot split vocab CJK (5-file set)', (t) => {
  const dir = 'bergamot/bergamot-enja/2025-01-01/'
  const model = makeModel({ registryPath: `${dir}model.enja.intgemm.alphas.bin` })
  const lex = makeModel({ registryPath: `${dir}lex.50.50.enja.s2t.bin` })
  const srcVocab = makeModel({ registryPath: `${dir}srcvocab.enja.spm` })
  const trgVocab = makeModel({ registryPath: `${dir}trgvocab.enja.spm` })
  const meta = makeModel({ registryPath: `${dir}metadata.json` })

  const result = groupCompanionSets([model, lex, srcVocab, trgVocab, meta])

  t.ok(result[0]!.companionSet, 'primary has companionSet')
  t.is(result[0]!.companionSet!.files.length, 5)

  const keys = result[0]!.companionSet!.files.map((f) => f.key)
  t.ok(keys.includes('srcVocabPath'), 'has srcVocabPath')
  t.ok(keys.includes('dstVocabPath'), 'has dstVocabPath')
  t.is(result[2]!.isCompanionOnly, true)
  t.is(result[3]!.isCompanionOnly, true)
})

test('groupCompanionSets: bergamot no-vocab (3-file set)', (t) => {
  const dir = 'bergamot/bergamot-aren/2025-01-01/'
  const model = makeModel({ registryPath: `${dir}model.aren.intgemm.alphas.bin` })
  const lex = makeModel({ registryPath: `${dir}lex.50.50.aren.s2t.bin` })
  const meta = makeModel({ registryPath: `${dir}metadata.json` })

  const result = groupCompanionSets([model, lex, meta])

  t.ok(result[0]!.companionSet, 'primary has companionSet')
  t.is(result[0]!.companionSet!.files.length, 3)
})

test('groupCompanionSets: bergamot model without companions gets no set', (t) => {
  const model = makeModel({
    registryPath: 'bergamot/bergamot-xxxx/model.xxxx.intgemm.alphas.bin'
  })

  const result = groupCompanionSets([model])

  t.absent(result[0]!.companionSet)
  t.absent(result[0]!.isCompanionOnly)
})

// --- BCI companion detection ---

test('groupCompanionSets: bci windowed + embedder (2-file set)', (t) => {
  const dir = 'qvac_models_compiled/bci-whispercpp/2026-05-07/'
  const windowed = makeModel({
    registryPath: `${dir}ggml-bci-windowed.bin`,
    registrySource: 's3',
    addon: 'bci',
    engine: 'bci-whispercpp-transcription'
  })
  const embedder = makeModel({
    registryPath: `${dir}bci-embedder.bin`,
    registrySource: 's3',
    addon: 'bci',
    engine: 'bci-whispercpp-transcription'
  })

  const result = groupCompanionSets([windowed, embedder])

  t.ok(result[0]!.companionSet, 'primary has companionSet')
  t.is(result[0]!.companionSet!.primaryKey, 'modelPath')
  t.is(result[0]!.companionSet!.files.length, 2)
  t.is(result[0]!.companionSet!.files[0]!.primary, true)
  t.is(result[0]!.companionSet!.files[0]!.key, 'modelPath')
  t.is(result[0]!.companionSet!.files[0]!.targetName, 'ggml-bci-windowed.bin')
  t.is(result[0]!.companionSet!.files[1]!.key, 'embedderPath')
  t.is(result[0]!.companionSet!.files[1]!.targetName, 'bci-embedder.bin')
  t.absent(result[0]!.isCompanionOnly)
  t.is(result[1]!.isCompanionOnly, true)
})

test('groupCompanionSets: bci windowed without embedder gets no set', (t) => {
  const windowed = makeModel({
    registryPath: 'qvac_models_compiled/bci-whispercpp/2026-05-07/ggml-bci-windowed.bin',
    registrySource: 's3'
  })

  const result = groupCompanionSets([windowed])

  t.absent(result[0]!.companionSet)
  t.absent(result[0]!.isCompanionOnly)
})

test('groupCompanionSets: bci cross-source not paired', (t) => {
  const dir = 'qvac_models_compiled/bci-whispercpp/2026-05-07/'
  const windowed = makeModel({
    registryPath: `${dir}ggml-bci-windowed.bin`,
    registrySource: 's3'
  })
  const embedder = makeModel({
    registryPath: `${dir}bci-embedder.bin`,
    registrySource: 'github'
  })

  const result = groupCompanionSets([windowed, embedder])

  t.absent(result[0]!.companionSet)
  t.absent(result[1]!.isCompanionOnly)
})

test('groupCompanionSets: bergamot cross-source not paired', (t) => {
  const dir = 'bergamot/bergamot-enfr/2025-01-01/'
  const model = makeModel({
    registryPath: `${dir}model.enfr.intgemm.alphas.bin`,
    registrySource: 's3'
  })
  const lex = makeModel({
    registryPath: `${dir}lex.50.50.enfr.s2t.bin`,
    registrySource: 'github'
  })

  const result = groupCompanionSets([model, lex])

  t.absent(result[0]!.companionSet)
})

// --- CosyVoice3 companion detection ---

const COSYVOICE_DIR = 'qvac_models_compiled/ggml/cosy_voice/2026-07-23/'

function makeCosyvoiceSet() {
  return {
    llm: makeModel({
      registryPath: `${COSYVOICE_DIR}cosyvoice3-llm-q8_0.gguf`,
      registrySource: 's3',
      addon: 'tts',
      engine: 'tts-ggml'
    }),
    flow: makeModel({
      registryPath: `${COSYVOICE_DIR}cosyvoice3-flow-f32.gguf`,
      registrySource: 's3',
      addon: 'tts',
      engine: 'tts-ggml'
    }),
    hift: makeModel({
      registryPath: `${COSYVOICE_DIR}cosyvoice3-hift-f32.gguf`,
      registrySource: 's3',
      addon: 'tts',
      engine: 'tts-ggml'
    }),
    vocab: makeModel({
      registryPath: `${COSYVOICE_DIR}vocab.json`,
      registrySource: 's3',
      addon: 'tts',
      engine: 'tts-ggml'
    }),
    merges: makeModel({
      registryPath: `${COSYVOICE_DIR}merges.txt`,
      registrySource: 's3',
      addon: 'tts',
      engine: 'tts-ggml'
    }),
    voiceEn: makeModel({
      registryPath: `${COSYVOICE_DIR}voice-en.gguf`,
      registrySource: 's3',
      addon: 'tts',
      engine: 'tts-ggml'
    }),
    voiceZh: makeModel({
      registryPath: `${COSYVOICE_DIR}voice-zh-female.gguf`,
      registrySource: 's3',
      addon: 'tts',
      engine: 'tts-ggml'
    })
  }
}

test('groupCompanionSets: cosyvoice llm + directory companions (6-file set)', (t) => {
  const files = makeCosyvoiceSet()
  const result = groupCompanionSets([
    files.llm,
    files.flow,
    files.hift,
    files.vocab,
    files.merges,
    files.voiceEn,
    files.voiceZh
  ])

  t.ok(result[0]!.companionSet, 'primary has companionSet')
  t.is(result[0]!.companionSet!.primaryKey, 'modelPath')
  t.is(result[0]!.companionSet!.files.length, 6)
  t.is(result[0]!.companionSet!.files[0]!.primary, true)
  t.is(result[0]!.companionSet!.files[0]!.key, 'modelPath')
  t.is(result[0]!.companionSet!.files[0]!.targetName, 'cosyvoice3-llm-q8_0.gguf')
  t.absent(result[0]!.isCompanionOnly)

  const keys = result[0]!.companionSet!.files.map((f) => f.key)
  t.alike(keys, ['modelPath', 'flowPath', 'hiftPath', 'vocabPath', 'mergesPath', 'voicePath'])
  t.is(result[0]!.companionSet!.files[5]!.targetName, 'voice.gguf')
  t.is(result[0]!.companionSet!.files[5]!.registryPath, `${COSYVOICE_DIR}voice-en.gguf`)

  t.absent(result[1]!.isCompanionOnly, 'flow stays a standalone catalog entry')
  t.absent(result[6]!.companionSet, 'extra voices are not pulled into the set')
  t.absent(result[6]!.isCompanionOnly)
})

test('groupCompanionSets: cosyvoice llm without companions gets no set', (t) => {
  const llm = makeModel({
    registryPath: `${COSYVOICE_DIR}cosyvoice3-llm-q8_0.gguf`,
    registrySource: 's3'
  })

  const result = groupCompanionSets([llm])

  t.absent(result[0]!.companionSet)
  t.absent(result[0]!.isCompanionOnly)
})

test('groupCompanionSets: cosyvoice cross-source not paired', (t) => {
  const files = makeCosyvoiceSet()
  files.flow.registrySource = 'github'

  const result = groupCompanionSets([
    files.llm,
    files.flow,
    files.hift,
    files.vocab,
    files.merges,
    files.voiceEn
  ])

  t.absent(result[0]!.companionSet)
})

test('groupCompanionSets: cosyvoice llm outside /cosy_voice/ is skipped', (t) => {
  const files = makeCosyvoiceSet()
  files.llm.registryPath = 'other/cosyvoice3-llm-q8_0.gguf'
  files.flow.registryPath = 'other/cosyvoice3-flow-f32.gguf'
  files.hift.registryPath = 'other/cosyvoice3-hift-f32.gguf'
  files.vocab.registryPath = 'other/vocab.json'
  files.merges.registryPath = 'other/merges.txt'
  files.voiceEn.registryPath = 'other/voice-en.gguf'

  const result = groupCompanionSets([
    files.llm,
    files.flow,
    files.hift,
    files.vocab,
    files.merges,
    files.voiceEn
  ])

  t.absent(result[0]!.companionSet)
})

const COSYVOICE_LIGHT_DIR = 'qvac_models_compiled/ggml/cosy_voice/2026-09-21/'

function makeLightCosyvoiceSet() {
  const files = makeCosyvoiceSet()
  files.llm.registryPath = `${COSYVOICE_LIGHT_DIR}cosyvoice3-llm-q4_0.gguf`
  files.flow.registryPath = `${COSYVOICE_LIGHT_DIR}cosyvoice3-flow-q4_0.gguf`
  files.hift.registryPath = `${COSYVOICE_LIGHT_DIR}cosyvoice3-hift-f16.gguf`
  return [files.llm, files.flow, files.hift, files.vocab, files.merges, files.voiceEn]
}

test('groupCompanionSets: cosyvoice Q4 pairs lighter weights with compatible shared assets', (t) => {
  const light = makeLightCosyvoiceSet()
  const original = Object.values(makeCosyvoiceSet())
  const result = groupCompanionSets([...light, ...original])
  const set = result[0]!.companionSet!
  t.ok(set)
  t.is(set.files.length, 6)
  t.alike(
    set.files.map((file) => file.targetName),
    [
      'cosyvoice3-llm-q4_0.gguf',
      'cosyvoice3-flow-q4_0.gguf',
      'cosyvoice3-hift-f16.gguf',
      'vocab.json',
      'merges.txt',
      'voice.gguf'
    ]
  )
  t.alike(
    set.files.map((file) => file.registryPath),
    light.map((file) => file.registryPath)
  )
  t.alike(
    set.files.map((file) => file.sha256Checksum),
    light.map((file) => file.sha256Checksum)
  )
  t.ok(result[6]!.companionSet, 'original Q8/F32 set still resolves')
  t.not(set.setKey, result[6]!.companionSet!.setKey, 'variants have independent cache directories')
  const reversed = groupCompanionSets([...original.reverse(), ...makeLightCosyvoiceSet().reverse()])
  t.alike(
    reversed[reversed.length - 1]!.companionSet,
    set,
    'selection is independent of registry order'
  )
})

for (let missing = 1; missing < 6; missing++) {
  test(`groupCompanionSets: cosyvoice Q4 refuses missing required asset ${missing}`, (t) => {
    const files = makeLightCosyvoiceSet()
    files.splice(missing, 1)
    // The old weights must not silently replace a missing lighter component.
    const original = makeCosyvoiceSet()
    const result = groupCompanionSets([...files, original.flow, original.hift])
    t.absent(result[0]!.companionSet)
  })
}

test('groupCompanionSets: cosyvoice Q4 rejects assets from other releases or sources', (t) => {
  for (const index of [1, 2, 3, 4, 5]) {
    for (const crossSource of [true, false]) {
      const files = makeLightCosyvoiceSet()
      if (crossSource) {
        files[index]!.registrySource = 'hf'
      } else {
        files[index]!.registryPath = files[index]!.registryPath.replace(
          /2026-\d{2}-\d{2}/,
          '2099-01-01'
        )
      }
      t.absent(groupCompanionSets(files)[0]!.companionSet)
    }
  }
})

test('generated CosyVoice3 constants expose complete sets', (t) => {
  for (const model of [TTS_COSYVOICE3_LLM_COSYVOICE_Q4_0, TTS_COSYVOICE3_LLM_COSYVOICE_Q8_0]) {
    const set = getModelByPath(model.registryPath)!.companionSet!
    t.ok(set, `${model.name} has a companion set`)
    if (!set) continue
    t.is(set.files.length, 6)
    t.is(set.files.filter((file) => file.primary).length, 1)
    t.is(new Set(set.files.map((file) => file.targetName)).size, 6)
    for (const file of set.files) {
      const entry = getModelByPath(file.registryPath)
      t.ok(entry, `${file.targetName} remains addressable`)
      t.is(entry?.sha256Checksum, file.sha256Checksum)
      t.ok(file.expectedSize > 0)
      t.ok(file.blobCoreKey)
    }
  }
})

test('groupCompanionSets: Core ML bundle files do not become public model constants', (t) => {
  const model = makeModel({
    registryPath: 'qvac_models_compiled/ggml/parakeet/2026-05-11/parakeet-tdt-0.6b-v3.q8_0.gguf',
    registrySource: 's3'
  })
  const sidecar = makeModel({
    registryPath:
      'qvac_models_compiled/ggml/parakeet/2026-09-28/parakeet-tdt-0.6b-v3-encoder.mlmodelc/weights/weight.bin',
    registrySource: 's3'
  })

  const result = groupCompanionSets([model, sidecar])

  t.absent(result[0]!.isCompanionOnly)
  t.is(result[1]!.isCompanionOnly, true)
})

test('groupCompanionSets: Audio8 Core ML bundle components are companion-only', (t) => {
  const decoder = makeModel({
    registryPath: 'qvac_models_compiled/ggml/audio-8/2026-08-12/audio8-codec-decoder-q8_0.gguf',
    registrySource: 's3'
  })
  const weights = makeModel({
    registryPath:
      'qvac_models_compiled/ggml/audio8/2026-09-30/audio8-codec-decoder.mlmodelc/weights/weight.bin',
    registrySource: 's3'
  })
  const analytics = makeModel({
    registryPath:
      'qvac_models_compiled/ggml/audio8/2026-09-30/audio8-codec-decoder.mlmodelc/analytics/coremldata.bin',
    registrySource: 's3'
  })
  // A zipped bundle is a single downloadable file, not a bundle component.
  const zipped = makeModel({ registryPath: 'whisper/ggml-base-encoder.mlmodelc.zip' })

  const result = groupCompanionSets([decoder, weights, analytics, zipped])

  t.absent(result[0]!.isCompanionOnly, 'the GGUF stays a model constant')
  t.is(result[1]!.isCompanionOnly, true)
  t.is(result[2]!.isCompanionOnly, true)
  t.absent(result[3]!.isCompanionOnly)
})

test('groupCompanionSets: Core ML source packages are companion-only and archives stay standalone', (t) => {
  const components = [
    'vae-decoder.mlpackage/Manifest.json',
    'vae-decoder.mlpackage/Data/com.apple.CoreML/model.mlmodel',
    'vae-decoder.mlpackage/Data/com.apple.CoreML/weights/weight.bin'
  ]
  const standalone = ['model.gguf', 'encoder.mlmodelc.zip', 'vae-decoder.mlpackage.zip']
  for (const prefix of ['', 'acestep/']) {
    const result = groupCompanionSets(
      [...components, ...standalone].map((path) => makeModel({ registryPath: prefix + path }))
    )
    for (const entry of result.slice(0, components.length)) {
      t.is(entry.isCompanionOnly, true, entry.registryPath)
    }
    for (const entry of result.slice(components.length)) {
      t.absent(entry.isCompanionOnly, entry.registryPath)
    }
  }
})

test('WorldGround3D exports one complete conversion and never borrows a different projector', (t) => {
  const part = (file: string, dir = 'set1', registrySource = 'hf') =>
    makeModel({
      registryPath: dir + '/worldground3d-2b-' + file + '.gguf',
      registrySource,
      addon: 'classification',
      tags: ['grounding-3d', 'object-detection', 'worldground3d'],
      quantization: file === 'text-q8_0' ? 'q8_0' : 'f16',
      engine: 'ggml-object-pose'
    })
  const head = part('head-f16')
  const text = part('text-q8_0')
  const mixed = groupCompanionSets([
    head,
    text,
    part('mmproj-f16', 'set2'),
    part('mmproj-f16', 'set1', 'other')
  ])
  t.ok(mixed.every((row) => row.isCompanionOnly && !row.companionSet))
  const cleanPose = makeModel({
    registryPath: 'set1/cleanpose-real275-f16.gguf',
    engine: 'ggml-object-pose',
    addon: 'classification',
    quantization: 'f16'
  })
  const rows = groupCompanionSets([head, text, part('mmproj-f16'), cleanPose])
  t.alike(
    nameCatalogModels(rows)
      .filter((row) => !row.isCompanionOnly)
      .map((row) => row.name),
    ['WORLDGROUND3D_2B_HEAD_F16', 'CLEANPOSE_REAL275_F16']
  )
  t.alike(
    rows[0]?.companionSet?.files.map((file) => file.key),
    ['modelPath', 'textModelPath', 'mmprojPath']
  )
  t.alike(
    rows[0]?.companionSet?.files.map((file) => file.targetName),
    rows.slice(0, 3).map((row) => row.modelId)
  )
})
