import { createHmac, randomBytes } from 'node:crypto'

// Mirrors `qvac serve`'s unauthenticated identity route: the listener proves it
// holds the key for the port we dialed, so the key is never sent to a process
// that merely occupies that port.
const IDENTITY_PATH = '/qvac/identity'

function expectedProof(apiKey: string, nonce: string, port: number): string {
  return createHmac('sha256', apiKey)
    .update(`qvac-serve-identity-v1\n${port}\n${nonce}`)
    .digest('base64url')
}

export interface IdentityChallenge {
  readonly path: string
  isProvenBy(body: string): boolean
}

export function createIdentityChallenge(apiKey: string, port: number): IdentityChallenge {
  const nonce = randomBytes(32).toString('base64url')
  return {
    path: `${IDENTITY_PATH}?nonce=${nonce}`,
    isProvenBy(body) {
      try {
        const parsed = JSON.parse(body) as { proof?: unknown } | null
        return parsed?.proof === expectedProof(apiKey, nonce, port)
      } catch {
        return false
      }
    }
  }
}

// For a caller-supplied `fetch`, whose connections are out of our hands: the
// request that follows may travel on another connection than the challenge did.
export async function verifyServeIdentity(
  baseURL: string,
  apiKey: string,
  fetchImpl: typeof fetch,
  signal?: AbortSignal
): Promise<boolean> {
  const url = new URL(baseURL)
  const challenge = createIdentityChallenge(apiKey, url.port === '' ? 80 : Number(url.port))
  const res = await fetchImpl(`${url.origin}${challenge.path}`, {
    ...(signal === undefined ? {} : { signal })
  })
  if (!res.ok) return false
  return challenge.isProvenBy(await res.text())
}
