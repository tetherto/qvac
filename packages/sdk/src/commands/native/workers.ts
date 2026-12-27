import path from 'node:path'
import {
  collectLinkedPackages,
  findNativeConflicts,
  type LinkedPackage,
  type NativeConflict,
  type WorkerBundle
} from '@/commands/native/packages'

export interface CheckWorkerAddonsOptions {
  projectRoot?: string | undefined
  /** The bundle of every worker the app starts. */
  bundles: WorkerBundle[]
  hosts: string[]
}

export interface CheckWorkerAddonsResult {
  /** The native addon packages the workers link, with the workers that link each. */
  packages: LinkedPackage[]
  /** Libraries two packages ship under one name with different contents. */
  conflicts: NativeConflict[]
}

/**
 * The native addon packages the workers of one app link for `hosts`, and the
 * libraries that cannot coexist in it.
 */
export async function checkWorkerAddons(
  options: CheckWorkerAddonsOptions
): Promise<CheckWorkerAddonsResult> {
  const projectRoot = path.resolve(options.projectRoot ?? process.cwd())
  const packages = await collectLinkedPackages(projectRoot, options.bundles, options.hosts)
  return { packages, conflicts: await findNativeConflicts(packages, options.hosts) }
}
