import { listPinnedCoremlBundles } from '../../utils/cache/layout'
import { COREML_BUNDLE_COMPONENT_RE } from './companions'
import type { ProcessedModel } from './types'

// The registry publishes each Core ML build in a directory of its own:
// `<storage>/<YYYY-MM-DD>/<bundle>.mlmodelc/…` on S3 and
// `<repo>/resolve/<revision>/<bundle>.mlmodelc/…` on Hugging Face. A rebuilt
// bundle goes into a new directory and the old one stays, because shipped SDKs
// pin its files. The catalog lists only the newest build of each bundle, so
// component names leave the build out.

const BUILD_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export interface CoremlComponentPath {
  /** The build's date or `resolve/<revision>`; undefined when the path has neither. */
  build: string | undefined
  /** Directories between the build directory and the bundle. */
  subdirs: string[]
  stem: string
  kind: string
  component: string
  /** The bundle's registry path with the build left out. */
  bundleKey: string
}

export function parseCoremlComponentPath(registryPath: string): CoremlComponentPath | undefined {
  // The Klein multifunction rebuild moved from coreml/ to ggml/ and prefixed
  // each chunk. Keep its original bundle identity and published component names
  // while the catalog still downloads from the exact registry path.
  const catalogPath = registryPath.replace(
    /^qvac_models_compiled\/ggml\/(flux2-klein-4b\/\d{4}-\d{2}-\d{2}\/klein4b_mf\/)flux2_klein_4b_mf_(chunk\d+\.mlmodelc\/)/,
    'qvac_models_compiled/coreml/$1$2'
  )
  const match = COREML_BUNDLE_COMPONENT_RE.exec(catalogPath)
  if (!match?.[1] || !match[2] || !match[3]) return undefined
  const [, stem, kind, component] = match
  const parents = catalogPath.slice(0, match.index).split('/').filter(Boolean)

  let buildAt = -1
  for (let i = parents.length - 1; i >= 0 && buildAt < 0; i--) {
    if (BUILD_DATE_RE.test(parents[i]!)) buildAt = i
  }
  let buildLength = 1
  if (buildAt < 0) {
    buildAt = parents.indexOf('resolve')
    buildLength = 2
  }
  // Without a build directory only the bundle identifies the component.
  const hasBuild = buildAt >= 0 && buildAt + buildLength <= parents.length
  const build = hasBuild ? parents.slice(buildAt, buildAt + buildLength).join('/') : undefined
  const storage = hasBuild ? parents.slice(0, buildAt) : parents
  const subdirs = hasBuild ? parents.slice(buildAt + buildLength) : []

  return {
    build,
    subdirs,
    stem,
    kind,
    component,
    bundleKey: [...storage, ...subdirs, `${stem}.${kind}`].join('/')
  }
}

function bundleSourceKey(source: string, bundleKey: string): string {
  return `${source}:${bundleKey}`
}

/**
 * Drops every Core ML component that is not from its bundle's newest build,
 * then checks that the build each family in `utils/cache/layout.ts` stages
 * from is the one the catalog keeps. Only dated builds can be ordered: a
 * bundle published under two revisions, or under a revision and a date, fails.
 */
export function keepNewestCoremlBuilds(models: ProcessedModel[]): ProcessedModel[] {
  const builds = new Map<string, Set<string | undefined>>()
  for (const model of models) {
    const parsed = parseCoremlComponentPath(model.registryPath)
    if (!parsed) continue
    const key = bundleSourceKey(model.registrySource, parsed.bundleKey)
    const known = builds.get(key) ?? new Set()
    known.add(parsed.build)
    builds.set(key, known)
  }

  const newest = new Map<string, string | undefined>()
  const superseded: string[] = []
  for (const [key, known] of builds) {
    const list = [...known]
    if (list.length === 1) {
      newest.set(key, list[0])
      continue
    }
    if (!list.every((build) => build !== undefined && BUILD_DATE_RE.test(build))) {
      throw new Error(
        `Core ML bundle ${key} is published in builds that cannot be ordered: ${list.join(', ')}. ` +
          'Publish rebuilds in a new dated directory.'
      )
    }
    const sorted = (list as string[]).sort()
    const latest = sorted[sorted.length - 1]
    newest.set(key, latest)
    superseded.push(`${key}: ${sorted.slice(0, -1).join(', ')} (keeping ${latest})`)
  }

  checkPinnedCoremlBuilds(newest)

  if (superseded.length > 0) {
    console.log(`\n⏭️  Skipped older builds of ${superseded.length} Core ML bundle(s)`)
    superseded.forEach((line) => console.log(`  - ${line}`))
  }

  return models.filter((model) => {
    const parsed = parseCoremlComponentPath(model.registryPath)
    if (!parsed) return true
    return newest.get(bundleSourceKey(model.registrySource, parsed.bundleKey)) === parsed.build
  })
}

function checkPinnedCoremlBuilds(newest: Map<string, string | undefined>): void {
  for (const { source, root, sourceName } of listPinnedCoremlBundles()) {
    const pinned = parseCoremlComponentPath(`${root}${sourceName}.mlmodelc/model.mil`)
    if (!pinned) continue
    const key = bundleSourceKey(source, pinned.bundleKey)
    // A bundle the registry has not published yet is not staged.
    if (!newest.has(key)) continue
    const kept = newest.get(key)
    if (kept !== pinned.build) {
      throw new Error(
        `utils/cache/layout.ts stages ${sourceName} from ${root}, but the newest build in the ` +
          `registry is ${kept ?? 'undated'}. Point the family's root at that build, with every ` +
          'bundle the family stages published there.'
      )
    }
  }
}
