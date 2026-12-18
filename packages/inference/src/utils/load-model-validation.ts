import { inferModelTypeFromModelSrc } from '@/schemas/model-src-utils'
import { ModelType, normalizeModelType } from '@/schemas/model-types'
import { CONVERSATION_MODEL_TYPE } from '@/schemas/conversation'
import { ModelSrcTypeMismatchError } from '@/errors/index'

/**
 * Model types whose `modelSrc` is a model of another engine, with the engines
 * they take. A conversation's `modelSrc` is its language model, which Fabric's
 * conversation loop loads like a llama.cpp completion model.
 */
const MODEL_SRC_TYPES_BY_MODEL_TYPE: Readonly<Record<string, readonly string[]>> = {
  [CONVERSATION_MODEL_TYPE]: [ModelType.llamacppCompletion]
}

/**
 * Whether a `modelSrc` of the canonical type `modelSrcType` loads as the
 * canonical `modelType`: the same type, or an engine `modelType` takes.
 */
export function modelSrcTypeLoadsAs(modelSrcType: string, modelType: string): boolean {
  return (
    modelSrcType === modelType ||
    (MODEL_SRC_TYPES_BY_MODEL_TYPE[modelType]?.includes(modelSrcType) ?? false)
  )
}

/**
 * Throws {@link ModelSrcTypeMismatchError} when explicit
 * `modelType` disagrees with the type inferred from `modelSrc`.
 * No-op when nothing can be inferred.
 */
export function assertModelSrcMatchesModelType(modelSrc: unknown, explicitModelType: string): void {
  const inferred = inferModelTypeFromModelSrc(modelSrc)
  if (!inferred) return
  const normalizedInferred = normalizeModelType(inferred)
  const normalizedExplicit = normalizeModelType(explicitModelType)
  if (!modelSrcTypeLoadsAs(normalizedInferred, normalizedExplicit)) {
    throw new ModelSrcTypeMismatchError(normalizedInferred, normalizedExplicit)
  }
}
