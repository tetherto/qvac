import fs from 'node:fs'
import path from 'node:path'

// bare-stow names the modules it brings into a bundle (bare-stow-runtime,
// bare-signals) under this folder, but reads them from where it is installed.
const BARE_STOW_VENDOR = '/node_modules/.bare-stow/'

export interface BundlePaths {
  toPath(key: string): string
  toKey(file: string): string
}

/** The nearest folder from `dir` up that holds every vendored module, as bare-stow picks it. */
function findVendorRoot(files: string[], dir: string): string | undefined {
  for (let parent = path.dirname(dir); ; dir = parent, parent = path.dirname(dir)) {
    if (files.every((file) => fs.existsSync(path.join(dir, file)))) return dir
    if (parent === dir) return undefined
  }
}

/** Maps bundle keys to files under `root`, and bare-stow's vendored keys to its install. */
export function createBundlePaths(
  keys: Iterable<string>,
  root: string,
  findBareStowDir: () => string | undefined
): BundlePaths {
  const vendored = new Set<string>()
  for (const key of keys) {
    const index = key.indexOf(BARE_STOW_VENDOR)
    if (index !== -1) vendored.add(key.slice(index + BARE_STOW_VENDOR.length))
  }
  const bareStowDir = vendored.size > 0 ? findBareStowDir() : undefined
  const vendorRoot = bareStowDir && findVendorRoot([...vendored], bareStowDir)

  const keysByPath = new Map<string, string>()
  return {
    toPath(key) {
      const index = key.indexOf(BARE_STOW_VENDOR)
      const file =
        vendorRoot && index !== -1
          ? path.join(vendorRoot, key.slice(index + BARE_STOW_VENDOR.length))
          : path.join(root, key)
      keysByPath.set(file, key)
      return file
    },
    toKey(file) {
      return keysByPath.get(file) ?? '/' + path.relative(root, file).split(path.sep).join('/')
    }
  }
}
