// The shapes the catalog shares with the SDK wire contract, declared here rather
// than imported from a client so the catalog compiles without one. Each JS executor
// that hands them to the SDK is type-checked against the SDK's own types, and the
// e2e tests using them fail when a value no longer matches the SDK.

/** The contract's `toolDialect` enum. */
export const TOOL_DIALECTS = [
  'hermes',
  'pythonic',
  'json',
  'harmony',
  'qwen35',
  'gemma4',
  'dsml',
  'inkling',
  'glm',
  'glimmer'
] as const
export type ToolDialect = (typeof TOOL_DIALECTS)[number]

/** The contract's `generationParams.reasoningEffort` enum. */
export const REASONING_EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number]

/** The contract's `constants.VectorIndexStorage`. */
export const VECTOR_INDEX_STORAGES = [
  'f32',
  'q8',
  'q4',
  'turbovec-q4',
  'turbovec-q3',
  'turbovec-q2'
] as const
export type VectorIndexStorage = (typeof VECTOR_INDEX_STORAGES)[number]

/** A decision state, question instruction or criterion: any JSON value. */
export type DecisionState = string | number | boolean | Record<string, unknown> | unknown[]

interface DecisionQuestionBase {
  instructions?: DecisionState | null
}

export type DecisionQuestion =
  | (DecisionQuestionBase & { type: 'choice'; criteria: Record<string, DecisionState | null> })
  | (DecisionQuestionBase & { type: 'score'; criteria: DecisionState[] })
  | (DecisionQuestionBase & {
      type: 'noul'
      criteria?: { true?: DecisionState | null; false?: DecisionState | null } | null
    })

interface DecisionFields {
  questions: Record<string, DecisionQuestion>
  files?: string[]
}

/** `decide.request` for one state, without the `modelId` a client adds. */
export type DecisionSingleRequest = DecisionFields & { state: DecisionState | null }

/** `decide.request` for a batch of states, without the `modelId` a client adds. */
export type DecisionBatchRequest = DecisionFields & { states: (DecisionState | null)[] }

export type DecisionAnswer =
  | {
      type: 'choice'
      choice: string
      probabilities: Record<string, number>
      confidence: number
    }
  | {
      type: 'score'
      score: number
      legend: Record<string, unknown>
      probabilities: Record<string, number>
      confidence: number
    }
  | { type: 'noul'; noul: number }

/** One result of `decide.response`. */
export interface DecisionResult {
  model: string
  answers: Record<string, DecisionAnswer>
  usage: {
    inputTokens: number
    outputTokens: number
  }
}
