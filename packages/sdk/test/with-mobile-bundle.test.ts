import test from 'brittle'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  resolveAddonPlatformPackage,
  resolvePlatformPackageName
} from '@/commands/verify/platform-addons'
import {
  MOBILE_HOSTS,
  MOBILE_HOSTS_BY_PLATFORM,
  buildMobileBundle,
  iosEngineOf,
  mobileHostsForPlatform
} from '@/expo/plugins/withMobileBundle'
import { BackendSelectionRejectedError, HostPrebuildsMissingError } from '@/utils/errors-client'
import { installFakePackageManager, withPath } from './fixtures/fake-package-manager'
import {
  RUNTIME_ADDON_ANDROID_PACKAGE,
  RUNTIME_ADDON_IOS_PACKAGE,
  RUNTIME_ADDON_VERSION,
  SPLIT_ADDON_ANDROID_PACKAGE,
  SPLIT_ADDON_IOS_PACKAGE,
  SPLIT_ADDON_VERSION,
  bundledModules,
  createSplitAddonProject,
  declareAndroidBackends
} from './fixtures/split-addon-project'

test('mobileHostsForPlatform: each build target bundles and verifies only its own hosts', (t) => {
  t.alike(mobileHostsForPlatform('android'), ['android-arm64'])
  t.alike(mobileHostsForPlatform('ios'), ['ios-arm64', 'ios-arm64-simulator', 'ios-x64-simulator'])
  t.alike(Object.keys(MOBILE_HOSTS_BY_PLATFORM), ['android', 'ios'])
  t.exception(() => mobileHostsForPlatform('web'), /only supports android and ios/)
})

test('MOBILE_HOSTS: the shared bundle covers every mobile host', (t) => {
  t.alike(MOBILE_HOSTS, ['android-arm64', 'ios-arm64', 'ios-arm64-simulator', 'ios-x64-simulator'])
  t.alike(
    MOBILE_HOSTS,
    [...MOBILE_HOSTS_BY_PLATFORM.android, ...MOBILE_HOSTS_BY_PLATFORM.ios],
    'a dual-platform prebuild writes one bundle, so it must cover both platforms'
  )
})

test('resolvePlatformPackageName: reads slice names from #host-addon for hosts and build targets', (t) => {
  const hostAddon = hostAddonMap('@qvac/tts-ggml')
  t.is(resolvePlatformPackageName(hostAddon, 'android'), '@qvac/tts-ggml-android-arm64')
  t.is(resolvePlatformPackageName(hostAddon, 'android-arm64'), '@qvac/tts-ggml-android-arm64')
  t.is(resolvePlatformPackageName(hostAddon, 'ios'), '@qvac/tts-ggml-ios')
  t.is(resolvePlatformPackageName(hostAddon, 'ios-arm64'), '@qvac/tts-ggml-ios')
  t.is(resolvePlatformPackageName(hostAddon, 'ios-arm64-simulator'), '@qvac/tts-ggml-ios')
  t.is(resolvePlatformPackageName(hostAddon, 'darwin-arm64'), '@qvac/tts-ggml-darwin-arm64')
  t.is(resolvePlatformPackageName(hostAddon, 'linux-x64'), '@qvac/tts-ggml-linux-x64')
  t.is(
    resolvePlatformPackageName(hostAddonMap('@qvac/asr-ggml'), 'android-arm64'),
    '@qvac/asr-ggml-android-arm64'
  )
  t.is(
    resolvePlatformPackageName(hostAddonMap('@qvac/audiogen-ggml'), 'ios'),
    '@qvac/audiogen-ggml-ios'
  )
  t.is(
    resolveAddonPlatformPackage('@qvac/tts-ggml', hostAddon, 'android-arm64'),
    '@qvac/tts-ggml-android-arm64'
  )
  t.is(resolveAddonPlatformPackage('@qvac/other', hostAddon, 'android-arm64'), null)
  t.is(resolvePlatformPackageName(undefined, 'android-arm64'), null)
})

function androidPrebuildMod(projectRoot: string) {
  return {
    modRequest: { projectRoot, platform: 'android' }
  } as unknown as Parameters<typeof buildMobileBundle>[0]
}

const posixOnly = { skip: process.platform === 'win32' }

test(
  'buildMobileBundle: fails prebuild and names the missing platform package by default',
  posixOnly,
  async (t) => {
    const project = createSplitAddonProject(join('node_modules', '@qvac', 'sdk'))
    t.teardown(project.cleanup)
    const pm = installFakePackageManager(project.projectRoot, 'pnpm')

    let error: unknown
    try {
      await withPath(pm.binDir, () =>
        buildMobileBundle(androidPrebuildMod(project.projectRoot), {})
      )
    } catch (cause) {
      error = cause
    }

    t.ok(error instanceof HostPrebuildsMissingError, 'bundling fails')
    t.alike(
      (error as HostPrebuildsMissingError).dependencies,
      {
        [SPLIT_ADDON_ANDROID_PACKAGE]: SPLIT_ADDON_VERSION,
        [SPLIT_ADDON_IOS_PACKAGE]: SPLIT_ADDON_VERSION
      },
      'the failure names the exact pins to add for every host the shared bundle covers'
    )
    t.alike(pm.calls(), [], 'nothing is installed without the option')
  }
)

test(
  'buildMobileBundle: installMissingPrebuilds installs the packages of every mobile host',
  posixOnly,
  async (t) => {
    const project = createSplitAddonProject(join('node_modules', '@qvac', 'sdk'))
    t.teardown(project.cleanup)
    const pm = installFakePackageManager(project.projectRoot, 'pnpm')

    await withPath(pm.binDir, () =>
      buildMobileBundle(androidPrebuildMod(project.projectRoot), { installMissingPrebuilds: true })
    )

    t.alike(
      pm.calls(),
      [
        {
          cwd: project.projectRoot,
          args: [
            'add',
            '--save-exact',
            `${SPLIT_ADDON_ANDROID_PACKAGE}@${SPLIT_ADDON_VERSION}`,
            `${SPLIT_ADDON_IOS_PACKAGE}@${SPLIT_ADDON_VERSION}`
          ]
        }
      ],
      'the bundle is shared by both platforms, so an Android prebuild installs both'
    )
    t.ok(
      existsSync(join(project.sdkPath, 'dist', 'worker-mobile', 'index.bundle.mjs')),
      'the verified bundle is copied into the SDK'
    )
    t.ok(
      existsSync(join(project.sdkPath, 'dist', 'worker-mobile', 'index.js')),
      'the harness is copied beside it'
    )
  }
)

test(
  'buildMobileBundle: installMissingPrebuilds finds the SDK addon in a pnpm store',
  posixOnly,
  async (t) => {
    const project = createSplitAddonProject(join('node_modules', '@qvac', 'sdk'), {
      layout: 'pnpm'
    })
    t.teardown(project.cleanup)
    t.absent(
      existsSync(join(project.projectRoot, 'node_modules', '@qvac', 'fake-ggml')),
      'the addon is not in the top-level node_modules'
    )
    const pm = installFakePackageManager(project.projectRoot, 'pnpm')

    await withPath(pm.binDir, () =>
      buildMobileBundle(androidPrebuildMod(project.projectRoot), { installMissingPrebuilds: true })
    )

    t.alike(pm.calls(), [
      {
        cwd: project.projectRoot,
        args: [
          'add',
          '--save-exact',
          `${SPLIT_ADDON_ANDROID_PACKAGE}@${SPLIT_ADDON_VERSION}`,
          `${SPLIT_ADDON_IOS_PACKAGE}@${SPLIT_ADDON_VERSION}`
        ]
      }
    ])
  }
)

for (const layout of ['pnpm', 'hoisted'] as const) {
  test(
    `buildMobileBundle: installMissingPrebuilds covers an addon's split-addon dependency (${layout})`,
    posixOnly,
    async (t) => {
      const project = createSplitAddonProject(join('node_modules', '@qvac', 'sdk'), {
        layout,
        withRuntime: true
      })
      t.teardown(project.cleanup)
      t.absent(
        existsSync(join(project.projectRoot, 'node_modules', '@qvac', 'fake-runtime')),
        'the dependency is not in the top-level node_modules'
      )
      const pm = installFakePackageManager(project.projectRoot, 'pnpm')

      await withPath(pm.binDir, () =>
        buildMobileBundle(androidPrebuildMod(project.projectRoot), {
          installMissingPrebuilds: true
        })
      )

      t.alike(pm.calls(), [
        {
          cwd: project.projectRoot,
          args: [
            'add',
            '--save-exact',
            `${SPLIT_ADDON_ANDROID_PACKAGE}@${SPLIT_ADDON_VERSION}`,
            `${SPLIT_ADDON_IOS_PACKAGE}@${SPLIT_ADDON_VERSION}`,
            `${RUNTIME_ADDON_ANDROID_PACKAGE}@${RUNTIME_ADDON_VERSION}`,
            `${RUNTIME_ADDON_IOS_PACKAGE}@${RUNTIME_ADDON_VERSION}`
          ]
        }
      ])
    }
  )
}

test(
  'buildMobileBundle: the plugins option replaces the plugins of qvac.config',
  posixOnly,
  async (t) => {
    const project = createSplitAddonProject(join('node_modules', '@qvac', 'sdk'))
    t.teardown(project.cleanup)
    const pm = installFakePackageManager(project.projectRoot, 'pnpm')
    writeFileSync(
      project.configPath,
      JSON.stringify({ plugins: ['@qvac/sdk/whispercpp-transcription/plugin'] })
    )
    const prebuild = (options: Parameters<typeof buildMobileBundle>[1]) =>
      withPath(pm.binDir, () =>
        buildMobileBundle(androidPrebuildMod(project.projectRoot), {
          installMissingPrebuilds: true,
          ...options
        })
      )

    await t.exception(prebuild({}), 'the SDK of the project has no transcription plugin to bundle')

    await prebuild({ plugins: ['@qvac/sdk/llamacpp-completion/plugin'] })
    const modules = await bundledModules(project.projectRoot)
    t.ok(
      modules.some((module) => module.includes('llm-plugin.js')),
      'the bundle holds the plugin the option names'
    )
  }
)

test(
  'buildMobileBundle: applies the backend selection of the platform being built to the linked module',
  posixOnly,
  async (t) => {
    const project = createSplitAddonProject(join('node_modules', '@qvac', 'sdk'))
    t.teardown(project.cleanup)
    const pm = installFakePackageManager(project.projectRoot, 'pnpm')
    const prebuild = (options: Parameters<typeof buildMobileBundle>[1]) =>
      withPath(pm.binDir, () => buildMobileBundle(androidPrebuildMod(project.projectRoot), options))
    await prebuild({ installMissingPrebuilds: true })
    const libraries = declareAndroidBackends(project.projectRoot, ['cpu', 'vulkan'])
    const linked = (backend: string) =>
      existsSync(
        join(
          project.projectRoot,
          'android',
          'qvac-bare-kit',
          'src',
          'main',
          'addons',
          'arm64-v8a',
          libraries[backend]!
        )
      )

    await prebuild({})
    t.ok(linked('cpu') && linked('vulkan'), 'without a selection every backend is linked')

    let error: unknown
    try {
      await prebuild({ backends: { 'android-arm64': ['metal'] } })
    } catch (cause) {
      error = cause
    }
    t.ok(
      error instanceof BackendSelectionRejectedError,
      'a backend no package declares is rejected'
    )
    t.ok(linked('vulkan'), 'a rejected selection leaves the linked module as it was')

    // The iOS hosts are linked by the iOS prebuild, so their selection is not
    // applied, or rejected, here.
    await prebuild({ backends: { 'android-arm64': ['cpu'], 'ios-arm64': ['metal'] } })
    t.ok(linked('cpu'), 'the selected backend stays')
    t.absent(linked('vulkan'), 'the other backend is left out')
  }
)

function hostAddonMap(metaName: string) {
  return {
    linux: { x64: `${metaName}-linux-x64`, arm64: `${metaName}-linux-arm64` },
    darwin: { arm64: `${metaName}-darwin-arm64`, x64: `${metaName}-darwin-x64` },
    android: { arm64: `${metaName}-android-arm64` },
    ios: `${metaName}-ios`,
    default: './addon-unavailable.js'
  }
}

test('iosEngineOf: passes a known engine through and refuses an unknown one', (t) => {
  t.is(iosEngineOf({}), undefined)
  t.is(iosEngineOf({ iosEngine: 'v8' }), 'v8')
  t.is(iosEngineOf({ iosEngine: 'javascriptcore' }), 'javascriptcore')
  t.exception(
    () => iosEngineOf({ iosEngine: 'hermes' as never }),
    /iosEngine must be "javascriptcore" or "v8", got "hermes"/
  )
})
