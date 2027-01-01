import type { QVACRegistryClient } from '@qvac/registry-client'
import type { AbortSignal } from 'bare-abort-controller'
import { ModelLoadFailedError } from '@/errors/index'

export interface AcquireRegistryClientOptions {
  signal?: AbortSignal | undefined
  cancelled?: () => Error
}

export function setRegistryShuttingDown(_value: boolean): void {}

export interface RegistryClientLease extends AsyncDisposable {
  readonly client: QVACRegistryClient
}

export async function acquireRegistryClient(
  _options: AcquireRegistryClientOptions = {}
): Promise<RegistryClientLease> {
  throw new ModelLoadFailedError(
    'The QVAC peer-to-peer registry is not available in the browser yet. Use a registry model served from Hugging Face, an HTTPS URL, or a browser file.'
  )
}

export async function closeRegistryClient(): Promise<void> {}

export function hasActiveRegistryClient(): boolean {
  return false
}
