let token: string | undefined

/**
 * The owner's Hugging Face access token. Held in memory only, for this start
 * of the runtime: it is never written to disk and no request returns it.
 */
export function setHuggingFaceToken(value: string | undefined): void {
  token = value
}

export function getHuggingFaceToken(): string | undefined {
  return token
}
