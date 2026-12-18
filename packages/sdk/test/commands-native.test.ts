import test from 'brittle'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  bundleSdk,
  checkNativeArtifact,
  checkWorkerAddons,
  findBuiltinPlugins,
  listBuiltinPlugins,
  selectBackends
} from '@/commands/index'
import { BUILTIN_SUFFIXES } from '@/commands/bundle/constants'
import { writeBundleFile } from './fixtures/bundle-file'

const SDK_DIR = join(dirname(fileURLToPath(import.meta.url)), '..')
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
  /** Each backend's library contents; `null` writes no `qvac.backends`. */
  backends?: Record<string, string> | null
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
  const declared: Record<string, string[]> = {}
  for (const [backend, content] of Object.entries(contents)) {
    const file = `${backendDir}/libqvac-ggml-${backend}.so`
    writeFile(join(root, file), content)
    declared[backend] = [file]
  }
  for (const [name, content] of Object.entries(options.companions ?? {})) {
    writeFile(join(root, `${backendDir}/${name}`), content)
  }
  for (const [name, content] of Object.entries(options.beside ?? {})) {
    writeFile(join(root, `prebuilds/${host}/${name}`), content)
  }
  writeFile(join(root, `prebuilds/${host}/${MODULE}.bare`), options.runtime ?? 'runtime')
  writeFile(
    join(root, 'package.json'),
    JSON.stringify({
      name: FABRIC,
      version,
      addon: true,
      ...(options.backends !== null && { qvac: { backends: declared } })
    })
  )
  return { dir, version }
}

/** A worker bundle that links the Fabric package installed at `packageDir`. */
function writeWorker(projectRoot: string, name: string, packageDir: string, version: string) {
  const main = `/app/${name}.js`
  const bundlePath = join(projectRoot, 'bundles', `${name}.bundle.cjs`)
  writeBundleFile(bundlePath, {
    main,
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

/** The Android module a linker writes for the Fabric package: one folder per ABI. */
function linkModule(projectRoot: string, version: string, backends: string[]) {
  const abiDir = join(projectRoot, 'android', 'addons', 'arm64-v8a')
  writeFile(join(abiDir, `lib${MODULE}.${version}.so`), 'runtime')
  for (const backend of backends) writeFile(join(abiDir, `libqvac-ggml-${backend}.so`), backend)
  return { root: join(projectRoot, 'android', 'addons'), abiDir }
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

async function rejection(run: () => Promise<unknown>): Promise<string> {
  try {
    await run()
  } catch (error) {
    return (error as Error).message
  }
  return ''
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

test('selectBackends: removes the files of the backends a host leaves out', async (t) => {
  const projectRoot = createProject(t)
  const fabric = installFabric(projectRoot)
  const worker = writeWorker(projectRoot, 'qvac', fabric.dir, fabric.version)
  const { root, abiDir } = linkModule(projectRoot, fabric.version, ['cpu', 'vulkan', 'opencl'])

  const result = await selectBackends({
    projectRoot,
    bundles: [worker],
    roots: [root],
    selection: { [HOST]: ['cpu', 'vulkan'] }
  })

  t.alike(result.removed, [join(abiDir, 'libqvac-ggml-opencl.so')])
  t.alike(result.backends, { [HOST]: { kept: ['cpu', 'vulkan'], removed: ['opencl'] } })
  t.ok(existsSync(join(abiDir, 'libqvac-ggml-vulkan.so')))
  t.ok(existsSync(join(abiDir, `lib${MODULE}.${fabric.version}.so`)), 'the runtime is kept')
})

test('selectBackends: rejects a backend no linked package declares and deletes nothing', async (t) => {
  const projectRoot = createProject(t)
  const fabric = installFabric(projectRoot)
  const worker = writeWorker(projectRoot, 'qvac', fabric.dir, fabric.version)
  const { root, abiDir } = linkModule(projectRoot, fabric.version, ['cpu', 'vulkan', 'opencl'])

  const message = await rejection(() =>
    selectBackends({
      projectRoot,
      bundles: [worker],
      roots: [root],
      selection: { [HOST]: ['cpu', 'metal'] }
    })
  )

  t.ok(
    message.includes(`${HOST}: no linked package declares metal. Declared: cpu, opencl, vulkan.`)
  )
  t.ok(existsSync(join(abiDir, 'libqvac-ggml-opencl.so')))
})

test('selectBackends: rejects a host whose package declares no backends', async (t) => {
  const projectRoot = createProject(t)
  const fabric = installFabric(projectRoot, { backends: null })
  const worker = writeWorker(projectRoot, 'qvac', fabric.dir, fabric.version)

  const message = await rejection(() =>
    selectBackends({ projectRoot, bundles: [worker], roots: [], selection: { [HOST]: ['cpu'] } })
  )

  t.ok(message.includes('none of the linked native addons declares its backends'))
  t.ok(message.includes(`${FABRIC}@${fabric.version}`))
})

test('selectBackends: rejects a host whose backends are inside the addon binary', async (t) => {
  const projectRoot = createProject(t)
  const fabric = installFabric(projectRoot, { backends: {} })
  const worker = writeWorker(projectRoot, 'qvac', fabric.dir, fabric.version)

  const message = await rejection(() =>
    selectBackends({ projectRoot, bundles: [worker], roots: [], selection: { [HOST]: ['cpu'] } })
  )

  t.ok(message.includes(`${FABRIC}@${fabric.version} holds its backends inside its own binary`))
})

test('bundleSdk: rejects a selection for hosts it writes no native files for, before writing', async (t) => {
  const projectRoot = createProject(t)

  const message = await rejection(() =>
    bundleSdk({
      projectRoot,
      sdkPath: SDK_DIR,
      quiet: true,
      target: 'react-native',
      link: false,
      hosts: [HOST],
      backends: { [HOST]: ['cpu'], 'ios-arm64': ['metal'] }
    })
  )

  t.ok(message.includes(`${HOST}: this call does not link the native addons for this host`))
  t.ok(message.includes(`ios-arm64: the bundle is built for ${HOST}, not for this host`))
  t.absent(existsSync(join(projectRoot, 'qvac')), 'nothing is written')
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

test('selectBackends: rejects a root the linker has not written and deletes nothing', async (t) => {
  const projectRoot = createProject(t)
  const fabric = installFabric(projectRoot)
  const bundles = [writeWorker(projectRoot, 'qvac', fabric.dir, fabric.version)]
  const { root, abiDir } = linkModule(projectRoot, fabric.version, ['cpu', 'vulkan', 'opencl'])
  const missingRoot = join(projectRoot, 'ios', 'addons')

  const message = await rejection(() =>
    selectBackends({
      projectRoot,
      bundles,
      roots: [root, missingRoot],
      selection: { [HOST]: ['cpu'] }
    })
  )

  t.ok(message.includes(`${missingRoot} is not a folder`))
  t.ok(existsSync(join(abiDir, 'libqvac-ggml-opencl.so')), 'the written root is left as it was')
})

test('selectBackends: keeps a file another worker ships without declaring its backend', async (t) => {
  const projectRoot = createProject(t)
  const sdkFabric = installFabric(projectRoot)
  const otherFabric = installFabric(projectRoot, {
    version: '0.38.0',
    dir: `node_modules/p2p-worker/node_modules/${FABRIC}`,
    backends: null
  })
  const bundles = [
    writeWorker(projectRoot, 'qvac', sdkFabric.dir, sdkFabric.version),
    writeWorker(projectRoot, 'p2p', otherFabric.dir, otherFabric.version)
  ]
  const { root, abiDir } = linkModule(projectRoot, sdkFabric.version, ['cpu', 'vulkan', 'opencl'])

  const message = await rejection(() =>
    selectBackends({
      projectRoot,
      bundles,
      roots: [root],
      selection: { [HOST]: ['cpu', 'vulkan'] }
    })
  )

  t.ok(message.includes(`backend opencl of ${FABRIC}@0.39.0 (qvac)`))
  t.ok(message.includes(`${FABRIC}@0.38.0 (p2p) ships a file of that name`))
  t.ok(existsSync(join(abiDir, 'libqvac-ggml-opencl.so')))
})

test('checkNativeArtifact: passes an archive that holds the linked library and the selected backends', async (t) => {
  const projectRoot = createProject(t)
  const fabric = installFabric(projectRoot)
  const worker = writeWorker(projectRoot, 'qvac', fabric.dir, fabric.version)
  const artifactPath = join(projectRoot, 'app.apk')
  writeArchive(artifactPath, {
    'classes.dex': 'code',
    [`lib/arm64-v8a/lib${MODULE}.${fabric.version}.so`]: 'runtime',
    'lib/arm64-v8a/libqvac-ggml-cpu.so': 'cpu',
    'lib/arm64-v8a/libqvac-ggml-vulkan.so': 'vulkan'
  })

  const result = await checkNativeArtifact({
    projectRoot,
    artifactPath,
    bundles: [worker],
    hosts: [HOST],
    backends: { [HOST]: ['cpu', 'vulkan'] }
  })

  t.alike(result.issues, [])
  t.alike(result.backends, { [HOST]: { present: ['cpu', 'vulkan'], missing: ['opencl'] } })
  t.is(result.nativeBytes, 'runtime'.length + 'cpu'.length + 'vulkan'.length)
  t.is(result.nativeFiles[0]!.path, `lib/arm64-v8a/lib${MODULE}.${fabric.version}.so`)
})

test('checkNativeArtifact: reports a missing library, a dropped backend, a backend left in and the size', async (t) => {
  const projectRoot = createProject(t)
  const fabric = installFabric(projectRoot)
  const worker = writeWorker(projectRoot, 'qvac', fabric.dir, fabric.version)
  const artifactPath = join(projectRoot, 'app.apk')
  writeArchive(artifactPath, {
    'lib/arm64-v8a/libqvac-ggml-cpu.so': 'cpu',
    'lib/arm64-v8a/libqvac-ggml-opencl.so': 'opencl'
  })

  const result = await checkNativeArtifact({
    projectRoot,
    artifactPath,
    bundles: [worker],
    hosts: [HOST],
    backends: { [HOST]: ['cpu', 'vulkan'] },
    maxBytes: 10
  })

  t.alike(result.issues.map((issue) => issue.code).sort(), [
    'artifact-too-large',
    'missing-backend',
    'missing-native-library',
    'unexpected-backend'
  ])
  const missing = result.issues.find((issue) => issue.code === 'missing-backend')!
  t.ok(missing.message.includes('libqvac-ggml-vulkan.so of backend vulkan'))
})

test('checkNativeArtifact: reports a library the addon ships beside it that the artifact lacks', async (t) => {
  const projectRoot = createProject(t)
  const fabric = installFabric(projectRoot, { companions: { 'libqvac-ggml-base-1.so': 'base' } })
  const worker = writeWorker(projectRoot, 'qvac', fabric.dir, fabric.version)
  const artifactPath = join(projectRoot, 'app.apk')
  writeArchive(artifactPath, {
    [`lib/arm64-v8a/lib${MODULE}.${fabric.version}.so`]: 'runtime',
    'lib/arm64-v8a/libqvac-ggml-cpu.so': 'cpu'
  })

  const result = await checkNativeArtifact({
    projectRoot,
    artifactPath,
    bundles: [worker],
    hosts: [HOST],
    backends: { [HOST]: ['cpu'] }
  })

  t.alike(
    result.issues.map((issue) => issue.code),
    ['missing-native-library']
  )
  t.ok(result.issues[0]!.message.includes('libqvac-ggml-base-1.so'))
})

test('checkNativeArtifact: without a selection, a declared backend missing from a folder is reported', async (t) => {
  const projectRoot = createProject(t)
  const fabric = installFabric(projectRoot)
  const worker = writeWorker(projectRoot, 'qvac', fabric.dir, fabric.version)
  const { root } = linkModule(projectRoot, fabric.version, ['cpu', 'vulkan'])

  const result = await checkNativeArtifact({
    projectRoot,
    artifactPath: root,
    bundles: [worker],
    hosts: [HOST]
  })

  t.alike(
    result.issues.map((issue) => [issue.code, issue.host]),
    [['missing-backend', HOST]]
  )
  t.ok(result.issues[0]!.message.includes('libqvac-ggml-opencl.so of backend opencl'))
})
