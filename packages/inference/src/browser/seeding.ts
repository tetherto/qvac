// Browser replacement for seeding/manager.ts. A page cannot announce on the
// swarm or keep a seed store, so every seeding call is refused where it starts,
// and the engine opens nothing at startup.
import type { SeedEntry } from '@/schemas/index'
import { SeedingNotSupportedError } from '@/errors/index'
import type {
  SeedingStatus,
  SeedModelContext,
  SeedModelParams,
  StopSeedingTarget
} from '@/seeding/manager'

export function startSeeding(): void {}

export async function closeSeeding(): Promise<void> {}

export async function seedModel(
  _params: SeedModelParams,
  _context: SeedModelContext = {}
): Promise<SeedEntry> {
  throw new SeedingNotSupportedError()
}

export async function stopSeeding(_target: StopSeedingTarget): Promise<number> {
  throw new SeedingNotSupportedError()
}

export function getSeedingStatus(): SeedingStatus {
  throw new SeedingNotSupportedError()
}

export async function resetSeedingForTest(): Promise<void> {}
