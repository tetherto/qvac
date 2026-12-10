import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  embedInputTokenLimit,
  vectorConfigJson
} from '@/serve/extensions/openai/routes/vector-stores'

describe('vectorConfigJson', () => {
  it('ignores load options that do not change the vectors', () => {
    const base = vectorConfigJson({ pooling: 'mean' })
    assert.equal(
      vectorConfigJson({
        pooling: 'mean',
        device: 'cpu',
        gpuLayers: 0,
        batchSize: 256,
        verbosity: 3,
        flashAttention: 'off'
      }),
      base
    )
  })

  it('changes when pooling, attention or normalization change', () => {
    const base = vectorConfigJson({ pooling: 'mean' })
    assert.notEqual(vectorConfigJson({ pooling: 'cls' }), base)
    assert.notEqual(vectorConfigJson({ pooling: 'mean', attention: 'causal' }), base)
    assert.notEqual(vectorConfigJson({ pooling: 'mean', embdNormalize: 0 }), base)
  })

  it('does not depend on key order', () => {
    assert.equal(
      vectorConfigJson({ embdNormalize: 2, pooling: 'mean' }),
      vectorConfigJson({ pooling: 'mean', embdNormalize: 2 })
    )
  })
})

describe('embedInputTokenLimit', () => {
  it('is the smaller of the loaded context and the batch size', () => {
    assert.equal(embedInputTokenLimit({}, 512), 512)
    assert.equal(embedInputTokenLimit({}, 2048), 1024)
    assert.equal(embedInputTokenLimit({ batchSize: 4096 }, 2048), 2048)
    assert.equal(embedInputTokenLimit({ batch_size: 256 }, 2048), 256)
  })

  it('falls back to the batch size when the context is unknown', () => {
    assert.equal(embedInputTokenLimit({}, undefined), 1024)
    assert.equal(embedInputTokenLimit({ batchSize: 300 }, undefined), 300)
  })
})
