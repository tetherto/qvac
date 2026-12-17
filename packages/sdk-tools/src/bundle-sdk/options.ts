import type { BundleSdkOptions } from '@qvac/sdk/commands'

export type IosEngine = NonNullable<BundleSdkOptions['iosEngine']>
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

/** The app's other workers from `--other-worker <name>=<bundle path>` values, or undefined without any. */
export function otherWorkersFor(values: string[]): OtherWorker[] | undefined {
  if (values.length === 0) return undefined
  return values.map((value) => {
    const separator = value.indexOf('=')
    const name = value.slice(0, separator).trim()
    const bundlePath = value.slice(separator + 1).trim()
    if (separator < 1 || name === '' || bundlePath === '') {
      throw new BundleOptionsError(
        '--other-worker',
        `--other-worker takes <name>=<bundle path>, such as sync=workers/sync/index.bundle; got "${value}".`
      )
    }
    return { name, bundlePath }
  })
}
