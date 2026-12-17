import {
  decide,
  loadModel,
  LAYA_MULTILINGUAL_322M_Q8_0,
  type DecisionResult,
  type DecisionResponse,
  type DecideParams,
  type DecisionInfo,
  type LoadModelOptions
} from '@/index'

const questions = { refund: { type: 'noul' as const, instructions: 'Refund requested.' } }
const single: Promise<DecisionResult> & { requestId: string } = decide({
  modelId: 'laya',
  state: 'Refund',
  questions
})
const batch: Promise<DecisionResult[]> & { requestId: string } = decide({
  modelId: 'laya',
  states: ['Refund'],
  questions
})
const widened: DecideParams = {} as DecideParams
const union: Promise<DecisionResponse> = decide(widened)
const load: LoadModelOptions = {
  modelSrc: '/models/laya.gguf',
  modelType: 'llamacpp-decision',
  modelConfig: { device: 'cpu', threads: 0 }
}
const defaultLoad: LoadModelOptions = {
  modelSrc: '/models/laya.gguf',
  modelType: 'llamacpp-decision'
}
const configLoad: LoadModelOptions = {
  modelSrc: '/models/laya.gguf',
  modelType: 'llamacpp-decision',
  modelConfig: { threads: 0 }
}
const constantLoad: Promise<string> & { requestId: string } = loadModel({
  modelSrc: LAYA_MULTILINGUAL_322M_Q8_0,
  modelType: 'llamacpp-decision',
  modelConfig: { device: 'cpu' }
})
const projectorLoad: LoadModelOptions = {
  modelSrc: '/models/openjev.gguf',
  modelType: 'llamacpp-decision',
  modelConfig: { projectionModelSrc: '/models/mmproj.gguf', imageMaxMegapixels: 4, parallel: 2 }
}
const withFiles: Promise<DecisionResult> = decide({
  modelId: 'openjev',
  state: null,
  questions: { receipt: { type: 'choice', instructions: null, criteria: { paid: null } } },
  files: ['data:image/png;base64,AAAA']
})
const scoreLevels: DecisionInfo['scoreLevels'] = { min: 2, max: 10 }
void [single, batch, union, load, defaultLoad, configLoad, constantLoad, projectorLoad, withFiles]
void scoreLevels

const removedConfig: LoadModelOptions = {
  modelSrc: '/models/openjev.gguf',
  modelType: 'llamacpp-decision',
  // @ts-expect-error Upstream decision models take no flash attention setting.
  modelConfig: { flashAttention: 'off' }
}
void removedConfig
// @ts-expect-error Token budgets belonged to fabric-format Laya.
decide({ modelId: 'laya', state: 'Refund', questions, maxLen: 512 })

// @ts-expect-error A state and a batch cannot be sent together.
decide({ modelId: 'laya', state: 'Refund', states: ['Refund'], questions })
// @ts-expect-error The result of a batch is an array.
const wrong: Promise<DecisionResult> = decide({ modelId: 'laya', states: ['Refund'], questions })
void wrong
