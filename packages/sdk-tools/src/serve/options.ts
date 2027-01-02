import type { CoreServeOptions } from '@/serve/core/config/options'
import type { OpenAIOptions } from '@/serve/extensions/openai/config'

/** The options of `serve` in `qvac.config.*`, with the ones of every extension. */
export interface ServeOptions extends CoreServeOptions {
  /** The options of the `openai` extension, which `--openai` mounts. */
  openai?: OpenAIOptions
}
