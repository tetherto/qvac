import test from 'brittle'
import { decideRequestSchema, ModelType } from '@qvac/inference/surface'
import { PLUGIN_DECISION } from '@/plugin-ids'
import { buildContract } from '../scripts/contract/build-contract'
import { contractValidate } from './utils/contract-validator'

test('decisions are a typed unary method in the generated client contract', (t) => {
  const { manifest } = buildContract()
  const method = manifest.methods.find((method) => method.name === 'decide')
  t.is(method?.callShape, 'request-reply')
  const single = {
    type: 'decide',
    modelId: 'openjev',
    state: 'Refund',
    questions: {
      refund: { type: 'noul', instructions: 'Refund requested.' },
      receipt: { type: 'choice', instructions: null, criteria: { paid: null, unpaid: 'Due' } }
    },
    files: ['data:image/png;base64,AAAA'],
    requestId: 'decision-id'
  }
  t.is(decideRequestSchema.parse(single).requestId, 'decision-id')
  t.ok(contractValidate('decide.request', single).valid)
  const { state, ...base } = single
  t.ok(contractValidate('decide.request', { ...base, states: [state] }).valid)
  t.absent(contractValidate('decide.request', { ...single, states: [state] }).valid)
  t.ok(contractValidate('decide.request', { ...single, state: null }).valid)
  t.absent(contractValidate('decide.request', { ...single, maxLen: 512 }).valid)
  const refund = { type: 'noul', instructions: 'Refund requested.', optionOrder: [1, 0] }
  t.absent(contractValidate('decide.request', { ...single, questions: { refund } }).valid)
  t.ok(contractValidate('constants.ModelType', ModelType.llamacppDecision).valid)
  t.ok(contractValidate('constants.PluginId', PLUGIN_DECISION).valid)
})

test('decision loads accept omitted device in the generated client contract', (t) => {
  const load = {
    type: 'loadModel',
    modelSrc: '/models/openjev.gguf',
    modelType: ModelType.llamacppDecision
  }
  t.ok(contractValidate('loadModel.request', load).valid)
  t.ok(contractValidate('loadModel.request', { ...load, modelConfig: {} }).valid)
  t.ok(contractValidate('loadModel.request', { ...load, modelConfig: { device: 'cpu' } }).valid)
  const projector = { projectionModelSrc: '/models/mmproj.gguf', imageMaxMegapixels: 4 }
  t.ok(contractValidate('loadModel.request', { ...load, modelConfig: projector }).valid)
})

test('loaded decision models report their capabilities in the generated client contract', (t) => {
  const response = {
    type: 'getLoadedModelInfo',
    info: {
      modelId: 'decision',
      modelType: ModelType.llamacppDecision,
      handlers: ['decide'],
      loadedAt: new Date(0).toISOString(),
      decision: {
        decisionType: 'openjev',
        noul: 'probability',
        joint: false,
        sharedPrefix: true,
        images: true,
        audio: false,
        scoreLevels: { min: 2, max: 10 },
        score: 'expected_level',
        maxJsonDepth: 128,
        ctxSize: 4096,
        maxInputTokens: 1023,
        model: 'openjev.gguf'
      }
    }
  }
  t.ok(contractValidate('getLoadedModelInfo.response', response).valid)
  const unknownNoul = { ...response.info.decision, noul: 'rating' }
  t.absent(
    contractValidate('getLoadedModelInfo.response', {
      ...response,
      info: { ...response.info, decision: unknownNoul }
    }).valid
  )
})
