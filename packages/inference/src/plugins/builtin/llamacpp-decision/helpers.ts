import type {
  DecisionEngineConfig,
  DecisionEngineInfo,
  DecisionEngineQuestion,
  DecisionEngineRequest,
  DecisionEngineBatchRequest,
  DecisionEngineResult
} from '@qvac/decision-ggml'
import type {
  DecisionConfig,
  DecisionInfo,
  DecisionQuestion,
  DecisionRequest,
  DecisionResult
} from '@/schemas/index'

type NumericLike = `${number}`

export function transformDecisionConfig(
  config: DecisionConfig,
  projectionModelPath?: string
): DecisionEngineConfig {
  const numericKeys = {
    gpu_layers: config.gpuLayers,
    ctx_size: config.ctxSize,
    batch_size: config.batchSize,
    ubatch_size: config.ubatchSize,
    threads: config.threads,
    parallel: config.parallel,
    image_max_megapixels: config.imageMaxMegapixels,
    audio_max_seconds: config.audioMaxSeconds,
    verbosity: config.verbosity
  }
  // The addon rejects keys it does not know, so unset ones must not reach it.
  const native: DecisionEngineConfig = { device: config.device }
  for (const [key, value] of Object.entries(numericKeys)) {
    if (value !== undefined) native[key as keyof typeof numericKeys] = String(value) as NumericLike
  }
  if (projectionModelPath !== undefined) native.mmproj = projectionModelPath
  if (config.openclCacheDir !== undefined) native.openclCacheDir = config.openclCacheDir
  return native
}

function transformDecisionQuestion(question: DecisionQuestion): DecisionEngineQuestion {
  const instructions =
    question.instructions === undefined ? {} : { instructions: question.instructions }
  if (question.type === 'noul') {
    const { criteria } = question
    if (criteria === undefined) return { type: 'noul', ...instructions }
    return {
      type: 'noul',
      ...instructions,
      criteria:
        criteria === null
          ? null
          : {
              ...(criteria.true === undefined ? {} : { true: criteria.true }),
              ...(criteria.false === undefined ? {} : { false: criteria.false })
            }
    }
  }
  return question.type === 'choice'
    ? { type: 'choice', ...instructions, criteria: question.criteria }
    : { type: 'score', ...instructions, criteria: question.criteria }
}

export function transformDecisionRequest(
  request: DecisionRequest
): DecisionEngineRequest | DecisionEngineBatchRequest {
  const questions = Object.fromEntries(
    Object.entries(request.questions).map(([id, question]) => [
      id,
      transformDecisionQuestion(question)
    ])
  )
  const files = request.files === undefined ? {} : { files: request.files }
  return 'states' in request
    ? { states: request.states, questions, ...files }
    : { state: request.state, questions, ...files }
}

export function transformDecisionResult(result: DecisionEngineResult): DecisionResult {
  return {
    model: result.model,
    answers: result.answers,
    usage: {
      inputTokens: result.usage.input_tokens,
      outputTokens: result.usage.output_tokens
    }
  }
}

export function transformDecisionInfo(info: DecisionEngineInfo): DecisionInfo {
  return {
    decisionType: info.decision_type,
    noul: info.noul,
    joint: info.joint,
    sharedPrefix: info.shared_prefix,
    images: info.images,
    audio: info.audio,
    scoreLevels: info.score_levels,
    score: info.score,
    maxJsonDepth: info.max_json_depth,
    ctxSize: info.n_ctx,
    maxInputTokens: info.max_input_tokens,
    model: info.model
  }
}
