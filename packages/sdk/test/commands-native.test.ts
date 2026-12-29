import test from 'brittle'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  checkNativeArtifact,
  checkWorkerAddons,
  findBuiltinPlugins,
  listBuiltinPlugins
} from '@/commands/index'
import { BUILTIN_SUFFIXES } from '@/commands/bundle/constants'
import { writeBundleFile } from './fixtures/bundle-file'

const HOST = 'android-arm64'
const FABRIC = '@qvac/fabric-android-arm64'
const MODULE = 'qvac__fabric-android-arm64'

function createProject(t: { teardown: (fn: () => void) => void }) {
  const projectRoot = realpathSync(mkdtempSync(join(tmpdir(), 'qvac-native-')))
  t.teardown(() => rmSync(projectRoot, { recursive: true, force: true }))
  return projectRoot
}

function writeFile(file: string, content: string | Buffer) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content)
}

interface FabricOptions {
  version?: string
  /** Where the package is installed, relative to the project. */
  dir?: string
  /** Each backend's library contents. */
  backends?: Record<string, string>
  /** Contents of the addon binary. */
  runtime?: string
  /** Libraries beside the addon that no backend owns, by file name. */
  companions?: Record<string, string>
  /** Libraries directly in the host's prebuilds folder, by file name. */
  beside?: Record<string, string>
  /** The host whose prebuilds the package ships. */
  host?: string
}

/** Installs a Fabric platform package whose backends are separate libraries. */
function installFabric(projectRoot: string, options: FabricOptions = {}) {
  const version = options.version ?? '0.39.0'
  const dir = options.dir ?? `node_modules/${FABRIC}`
  const contents = options.backends ?? { cpu: 'cpu', vulkan: 'vulkan', opencl: 'opencl' }
  const host = options.host ?? HOST
  const backendDir = `prebuilds/${host}/${MODULE}`
  const root = join(projectRoot, dir)
  for (const [backend, content] of Object.entries(contents)) {
    writeFile(join(root, `${backendDir}/libqvac-ggml-${backend}.so`), content)
  }
  for (const [name, content] of Object.entries(options.companions ?? {})) {
    writeFile(join(root, `${backendDir}/${name}`), content)
  }
  for (const [name, content] of Object.entries(options.beside ?? {})) {
    writeFile(join(root, `prebuilds/${host}/${name}`), content)
  }
  writeFile(join(root, `prebuilds/${host}/${MODULE}.bare`), options.runtime ?? 'runtime')
  writeFile(join(root, 'package.json'), JSON.stringify({ name: FABRIC, version, addon: true }))
  return { dir, version }
}

/** A worker bundle that links the Fabric package installed at `packageDir`. */
function writeWorker(
  projectRoot: string,
  name: string,
  packageDir: string,
  version: string,
  bundledVersion?: string
) {
  const main = `/app/${name}.js`
  const bundlePath = join(projectRoot, 'bundles', `${name}.bundle.cjs`)
  writeBundleFile(bundlePath, {
    main,
    ...(bundledVersion !== undefined && {
      files: {
        [`/${packageDir}/package.json`]: JSON.stringify({ name: FABRIC, version: bundledVersion })
      }
    }),
    resolutions: {
      [main]: { fabric: `/${packageDir}/index.js` },
      [`/${packageDir}/index.js`]: {
        '#package': `/${packageDir}/package.json`,
        '.': `linked:lib${MODULE}.${version}.so`
      },
      [`/${packageDir}/package.json`]: {}
    }
  })
  return { name, bundlePath }
}

/** A zip archive of stored (uncompressed) files, as an APK holds its libraries. */
function writeArchive(archivePath: string, files: Record<string, string>) {
  const locals: Buffer[] = []
  const entries: Buffer[] = []
  let offset = 0
  for (const [name, content] of Object.entries(files)) {
    const nameBytes = Buffer.from(name)
    const data = Buffer.from(content)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt32LE(data.length, 20)
    entry.writeUInt32LE(data.length, 24)
    entry.writeUInt16LE(nameBytes.length, 28)
    entry.writeUInt32LE(offset, 42)
    locals.push(local, nameBytes, data)
    entries.push(entry, nameBytes)
    offset += local.length + nameBytes.length + data.length
  }
  const directory = Buffer.concat(entries)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(files).length, 8)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  writeFile(archivePath, Buffer.concat([...locals, directory, end]))
}

test('listBuiltinPlugins: describes every plugin the bundler can include', (t) => {
  const catalog = listBuiltinPlugins()

  t.alike(catalog.map((plugin) => plugin.modelType).sort(), [...BUILTIN_SUFFIXES].sort())
  const whisper = catalog.find((plugin) => plugin.modelType === 'whispercpp-transcription')
  t.alike(whisper, {
    specifier: '@qvac/sdk/whispercpp-transcription/plugin',
    modelType: 'whispercpp-transcription',
    aliases: ['whisper'],
    addonPackage: '@qvac/asr-ggml',
    capabilities: [{ id: 'transcription', version: 1 }]
  })
})

test('findBuiltinPlugins: returns every provider of the capability IDs', (t) => {
  const plugins = findBuiltinPlugins(['transcription', 'ocr'], '@acme/sdk')

  t.alike(
    plugins.map((plugin) => plugin.specifier),
    [
      '@acme/sdk/whispercpp-transcription/plugin',
      '@acme/sdk/parakeet-transcription/plugin',
      '@acme/sdk/moss-transcribe/plugin',
      '@acme/sdk/ggml-ocr/plugin'
    ]
  )
})

test('findBuiltinPlugins: rejects an ID no built-in plugin provides', (t) => {
  t.exception(
    () => findBuiltinPlugins(['transcription', 'speech-to-text']),
    /No built-in plugin provides speech-to-text\. Built-in capability IDs: .*transcription/
  )
})

test('checkWorkerAddons: names both packages that ship one library with different contents', async (t) => {
  const projectRoot = createProject(t)
  const sdkFabric = installFabric(projectRoot)
  const otherFabric = installFabric(projectRoot, {
    version: '0.38.0',
    dir: `node_modules/p2p-worker/node_modules/${FABRIC}`,
    backends: { cpu: 'cpu', vulkan: 'older vulkan' }
  })
  const bundles = [
    writeWorker(projectRoot, 'qvac', sdkFabric.dir, sdkFabric.version),
    writeWorker(projectRoot, 'p2p', otherFabric.dir, otherFabric.version)
  ]

  const { packages, conflicts } = await checkWorkerAddons({ projectRoot, bundles, hosts: [HOST] })

  t.alike(
    packages.map((pkg) => [pkg.version, pkg.workers]),
    [
      ['0.39.0', ['qvac']],
      ['0.38.0', ['p2p']]
    ]
  )
  t.is(conflicts.length, 1, 'the cpu library is the same in both and is not reported')
  t.is(conflicts[0]!.library, 'libqvac-ggml-vulkan.so')
  t.ok(conflicts[0]!.message.includes(`${FABRIC}@0.39.0 (qvac)`))
  t.ok(conflicts[0]!.message.includes(`${FABRIC}@0.38.0 (p2p)`))
})

test('checkWorkerAddons: different libraries of one name conflict on Android but not on a desktop host', async (t) => {
  const projectRoot = createProject(t)
  const otherDir = `node_modules/p2p-worker/node_modules/${FABRIC}`
  for (const host of [HOST, 'linux-x64']) {
    installFabric(projectRoot, { host })
    installFabric(projectRoot, {
      host,
      dir: otherDir,
      backends: { cpu: 'cpu', vulkan: 'older vulkan' }
    })
  }
  const bundles = [
    writeWorker(projectRoot, 'qvac', `node_modules/${FABRIC}`, '0.39.0'),
    writeWorker(projectRoot, 'p2p', otherDir, '0.39.0')
  ]

  const { packages, conflicts } = await checkWorkerAddons({
    projectRoot,
    bundles,
    hosts: [HOST, 'linux-x64']
  })

  t.alike(packages[0]!.hosts, [HOST, 'linux-x64'], 'both hosts link the addon')
  t.alike(
    conflicts.map((conflict) => [conflict.host, conflict.library]),
    [[HOST, 'libqvac-ggml-vulkan.so']]
  )
})

test('checkWorkerAddons: two workers that link one installed package do not conflict', async (t) => {
  const projectRoot = createProject(t)
  const fabric = installFabric(projectRoot)
  const bundles = [
    writeWorker(projectRoot, 'qvac', fabric.dir, fabric.version),
    writeWorker(projectRoot, 'p2p', fabric.dir, fabric.version)
  ]

  const { packages, conflicts } = await checkWorkerAddons({ projectRoot, bundles, hosts: [HOST] })

  t.alike(conflicts, [])
  t.alike(packages[0]!.workers, ['qvac', 'p2p'])
})

test('checkWorkerAddons: reads a worker bundled from another folder there, and refuses it without that folder', async (t) => {
  const projectRoot = createProject(t)
  const sdkFabric = installFabric(projectRoot)
  const otherRoot = join(projectRoot, 'workers', 'p2p')
  const otherFabric = installFabric(otherRoot, {
    dir: `node_modules/p2p-worker/node_modules/${FABRIC}`,
    backends: { cpu: 'cpu', vulkan: 'older vulkan' }
  })
  const other = writeWorker(otherRoot, 'p2p', otherFabric.dir, otherFabric.version)
  const sdk = writeWorker(projectRoot, 'qvac', sdkFabric.dir, sdkFabric.version)

  await t.exception(
    checkWorkerAddons({ projectRoot, bundles: [sdk, other], hosts: [HOST] }),
    /The bundle of worker "p2p" names packages that are not installed under/
  )

  const { conflicts } = await checkWorkerAddons({
    projectRoot,
    bundles: [sdk, { ...other, root: 'workers/p2p' }],
    hosts: [HOST]
  })
  t.is(conflicts.length, 1)
  t.is(conflicts[0]!.library, 'libqvac-ggml-vulkan.so')
})

test('checkWorkerAddons: refuses a worker whose bundle names a package missing under its root beside an installed addon', async (t) => {
  const projectRoot = createProject(t)
  const fabric = installFabric(projectRoot)
  const main = '/app/p2p.js'
  const missing = 'node_modules/@qvac/missing-addon'
  const bundlePath = join(projectRoot, 'bundles', 'p2p.bundle.cjs')
  writeBundleFile(bundlePath, {
    main,
    resolutions: {
      [main]: { fabric: `/${fabric.dir}/index.js`, other: `/${missing}/index.js` },
      [`/${fabric.dir}/index.js`]: {
        '#package': `/${fabric.dir}/package.json`,
        '.': `linked:lib${MODULE}.${fabric.version}.so`
      },
      [`/${fabric.dir}/package.json`]: {},
      [`/${missing}/index.js`]: {
        '#package': `/${missing}/package.json`,
        '.': 'linked:libqvac__missing-addon.1.0.0.so'
      },
      [`/${missing}/package.json`]: {}
    }
  })

  await t.exception(
    checkWorkerAddons({ projectRoot, bundles: [{ name: 'p2p', bundlePath }], hosts: [HOST] }),
    /The bundle of worker "p2p" names packages that are not installed under .*@qvac\/missing-addon/
  )
})

test('checkWorkerAddons: reads the addons bare-stow brings into a bundle from where bare-stow is installed', async (t) => {
  const projectRoot = createProject(t)
  const fabric = installFabric(projectRoot)
  // bare-stow names its runtime under `.bare-stow`, which is not on disk.
  writeFile(
    join(projectRoot, 'node_modules/@qvac/sdk/package.json'),
    JSON.stringify({ name: '@qvac/sdk', version: '0.27.0' })
  )
  writeFile(
    join(projectRoot, 'node_modules/bare-stow/package.json'),
    JSON.stringify({
      name: 'bare-stow',
      version: '0.4.4',
      exports: { './package': './package.json' }
    })
  )
  const runtime = 'node_modules/bare-stow-runtime'
  const signals = 'node_modules/bare-signals'
  writeFile(join(projectRoot, runtime, 'process.js'), '')
  writeFile(
    join(projectRoot, runtime, 'package.json'),
    JSON.stringify({ name: 'bare-stow-runtime', version: '0.1.2' })
  )
  writeFile(join(projectRoot, signals, 'binding.js'), '')
  writeFile(
    join(projectRoot, signals, 'package.json'),
    JSON.stringify({ name: 'bare-signals', version: '5.0.1', addon: true })
  )
  writeFile(join(projectRoot, signals, `prebuilds/${HOST}/bare-signals.bare`), 'signals')

  const main = '/app/qvac.js'
  const vendor = '/app/node_modules/.bare-stow'
  const bundlePath = join(projectRoot, 'bundles', 'qvac.bundle.cjs')
  writeBundleFile(bundlePath, {
    main,
    files: {
      [`${vendor}/${signals}/package.json`]: JSON.stringify({
        name: 'bare-signals',
        version: '5.0.1'
      })
    },
    resolutions: {
      [main]: {
        fabric: `/${fabric.dir}/index.js`,
        'bare-stow-runtime/process': `${vendor}/${runtime}/process.js`
      },
      [`/${fabric.dir}/index.js`]: {
        '#package': `/${fabric.dir}/package.json`,
        '.': `linked:lib${MODULE}.${fabric.version}.so`
      },
      [`/${fabric.dir}/package.json`]: {},
      [`${vendor}/${runtime}/process.js`]: {
        '#package': `${vendor}/${runtime}/package.json`,
        'bare-signals': `${vendor}/${signals}/binding.js`
      },
      [`${vendor}/${runtime}/package.json`]: {},
      [`${vendor}/${signals}/binding.js`]: {
        '#package': `${vendor}/${signals}/package.json`,
        '.': 'linked:libbare-signals.5.0.1.so'
      },
      [`${vendor}/${signals}/package.json`]: {}
    }
  })

  const { packages, conflicts } = await checkWorkerAddons({
    projectRoot,
    bundles: [{ name: 'qvac', bundlePath }],
    hosts: [HOST]
  })

  t.alike(conflicts, [])
  t.alike(
    packages.map((pkg) => [pkg.name, pkg.packageRoot, pkg.hosts]),
    [
      [FABRIC, join(projectRoot, fabric.dir), [HOST]],
      ['bare-signals', join(projectRoot, signals), [HOST]]
    ]
  )
})

test('checkWorkerAddons: refuses a worker whose bundle was built against another version than the one under its root', async (t) => {
  const projectRoot = createProject(t)
  const fabric = installFabric(projectRoot, { version: '0.39.0' })
  const sdk = writeWorker(projectRoot, 'qvac', fabric.dir, fabric.version, fabric.version)
  // Bundled in its own project against 0.38.0, the worker's paths also exist under the app.
  const other = writeWorker(projectRoot, 'p2p', fabric.dir, '0.38.0', '0.38.0')

  await t.exception(
    checkWorkerAddons({ projectRoot, bundles: [sdk, other], hosts: [HOST] }),
    /The bundle of worker "p2p" names packages that are not installed under .*@qvac\/fabric-android-arm64@0\.38\.0 \(0\.39\.0 installed\)/
  )
  await t.execution(checkWorkerAddons({ projectRoot, bundles: [sdk], hosts: [HOST] }))
})

test('checkWorkerAddons: two builds of one version with different addon binaries conflict', async (t) => {
  const projectRoot = createProject(t)
  const sdkFabric = installFabric(projectRoot)
  const otherFabric = installFabric(projectRoot, {
    dir: `node_modules/p2p-worker/node_modules/${FABRIC}`,
    runtime: 'rebuilt runtime'
  })
  const bundles = [
    writeWorker(projectRoot, 'qvac', sdkFabric.dir, sdkFabric.version),
    writeWorker(projectRoot, 'p2p', otherFabric.dir, otherFabric.version)
  ]

  const { conflicts } = await checkWorkerAddons({ projectRoot, bundles, hosts: [HOST] })

  t.alike(
    conflicts.map((conflict) => conflict.library),
    [`${MODULE}.${sdkFabric.version}`]
  )
})

test('checkWorkerAddons: a library beside the addon with different contents conflicts', async (t) => {
  const projectRoot = createProject(t)
  const sdkFabric = installFabric(projectRoot, { beside: { 'runtime.dll': 'runtime 1' } })
  const otherFabric = installFabric(projectRoot, {
    dir: `node_modules/p2p-worker/node_modules/${FABRIC}`,
    beside: { 'runtime.dll': 'runtime 2' }
  })
  const bundles = [
    writeWorker(projectRoot, 'qvac', sdkFabric.dir, sdkFabric.version),
    writeWorker(projectRoot, 'p2p', otherFabric.dir, otherFabric.version)
  ]

  const { conflicts } = await checkWorkerAddons({ projectRoot, bundles, hosts: [HOST] })

  t.alike(
    conflicts.map((conflict) => conflict.library),
    ['runtime.dll']
  )
})

test('checkWorkerAddons: identical libraries beside the addon do not conflict', async (t) => {
  const projectRoot = createProject(t)
  const sdkFabric = installFabric(projectRoot, { beside: { 'runtime.dll': 'runtime' } })
  const otherFabric = installFabric(projectRoot, {
    dir: `node_modules/p2p-worker/node_modules/${FABRIC}`,
    beside: { 'runtime.dll': 'runtime' }
  })
  const bundles = [
    writeWorker(projectRoot, 'qvac', sdkFabric.dir, sdkFabric.version),
    writeWorker(projectRoot, 'p2p', otherFabric.dir, otherFabric.version)
  ]

  const { conflicts } = await checkWorkerAddons({ projectRoot, bundles, hosts: [HOST] })

  t.alike(conflicts, [])
})

test('checkNativeArtifact: passes an archive that holds the linked library and its companions', async (t) => {
  const projectRoot = createProject(t)
  const fabric = installFabric(projectRoot)
  const worker = writeWorker(projectRoot, 'qvac', fabric.dir, fabric.version)
  const artifactPath = join(projectRoot, 'app.apk')
  writeArchive(artifactPath, {
    'classes.dex': 'code',
    [`lib/arm64-v8a/lib${MODULE}.${fabric.version}.so`]: 'runtime',
    'lib/arm64-v8a/libqvac-ggml-cpu.so': 'cpu',
    'lib/arm64-v8a/libqvac-ggml-opencl.so': 'opencl',
    'lib/arm64-v8a/libqvac-ggml-vulkan.so': 'vulkan'
  })

  const result = await checkNativeArtifact({
    projectRoot,
    artifactPath,
    bundles: [worker],
    hosts: [HOST]
  })

  t.alike(result.issues, [])
})

test('checkNativeArtifact: reports a missing addon library and a missing companion library', async (t) => {
  const projectRoot = createProject(t)
  const fabric = installFabric(projectRoot, {
    backends: { cpu: 'cpu' },
    companions: { 'libqvac-ggml-base-1.so': 'base' }
  })
  const worker = writeWorker(projectRoot, 'qvac', fabric.dir, fabric.version)
  const artifactPath = join(projectRoot, 'app.apk')
  writeArchive(artifactPath, { 'lib/arm64-v8a/libqvac-ggml-cpu.so': 'cpu' })

  const result = await checkNativeArtifact({
    projectRoot,
    artifactPath,
    bundles: [worker],
    hosts: [HOST]
  })

  t.alike(
    result.issues.map((issue) => issue.code),
    ['missing-native-library', 'missing-native-library']
  )
  t.ok(result.issues[0]!.message.includes(`${FABRIC}@${fabric.version} is linked by qvac`))
  t.ok(result.issues[1]!.message.includes('libqvac-ggml-base-1.so'))
})

test('checkNativeArtifact: reports libraries that differ between workers', async (t) => {
  const projectRoot = createProject(t)
  const sdkFabric = installFabric(projectRoot)
  const otherFabric = installFabric(projectRoot, {
    version: '0.38.0',
    dir: `node_modules/p2p-worker/node_modules/${FABRIC}`,
    backends: { cpu: 'cpu', vulkan: 'older vulkan', opencl: 'opencl' }
  })
  const bundles = [
    writeWorker(projectRoot, 'qvac', sdkFabric.dir, sdkFabric.version),
    writeWorker(projectRoot, 'p2p', otherFabric.dir, otherFabric.version)
  ]
  const artifactPath = join(projectRoot, 'app.apk')
  writeArchive(artifactPath, {
    [`lib/arm64-v8a/lib${MODULE}.0.39.0.so`]: 'runtime',
    [`lib/arm64-v8a/lib${MODULE}.0.38.0.so`]: 'runtime',
    'lib/arm64-v8a/libqvac-ggml-cpu.so': 'cpu',
    'lib/arm64-v8a/libqvac-ggml-opencl.so': 'opencl',
    'lib/arm64-v8a/libqvac-ggml-vulkan.so': 'vulkan'
  })

  const result = await checkNativeArtifact({ projectRoot, artifactPath, bundles, hosts: [HOST] })

  t.alike(
    result.issues.map((issue) => [issue.code, issue.host]),
    [['native-conflict', HOST]]
  )
  t.ok(result.issues[0]!.message.includes('libqvac-ggml-vulkan.so'))
})
