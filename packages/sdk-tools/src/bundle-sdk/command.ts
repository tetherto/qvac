import { Option, type Command } from 'commander'
import { collect } from '@/cli/options'
import { handleError } from '@/errors'
import { IOS_ENGINES, iosEngineFor, otherWorkersFor, type IosEngine } from '@/bundle-sdk/options'
import { sdkCommand } from '@/cli/command-name'

export function registerBundleCommand(program: Command): void {
  const bundleCmd = program
    .command('bundle')
    .description('Bundle QVAC artifacts; with none named, bundles the SDK')
    .addHelpText('after', () => `\nSDK bundle options: ${sdkCommand('bundle sdk --help')}`)

  // `sdk` is the default, so `bundle` alone bundles the SDK and `bundle sdk` keeps working.
  bundleCmd
    .command('sdk', { isDefault: true })
    .description('Generate a tree-shaken Bare worker bundle with selected plugins')
    .option('-c, --config <path>', 'Config file path (default: auto-detect qvac.config.*)')
    .option('--sdk-path <path>', 'Path to SDK package (default: auto-detect in node_modules)')
    .addOption(
      new Option(
        '--target <target>',
        'Where the worker runs: bare-sidecar for Node.js and Electron, react-native for Expo, pear-runtime for Pear'
      )
        .choices(['bare-sidecar', 'react-native', 'pear-runtime'])
        .default('bare-sidecar')
    )
    .addOption(
      new Option('--language <language>', 'Language of the app that starts the worker')
        .choices(['javascript', 'python'])
        .default('javascript')
    )
    .option(
      '--host <host>',
      'Host to bundle for (repeatable; default: this machine, or every phone host for --target react-native)',
      collect,
      []
    )
    .option('--defer <module>', 'Defer a module (repeatable)', collect, [])
    .option(
      '--plugin <specifier>',
      'Plugin to bundle, named as in plugins of the config file, whose list the flags replace (repeatable)',
      collect,
      []
    )
    .option(
      '--other-worker <name=bundle>',
      'Bundle of another worker of the app (repeatable); fails with NATIVE_DEPENDENCY_CONFLICT when it and the SDK worker ship different native libraries under one name',
      collect,
      []
    )
    .option(
      '--other-worker-root <name=folder>',
      'Folder another worker was bundled from, when it is not the project root (repeatable); without it, a worker whose packages are not installed under the project root fails with WorkerPackagesNotFoundError',
      collect,
      []
    )
    .addOption(
      new Option(
        '--ios-engine <engine>',
        'Engine the worker runs with on iOS, for --target react-native (default: javascriptcore); v8 needs the com.apple.developer.kernel.extended-virtual-addressing entitlement, which free Apple developer accounts cannot sign with'
      ).choices(IOS_ENGINES)
    )
    .option(
      '--no-install',
      'Do not install missing addon platform packages for mobile hosts into package.json'
    )
    .option('-q, --quiet', 'Minimal output')
    .option('-v, --verbose', 'Detailed output')
    .option('--offline', 'Skip GitHub and npm registry lookups in the engines.bare check')
    .action(
      async (options: {
        config?: string
        sdkPath?: string
        target: 'bare-sidecar' | 'react-native' | 'pear-runtime'
        language: 'javascript' | 'python'
        host: string[]
        defer: string[]
        plugin: string[]
        otherWorker: string[]
        otherWorkerRoot: string[]
        iosEngine?: IosEngine
        install: boolean
        quiet?: boolean
        verbose?: boolean
        offline?: boolean
      }) => {
        try {
          const iosEngine = iosEngineFor(options.target, options.iosEngine)
          const otherWorkers = otherWorkersFor(options.otherWorker, options.otherWorkerRoot)
          const { bundleSdk, HostPrebuildsInstallFailedError, HostPrebuildsInstallRefusedError } =
            await import('@/bundle-sdk/index')
          const bundleOptions = {
            projectRoot: process.cwd(),
            configPath: options.config,
            sdkPath: options.sdkPath,
            target: options.target,
            language: options.language,
            hosts: options.host.length > 0 ? options.host : undefined,
            defer: options.defer.length > 0 ? options.defer : undefined,
            plugins: options.plugin.length > 0 ? options.plugin : undefined,
            otherWorkers,
            iosEngine,
            quiet: options.quiet,
            verbose: options.verbose,
            network: options.offline !== true
          }

          try {
            const result = await bundleSdk({
              ...bundleOptions,
              installMissingPrebuilds: options.install
            })
            if (result.installedPrebuilds.length > 0 && !options.quiet) {
              console.log('📦 Installed addon platform packages:')
              for (const pkg of result.installedPrebuilds) {
                console.log(`   ${pkg.name}@${pkg.version} (${pkg.hosts.join(', ')})`)
              }
            }
          } catch (error: unknown) {
            if (
              !(error instanceof HostPrebuildsInstallRefusedError) &&
              !(error instanceof HostPrebuildsInstallFailedError)
            ) {
              throw error
            }
            // The install is a convenience: report what to add by hand and
            // bundle with what is installed. Without the packages, bundling
            // fails with HostPrebuildsMissingError naming the same pins.
            console.warn(`\n⚠️  ${error.message}\n`)
            console.warn(
              '   Bundling without installing them. Pass --no-install to skip this step.\n'
            )
            await bundleSdk(bundleOptions)
          }
        } catch (error: unknown) {
          handleError(error)
          process.exit(1)
        }
      }
    )
}
