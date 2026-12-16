import type { DecisionEngine } from '@qvac/decision-ggml'
import type { DecisionInfo } from '@/schemas/decision'
import { transformDecisionInfo } from './helpers'

/** The loaded decision model's capabilities, from the addon's `info()`. */
export function readDecisionInfo(model: unknown): DecisionInfo {
  return transformDecisionInfo((model as DecisionEngine).info())
}
