import { readSecretFile } from '@/serve/core/api-key'

export interface ServeHfTokenOptions {
  readonly hfTokenFile?: string | undefined
}

export interface ResolvedServeHfToken {
  readonly token: string | undefined
  readonly warning: string | undefined
}

/**
 * The Hugging Face access token serve downloads gated and private repositories
 * with: the file `--hf-token-file` names, otherwise the `HF_TOKEN` environment
 * variable. There is no option that takes the token itself, since argv is
 * visible to every local account.
 */
export function resolveServeHfToken(
  options: ServeHfTokenOptions,
  env: Record<string, string | undefined> = process.env
): ResolvedServeHfToken {
  if (options.hfTokenFile !== undefined) {
    const file = readSecretFile(options.hfTokenFile, {
      flag: '--hf-token-file',
      noun: 'Hugging Face token'
    })
    return { token: file.secret, warning: file.warning }
  }
  const fromEnv = env['HF_TOKEN']?.trim()
  return { token: fromEnv ? fromEnv : undefined, warning: undefined }
}

/**
 * The step that sets the token on the runtime before every load. The runtime
 * forgets it when its worker ends, and a load is the only request of serve's
 * that downloads. Undefined when no token is configured.
 */
export function hfTokenBeforeLoad(
  token: string | undefined,
  setToken: (token: string) => Promise<void>
): (() => Promise<void>) | undefined {
  if (token === undefined) return undefined
  return () => setToken(token)
}
