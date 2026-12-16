import assert from 'node:assert/strict'
import test from 'node:test'

import type { QVACModelEntry } from '@qvac/registry-client'

import { keepPublishedDeprecated } from '../models/update-models/deprecation.ts'
import {
  processRegistryModel,
  UnknownRegistryEngineError
} from '../models/update-models/processing.ts'
import { processRegistryModels } from '../models/update-models/registry.ts'
import {
  CANONICAL_ENGINES,
  ENGINE_TO_ADDON,
  getAddonFromEngine,
  getEndpointCategory,
  resolveCanonicalEngine,
  resolveRegistryEngine
} from '../models/update-models/schemas.ts'

function registryEntry(overrides: Partial<QVACModelEntry> & { deprecated?: boolean }) {
  return {
    path: 'qvac_models_compiled/ocr/gguf/easyocr/2026-05-14/latin_g2.gguf',
    source: 's3:///qvac_models_compiled/ocr/gguf/easyocr/2026-05-14/latin_g2.gguf',
    engine: '@qvac/ocr-ggml',
    license: 'Apache-2.0',
    name: 'latin_g2',
    sizeBytes: 1,
    sha256: 'deadbeef',
    blobBinding: { coreKey: 'ab', blockOffset: 0, blockLength: 1, byteOffset: 0, byteLength: 1 },
    ...overrides
  } as QVACModelEntry
}

test('deprecated registry rows keep their deprecation fields for the retention step', () => {
  const processed = processRegistryModel(
    registryEntry({
      deprecated: true,
      deprecatedAt: '2026-12-01T00:00:00.000Z',
      replacedBy: 's3:///qvac_models_compiled/ocr/gguf/easyocr/2026-05-15/latin_g3.gguf',
      deprecationReason: 'Superseded'
    } as Partial<QVACModelEntry>)
  )
  assert.ok(processed, 'deprecated rows reach collectModels, which decides what to keep')
  assert.equal(processed.deprecated, true)
  assert.equal(processed.deprecatedAt, '2026-12-01T00:00:00.000Z')
  assert.equal(
    processed.replacedBy,
    's3:///qvac_models_compiled/ocr/gguf/easyocr/2026-05-15/latin_g3.gguf'
  )
  assert.equal(processed.deprecationReason, 'Superseded')
})

test('live @qvac/ocr-ggml rows resolve to the ggml-ocr engine and ocr addon', () => {
  const processed = processRegistryModel(registryEntry({}))
  assert.ok(processed, 'live GGUF OCR row must not be skipped')
  assert.equal(processed.engine, 'ggml-ocr')
  assert.equal(processed.addon, 'ocr')
})

test('ONNX-era engine names stay resolvable as legacy aliases of ggml-ocr', () => {
  assert.equal(resolveCanonicalEngine('@qvac/ocr-onnx'), 'ggml-ocr')
  assert.equal(resolveCanonicalEngine('onnx-ocr'), 'ggml-ocr')
})

const MOSS_TRANSCRIBE_PATH =
  'qvac_models_compiled/ggml/openmoss/2026-10-01/moss-transcribe-diarize-q8_0.gguf'

test('@qvac/asr-ggml rows tagged moss-transcribe resolve to the MOSS transcription engine', () => {
  const processed = processRegistryModel(
    registryEntry({
      path: MOSS_TRANSCRIBE_PATH,
      engine: '@qvac/asr-ggml',
      tags: ['transcription', 'moss-transcribe']
    })
  )
  assert.ok(processed, 'tagged MOSS transcribe row must not be skipped')
  assert.equal(processed.engine, 'moss-transcribe')
  assert.equal(processed.addon, 'moss-transcribe')
  assert.equal(getEndpointCategory(processed.engine), 'transcription')
})

test('@qvac/asr-ggml needs the moss-transcribe tag: the package hosts more than one engine', () => {
  assert.equal(resolveRegistryEngine('@qvac/asr-ggml'), null)
  assert.equal(resolveRegistryEngine('@qvac/asr-ggml', ['transcription']), null)
  assert.throws(
    () =>
      processRegistryModel(
        registryEntry({ path: MOSS_TRANSCRIBE_PATH, engine: '@qvac/asr-ggml', tags: [] })
      ),
    UnknownRegistryEngineError
  )
})

test('an engine the mirror cannot resolve fails the row, naming engine, path and tags', () => {
  const path = 'qvac_models_compiled/ggml/example/2026-12-01/new-engine-q8_0.gguf'
  assert.throws(
    () =>
      processRegistryModel(
        registryEntry({ path, engine: '@qvac/new-engine', tags: ['transcription'] })
      ),
    (error: unknown) => {
      assert.ok(error instanceof UnknownRegistryEngineError)
      assert.equal(error.engine, '@qvac/new-engine')
      assert.equal(error.registryPath, path)
      assert.match(error.message, /"@qvac\/new-engine"/)
      assert.match(error.message, /new-engine-q8_0\.gguf/)
      assert.match(error.message, /tags: transcription/)
      return true
    }
  )
})

test('rows that never reach the catalog are skipped before the engine check', () => {
  assert.equal(
    processRegistryModel(registryEntry({ engine: '@qvac/retired-engine', deprecated: true })),
    null,
    'a deprecated row'
  )
  assert.equal(
    processRegistryModel(
      registryEntry({
        path: 'qvac_models_compiled/ggml/x/model.mlmodelc/weights/weight.bin',
        engine: '@qvac/retired-engine'
      })
    ),
    null,
    'a Core ML bundle component'
  )
})

test('a registry pass fails once, listing every row with an unresolved engine', () => {
  const rows = [
    registryEntry({}),
    registryEntry({ path: 'a/first-unknown.gguf', engine: '@qvac/first-unknown' }),
    registryEntry({ path: 'example/decision.gguf', engine: 'llamacpp-decision' }),
    registryEntry({ path: 'b/second-unknown.gguf', engine: 'second-unknown' })
  ]
  assert.throws(
    () => processRegistryModels(rows),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /^2 registry row\(s\)/)
      assert.match(error.message, /"@qvac\/first-unknown" for a\/first-unknown\.gguf/)
      assert.match(error.message, /"second-unknown" for b\/second-unknown\.gguf/)
      assert.doesNotMatch(error.message, /llamacpp-decision/)
      return true
    }
  )
  assert.equal(
    processRegistryModels([rows[0]!, rows[2]!]).length,
    2,
    'known engines pass, with or without an AI SDK endpoint'
  )
})

test('an engine name wins over a moss-transcribe tag', () => {
  assert.equal(
    resolveRegistryEngine('whispercpp-transcription', ['moss-transcribe']),
    'whispercpp-transcription'
  )
  assert.equal(resolveRegistryEngine('moss-transcribe'), 'moss-transcribe')
})

test('every canonical engine maps to an addon', () => {
  assert.deepEqual(Object.keys(ENGINE_TO_ADDON).sort(), [...CANONICAL_ENGINES].sort())
  for (const engine of CANONICAL_ENGINES) assert.notEqual(resolveCanonicalEngine(engine), null)
})

test('only engines with an AI SDK interface get an endpoint category', () => {
  assert.equal(getEndpointCategory('whispercpp-transcription'), 'transcription')
  assert.equal(getEndpointCategory('parakeet-transcription'), 'transcription')
  assert.equal(getEndpointCategory('moss-transcribe'), 'transcription')
  for (const engine of [
    'bci-whispercpp-transcription',
    'llamacpp-decision',
    'llamacpp-rerank',
    'audiogen-ggml',
    'ggml-vla',
    'ggml-classification',
    'ggml-image-embedding',
    'ggml-stereo-depth',
    'ggml-instance-segmentation',
    'onnx-vad'
  ] as const) {
    assert.equal(getEndpointCategory(engine), null, engine)
  }
})

test('rerank loads through the embeddings addon but is not an embedding model', () => {
  assert.equal(getAddonFromEngine('llamacpp-rerank'), 'embeddings')
  assert.equal(getEndpointCategory('llamacpp-rerank'), null)
  assert.equal(getEndpointCategory('llamacpp-embedding'), 'embedding')
})

test('registry engines without an AI SDK interface resolve, then leave the catalog', () => {
  for (const [engine, canonical] of [
    ['llamacpp-decision', 'llamacpp-decision'],
    ['@qvac/audiogen', 'audiogen-ggml'],
    ['@qvac/audiogen-ggml', 'audiogen-ggml'],
    ['ggml-image-embedding', 'ggml-image-embedding']
  ] as const) {
    const processed = processRegistryModel(registryEntry({ path: 'example/model.gguf', engine }))
    assert.ok(processed, engine)
    assert.equal(processed.engine, canonical, engine)
    assert.equal(getEndpointCategory(processed.engine), null, engine)
  }
})

test('unknown engine strings cannot resolve through object prototypes', () => {
  for (const engine of ['constructor', 'toString', '__proto__', 'llamacpp-completon']) {
    assert.equal(resolveCanonicalEngine(engine), null, engine)
    assert.equal(resolveRegistryEngine(engine, ['moss-transcribe']), null, engine)
  }
})

for (const component of [
  'analytics/coremldata.bin',
  'coremldata.bin',
  'metadata.json',
  'model.mil',
  'weights/weight.bin'
]) {
  test(`Core ML bundle component is not a standalone model: ${component}`, () => {
    for (const prefix of ['', 'qvac_models_compiled/ggml/parakeet/']) {
      const processed = processRegistryModel(
        registryEntry({
          path: `${prefix}parakeet-encoder.mlmodelc/${component}`,
          engine: 'parakeet-transcription'
        })
      )
      assert.equal(processed, null)
    }
  })
}

test('Core ML filtering preserves primary models and standalone binary models', () => {
  for (const path of [
    'qvac_models_compiled/ggml/parakeet/parakeet.f16.gguf',
    'qvac_models_compiled/ggml/parakeet/encoder-model.onnx.data',
    'qvac_models_compiled/ggml/parakeet/weights.bin',
    'qvac_models_compiled/ggml/parakeet/encoder.mlmodelc.zip',
    'qvac_models_compiled/ggml/acestep/vae-decoder.mlpackage.zip'
  ]) {
    const processed = processRegistryModel(
      registryEntry({ path, engine: 'parakeet-transcription' })
    )
    assert.ok(processed, path)
    assert.equal(processed.registryPath, path)
    assert.equal(processed.addon, 'parakeet')
  }
})

for (const component of [
  'Manifest.json',
  'Data/com.apple.CoreML/model.mlmodel',
  'Data/com.apple.CoreML/weights/weight.bin'
]) {
  test(`Core ML source-package component is not a standalone model: ${component}`, () => {
    for (const prefix of ['', 'qvac_models_compiled/ggml/acestep/']) {
      const processed = processRegistryModel(
        registryEntry({
          path: `${prefix}vae-decoder.mlpackage/${component}`,
          engine: 'audiogen-ggml'
        })
      )
      assert.equal(processed, null)
    }
  })
}

test('a deprecated registry row with a published constant survives processing and retention', () => {
  const deprecatedRow = processRegistryModel(
    registryEntry({
      deprecated: true,
      deprecatedAt: '2026-12-01T00:00:00.000Z'
    } as Partial<QVACModelEntry>)
  )
  assert.ok(deprecatedRow)

  const kept = keepPublishedDeprecated(
    [deprecatedRow],
    [],
    [{ name: 'OCR_LATIN_G2', registryPath: deprecatedRow.registryPath }],
    new Date('2026-12-04T00:00:00.000Z')
  )

  assert.equal(kept.length, 1)
  assert.equal(kept[0]?.name, 'OCR_LATIN_G2')
  assert.equal(kept[0]?.registryPath, deprecatedRow.registryPath)
})
