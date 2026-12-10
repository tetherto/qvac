// Browser replacement for plugins/ops/translate.ts. LLM translation names
// languages with @qvac/langdetect-text, which the browser build does not include
// yet, so translate is refused before any work.
import { TranslationFailedError } from '@/errors/index'

export async function* translate(): AsyncGenerator<string, { modelExecutionMs: number }, unknown> {
  throw new TranslationFailedError('translation is not available in the browser yet')
}
