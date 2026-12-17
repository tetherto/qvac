import path from 'bare-path'
import { appFolderName, getAppName } from '@/runtime/app-storage'
import { markSeedsRemoving } from '@/seeding/seed-list'

// The removal path of model files reaches seeding through here, so it does not
// load the seed stores' modules.

type RemovalListener = (appFolder: string) => Promise<void>

let listener: RemovalListener | null = null

/** Called after an app's seeded models were marked for removal. */
export function setSeedRemovalListener(next: RemovalListener | null): void {
  listener = next
}

/** A unit left an app's storage: stop seeding what the app seeded from it. */
export async function releaseSeedsOfUnit(
  appFolder: string,
  modelsDir: string,
  unit: string
): Promise<void> {
  const dir = path.resolve(modelsDir)
  const marked = markSeedsRemoving(
    appFolder,
    (record) => record.modelsDir === dir && record.units?.includes(unit) === true
  )
  if (marked > 0) await listener?.(appFolder)
}

/** A model file of this app outside the models folder was removed: stop seeding it. */
export async function releaseSeedsOfFile(filePath: string): Promise<void> {
  const appFolder = appFolderName(getAppName())
  const file = path.resolve(filePath)
  const marked = markSeedsRemoving(appFolder, (record) => record.filePath === file)
  if (marked > 0) await listener?.(appFolder)
}
