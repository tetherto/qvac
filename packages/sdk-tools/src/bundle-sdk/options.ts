import type { BundleSdkOptions } from '@qvac/sdk/commands'

export type IosEngine = NonNullable<BundleSdkOptions['iosEngine']>
export type BackendSelection = NonNullable<BundleSdkOptions['backends']>
export type OtherWorker = NonNullable<BundleSdkOptions['otherWorkers']>[number]

/** The engines Bare Kit can run an iOS worker with. */
export const IOS_ENGINES = ['javascriptcore', 'v8'] as const satisfies readonly IosEngine[]

export class BundleOptionsError extends Error {
  readonly option: string

  constructor(option: string, message: string) {
    super(message)
    this.name = 'BundleOptionsError'
    this.option = option
  }
}

/**
 * The iOS engine to bundle with, or undefined for the SDK's default. Only a
 * React Native worker runs on iOS, so the flag is refused for another target
 * rather than ignored.
 */
export function iosEngineFor(
  target: string,
  iosEngine: IosEngine | undefined
): IosEngine | undefined {
  if (iosEngine !== undefined && target !== 'react-native') {
    throw new BundleOptionsError(
      '--ios-engine',
      `--ios-engine applies to --target react-native, not ${target}.`
    )
  }
  return iosEngine
}

/** The backends to keep per host from `--backends <host>=<backend>,...` values, or undefined without any. */
export function backendSelectionFor(values: string[]): BackendSelection | undefined {
  if (values.length === 0) return undefined
  const selection: BackendSelection = {}
  for (const value of values) {
    const separator = value.indexOf('=')
    const host = value.slice(0, separator).trim()
    const backends = value
      .slice(separator + 1)
      .split(',')
      .map((backend) => backend.trim())
      .filter((backend) => backend !== '')
    if (separator < 1 || host === '' || backends.length === 0) {
      throw new BundleOptionsError(
        '--backends',
        `--backends takes <host>=<backend>[,<backend>...], such as android-arm64=cpu,vulkan; got "${value}".`
      )
    }
    if (host in selection) {
      throw new BundleOptionsError('--backends', `--backends names ${host} more than once.`)
    }
    selection[host] = backends
  }
  return selection
}

function namedPath(option: string, example: string, value: string): [string, string] {
  const separator = value.indexOf('=')
  const name = value.slice(0, separator).trim()
  const target = value.slice(separator + 1).trim()
  if (separator < 1 || name === '' || target === '') {
    throw new BundleOptionsError(option, `${option} takes ${example}; got "${value}".`)
  }
  return [name, target]
}

/**
 * The app's other workers from `--other-worker <name>=<bundle path>` values,
 * with the folder each was bundled from when `--other-worker-root
 * <name>=<folder>` names one, or undefined without any.
 */
export function otherWorkersFor(
  values: string[],
  rootValues: string[] = []
): OtherWorker[] | undefined {
  const roots = new Map(
    rootValues.map((value) =>
      namedPath('--other-worker-root', '<name>=<folder>, such as sync=workers/sync', value)
    )
  )
  const workers = values.map((value) => {
    const [name, bundlePath] = namedPath(
      '--other-worker',
      '<name>=<bundle path>, such as sync=workers/sync/index.bundle',
      value
    )
    const root = roots.get(name)
    roots.delete(name)
    return root === undefined ? { name, bundlePath } : { name, bundlePath, root }
  })
  const [unknown] = roots.keys()
  if (unknown !== undefined) {
    throw new BundleOptionsError(
      '--other-worker-root',
      `--other-worker-root names worker "${unknown}", which no --other-worker names.`
    )
  }
  return workers.length === 0 ? undefined : workers
}
