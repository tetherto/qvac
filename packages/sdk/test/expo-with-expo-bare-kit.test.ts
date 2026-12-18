import test from 'brittle'
import type { ExportedConfig } from '@expo/config-plugins'
import type { ExpoConfig } from 'expo/config'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import {
  EXPO_BARE_KIT_WORKER,
  MOBILE_HOSTS,
  MOBILE_WORKER_ENTRY,
  qvacWorkerOptions
} from '@/expo/plugins/mobile-worker'
import withExpoBareKit, {
  expoBareKitBareStowDir,
  findExpoBareKit
} from '@/expo/plugins/withExpoBareKit'
import { installFakePackageManager, withPath } from './fixtures/fake-package-manager'
import { createSplitAddonProject, declareAndroidBackends } from './fixtures/split-addon-project'

const posixOnly = { skip: process.platform === 'win32' }

const CONFIG_PLUGINS = createRequire(import.meta.url).resolve('@expo/config-plugins')

const BARE_STOW = path.dirname(createRequire(import.meta.url).resolve('bare-stow/package'))

/**
 * Installs an expo-bare-kit under `root` that records each application's
 * options and, like the real one, adds its link mod on the first. The mod
 * records whether the SDK worker entry exists when it runs. Its bare-stow is
 * the SDK's, nested in its own node_modules.
 */
function installFakeExpoBareKit(root: string, version: string) {
  const dir = path.join(root, 'node_modules', 'expo-bare-kit')
  fs.mkdirSync(path.join(dir, 'node_modules'), { recursive: true })
  fs.symlinkSync(BARE_STOW, path.join(dir, 'node_modules', 'bare-stow'), 'junction')
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'expo-bare-kit', version, main: 'app.plugin.js' })
  )
  fs.writeFileSync(
    path.join(dir, 'app.plugin.js'),
    `const fs = require('fs')
const path = require('path')
const { withDangerousMod } = require(${JSON.stringify(CONFIG_PLUGINS)})

module.exports = function withBareKit(config, opts) {
  const recorded = config._internal.expoBareKit
  config._internal.expoBareKit = [...(recorded ?? []), opts]
  if (recorded !== undefined) return config
  return withDangerousMod(config, ['android', (mod) => {
    mod._internal.entryAtLink = fs.existsSync(
      path.join(mod.modRequest.projectRoot, ${JSON.stringify(MOBILE_WORKER_ENTRY)})
    )
    return mod
  }])
}
`
  )
  return dir
}

/** Writes the app's package.json, listing expo-bare-kit when `version` is given. */
function writeAppManifest(projectRoot: string, version?: string) {
  fs.mkdirSync(projectRoot, { recursive: true })
  fs.writeFileSync(
    path.join(projectRoot, 'package.json'),
    JSON.stringify({
      name: 'app',
      dependencies: version === undefined ? {} : { 'expo-bare-kit': version }
    })
  )
}

/** An app that depends on and installs expo-bare-kit `version`, returning where it is installed. */
function useExpoBareKit(projectRoot: string, version: string) {
  writeAppManifest(projectRoot, version)
  return installFakeExpoBareKit(projectRoot, version)
}

function appConfig(projectRoot: string): ExpoConfig {
  return { name: 'app', slug: 'app', _internal: { projectRoot } }
}

/** Runs the Android dangerous mods and then the finalized ones, in the order a prebuild does. */
async function runAndroidMods(config: ExportedConfig, projectRoot: string) {
  let result = config as ExpoConfig
  for (const modName of ['dangerous', 'finalized'] as const) {
    const mod = config.mods!.android![modName]
    if (mod === undefined) continue
    result = (await mod({
      ...result,
      modResults: null,
      modRequest: {
        projectRoot,
        platformProjectRoot: path.join(projectRoot, 'android'),
        platform: 'android',
        modName,
        introspect: false
      }
    } as never)) as ExpoConfig
  }
  return result
}

test('qvacWorkerOptions: the phone hosts, the SDK import map and its deferred modules', (t) => {
  const project = createSplitAddonProject(path.join('node_modules', '@qvac', 'sdk'))
  t.teardown(project.cleanup)

  const options = qvacWorkerOptions(project.projectRoot)

  t.alike(options.hosts, MOBILE_HOSTS)
  t.alike(options.defer, ['expo-file-system', 'react-native-bare-kit', '@qvac/sdk/worker.mobile'])
  t.alike(options, qvacWorkerOptions(project.projectRoot), 'every call gives equal options')
})

test('findExpoBareKit: finds the expo-bare-kit the app depends on', (t) => {
  const project = createSplitAddonProject(path.join('node_modules', '@qvac', 'sdk'))
  t.teardown(project.cleanup)

  t.is(findExpoBareKit(project.projectRoot), null)
  const dir = useExpoBareKit(project.projectRoot, '0.4.1')
  t.is(findExpoBareKit(project.projectRoot), dir)
})

test('findExpoBareKit: ignores an expo-bare-kit the app does not list', (t) => {
  const project = createSplitAddonProject(path.join('node_modules', '@qvac', 'sdk'))
  t.teardown(project.cleanup)
  const hoisted = installFakeExpoBareKit(project.projectRoot, '0.4.1')
  const app = path.join(project.projectRoot, 'apps', 'app')

  writeAppManifest(app)
  t.is(findExpoBareKit(app), null, 'a sibling app hoisted it to the workspace root')

  writeAppManifest(app, '0.4.1')
  t.is(findExpoBareKit(app), hoisted, 'the app lists it, installed at the workspace root')
})

test("expoBareKitBareStowDir: expo-bare-kit's own bare-stow, not the SDK's", (t) => {
  const project = createSplitAddonProject(path.join('node_modules', '@qvac', 'sdk'))
  t.teardown(project.cleanup)
  const expoBareKitDir = useExpoBareKit(project.projectRoot, '0.4.1')
  const ownBareStow = path.join(expoBareKitDir, 'node_modules', 'bare-stow')
  fs.rmSync(ownBareStow)
  fs.mkdirSync(ownBareStow)
  fs.writeFileSync(
    path.join(ownBareStow, 'package.json'),
    JSON.stringify({ name: 'bare-stow', version: '0.4.0' })
  )

  t.is(expoBareKitBareStowDir(expoBareKitDir), ownBareStow)
})

test('withExpoBareKit: adds the SDK worker to expo-bare-kit on JavaScriptCore by default', (t) => {
  const project = createSplitAddonProject(path.join('node_modules', '@qvac', 'sdk'))
  t.teardown(project.cleanup)
  const expoBareKitDir = useExpoBareKit(project.projectRoot, '0.4.1')

  const config = withExpoBareKit(appConfig(project.projectRoot), {
    projectRoot: project.projectRoot,
    expoBareKitDir
  })

  t.alike(config._internal!['expoBareKit'], [
    {
      workers: [[MOBILE_WORKER_ENTRY, qvacWorkerOptions(project.projectRoot)]],
      ios: { engine: 'javascriptcore' }
    }
  ])
})

test('withExpoBareKit: passes the iosEngine option to expo-bare-kit', (t) => {
  const project = createSplitAddonProject(path.join('node_modules', '@qvac', 'sdk'))
  t.teardown(project.cleanup)
  const expoBareKitDir = useExpoBareKit(project.projectRoot, '0.4.1')

  const config = withExpoBareKit(appConfig(project.projectRoot), {
    projectRoot: project.projectRoot,
    expoBareKitDir,
    iosEngine: 'v8'
  })

  t.alike((config._internal!['expoBareKit'] as { ios: unknown }[])[0]!.ios, { engine: 'v8' })
})

test('withExpoBareKit: refuses an expo-bare-kit older than 0.4.1', (t) => {
  const project = createSplitAddonProject(path.join('node_modules', '@qvac', 'sdk'))
  t.teardown(project.cleanup)
  const expoBareKitDir = useExpoBareKit(project.projectRoot, '0.4.0')

  t.exception(
    () =>
      withExpoBareKit(appConfig(project.projectRoot), {
        projectRoot: project.projectRoot,
        expoBareKitDir
      }),
    /needs 0\.4\.1 or later/
  )
})

test('withExpoBareKit: refuses a bare-stow older than 0.4.2 under expo-bare-kit', (t) => {
  const project = createSplitAddonProject(path.join('node_modules', '@qvac', 'sdk'))
  t.teardown(project.cleanup)
  const expoBareKitDir = useExpoBareKit(project.projectRoot, '0.4.1')
  const ownBareStow = path.join(expoBareKitDir, 'node_modules', 'bare-stow')
  fs.rmSync(ownBareStow)
  fs.mkdirSync(ownBareStow)
  fs.writeFileSync(
    path.join(ownBareStow, 'package.json'),
    JSON.stringify({ name: 'bare-stow', version: '0.4.1' })
  )

  t.exception(
    () =>
      withExpoBareKit(appConfig(project.projectRoot), {
        projectRoot: project.projectRoot,
        expoBareKitDir
      }),
    /bare-stow 0\.4\.1.*0\.4\.2 or later/
  )
})

for (const order of ['app first', 'SDK first'] as const) {
  test(
    `withExpoBareKit: writes the worker entry before expo-bare-kit links it (${order})`,
    posixOnly,
    async (t) => {
      const project = createSplitAddonProject(path.join('node_modules', '@qvac', 'sdk'))
      t.teardown(project.cleanup)
      const pm = installFakePackageManager(project.projectRoot, 'pnpm')
      const expoBareKitDir = useExpoBareKit(project.projectRoot, '0.4.1')
      const withExpoBareKitPlugin = createRequire(path.join(expoBareKitDir, 'package.json'))(
        './app.plugin.js'
      ) as (config: ExpoConfig, opts: unknown) => ExpoConfig
      const withApp = (config: ExpoConfig) => withExpoBareKitPlugin(config, { workers: ['app.js'] })
      const withSdk = (config: ExpoConfig) =>
        withExpoBareKit(config, {
          projectRoot: project.projectRoot,
          expoBareKitDir,
          installMissingPrebuilds: true
        })

      const configured =
        order === 'app first'
          ? withSdk(withApp(appConfig(project.projectRoot)))
          : withApp(withSdk(appConfig(project.projectRoot)))
      const result = await withPath(pm.binDir, () =>
        runAndroidMods(configured, project.projectRoot)
      )

      t.is(result._internal!['entryAtLink'], true)
      t.is(
        fs.readFileSync(path.join(project.sdkPath, 'dist', 'worker-mobile', 'index.js'), 'utf8'),
        `export { default } from '${EXPO_BARE_KIT_WORKER}'\n`,
        '@qvac/sdk/worker.mobile re-exports the worker expo-bare-kit packs'
      )
      t.absent(
        fs.existsSync(path.join(project.sdkPath, 'dist', 'worker-mobile', 'index.bundle.mjs')),
        'the SDK bundle is not shipped'
      )
      t.absent(
        fs.existsSync(path.join(project.projectRoot, 'android', 'qvac-bare-kit')),
        'the SDK adds no Bare Kit of its own'
      )
    }
  )
}

for (const iosEngine of [undefined, 'v8'] as const) {
  test(
    `withExpoBareKit: checks the worker on the engine expo-bare-kit packs it for (${iosEngine ?? 'default'})`,
    posixOnly,
    async (t) => {
      const project = createSplitAddonProject(path.join('node_modules', '@qvac', 'sdk'))
      t.teardown(project.cleanup)
      const pm = installFakePackageManager(project.projectRoot, 'pnpm')
      const expoBareKitDir = useExpoBareKit(project.projectRoot, '0.4.1')
      const configured = withExpoBareKit(appConfig(project.projectRoot), {
        projectRoot: project.projectRoot,
        expoBareKitDir,
        installMissingPrebuilds: true,
        ...(iosEngine !== undefined && { iosEngine })
      })
      await withPath(pm.binDir, () => runAndroidMods(configured, project.projectRoot))

      const bundle = fs.readFileSync(
        path.join(project.projectRoot, 'qvac', 'worker', 'index.bundle.mjs'),
        'utf8'
      )
      t.is(
        bundle.includes('export default function start'),
        iosEngine === 'v8',
        'JavaScriptCore converts the entry to CommonJS; V8 keeps it an ES module'
      )
    }
  )
}

test(
  'withExpoBareKit: applies the backend selection to the module expo-bare-kit links',
  posixOnly,
  async (t) => {
    const project = createSplitAddonProject(path.join('node_modules', '@qvac', 'sdk'))
    t.teardown(project.cleanup)
    const pm = installFakePackageManager(project.projectRoot, 'pnpm')
    const expoBareKitDir = useExpoBareKit(project.projectRoot, '0.4.1')
    const prebuild = (backends?: Record<string, string[]>) =>
      withPath(pm.binDir, () =>
        runAndroidMods(
          withExpoBareKit(appConfig(project.projectRoot), {
            projectRoot: project.projectRoot,
            expoBareKitDir,
            installMissingPrebuilds: true,
            ...(backends !== undefined && { backends })
          }),
          project.projectRoot
        )
      )
    await prebuild()
    const libraries = declareAndroidBackends(project.projectRoot, ['cpu', 'vulkan'])
    // The fake expo-bare-kit links nothing, so the test writes what its link would.
    const abiDir = path.join(
      project.projectRoot,
      'android',
      'bare-kit-addons',
      'src',
      'main',
      'addons',
      'arm64-v8a'
    )
    fs.mkdirSync(abiDir, { recursive: true })
    for (const library of Object.values(libraries)) fs.writeFileSync(path.join(abiDir, library), '')

    await t.exception(
      prebuild({ 'android-arm64': ['metal'] }),
      /no linked package declares metal/,
      'a backend no package declares fails the prebuild'
    )
    t.ok(fs.existsSync(path.join(abiDir, libraries['vulkan']!)), 'and removes nothing')

    await prebuild({ 'android-arm64': ['cpu'] })
    t.ok(fs.existsSync(path.join(abiDir, libraries['cpu']!)), 'the selected backend stays')
    t.absent(fs.existsSync(path.join(abiDir, libraries['vulkan']!)), 'the other is left out')
  }
)

test('withExpoBareKit: asks for a clean prebuild over the SDK Bare Kit module', async (t) => {
  const project = createSplitAddonProject(path.join('node_modules', '@qvac', 'sdk'))
  t.teardown(project.cleanup)
  const expoBareKitDir = useExpoBareKit(project.projectRoot, '0.4.1')
  fs.mkdirSync(path.join(project.projectRoot, 'android', 'qvac-bare-kit'), { recursive: true })

  const configured = withExpoBareKit(appConfig(project.projectRoot), {
    projectRoot: project.projectRoot,
    expoBareKitDir
  })

  await t.exception(runAndroidMods(configured, project.projectRoot), /npx expo prebuild --clean/)
})

test('withExpoBareKit: refuses a config that leaves the audio decoder out', async (t) => {
  const project = createSplitAddonProject(path.join('node_modules', '@qvac', 'sdk'))
  t.teardown(project.cleanup)
  const expoBareKitDir = useExpoBareKit(project.projectRoot, '0.4.1')
  const config = JSON.parse(fs.readFileSync(project.configPath, 'utf8'))
  fs.writeFileSync(project.configPath, JSON.stringify({ ...config, includeAudioDecoder: false }))

  const configured = withExpoBareKit(appConfig(project.projectRoot), {
    projectRoot: project.projectRoot,
    expoBareKitDir
  })

  await t.exception(runAndroidMods(configured, project.projectRoot), /includeAudioDecoder: false/)
})
