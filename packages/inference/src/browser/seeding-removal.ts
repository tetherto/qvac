// Browser replacement for seeding/removal.ts: the browser seeds nothing, so a
// removed model has no seeding to stop.

export function setSeedRemovalListener(_listener: unknown): void {}

export async function releaseSeedsOfUnit(
  _appFolder: string,
  _modelsDir: string,
  _unit: string
): Promise<void> {}

export async function releaseSeedsOfFile(_filePath: string): Promise<void> {}
