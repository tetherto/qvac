import {
  inferModelTypeFromModelSrc,
  modelSrcTypeLoadsAs,
  normalizeModelType
} from '@qvac/inference/surface'
import { ModelSrcTypeMismatchError } from './errors-client'

/**
 * Throws {@link ModelSrcTypeMismatchError} when explicit
 * `modelType` disagrees with the type inferred from `modelSrc`.
 * No-op when nothing can be inferred. A conversation takes a completion
 * model's constant as its `modelSrc`.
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
