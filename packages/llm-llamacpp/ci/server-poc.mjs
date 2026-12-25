// The contract's desktop lane builds and tests the opt-in path independently
// of the production prebuilds restored by the shared workflow.
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  closeSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.platform !== 'linux' || process.arch !== 'x64') {
  throw new Error('The server PoC CI lane currently requires linux-x64')
}
const addon = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const fabric = resolve(addon, '../fabric')
const root = resolve(addon, '../..')
const build = join(addon, 'build/server-poc')
const results = join(addon, 'test/results/e2e/server-poc')
const env = {
  ...process.env,
  VCPKG_ROOT: process.env.VCPKG_ROOT || process.env.VCPKG_INSTALLATION_ROOT,
  CMAKE_BUILD_PARALLEL_LEVEL: '4',
  VCPKG_MAX_CONCURRENCY: '4',
  VCPKG_DOWNLOADS: join(build, 'downloads'),
  NO_GPU: 'true'
}
if (!env.VCPKG_ROOT) {
  throw new Error('The CI runner must provide VCPKG_ROOT or VCPKG_INSTALLATION_ROOT')
}
mkdirSync(build, { recursive: true })
mkdirSync(results, { recursive: true })
mkdirSync(env.VCPKG_DOWNLOADS, { recursive: true })

function required(command, args, cwd = addon, log) {
  console.log(`Running ${command} ${args.join(' ')}`)
  const fd = log ? openSync(log, 'w') : undefined
  let result
  try {
    result = spawnSync(command, args, {
      cwd,
      env,
      stdio: fd === undefined ? 'inherit' : ['ignore', fd, fd]
    })
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
  if (result.error || result.status !== 0) {
    if (log) console.error(readFileSync(log, 'utf8').split('\n').slice(-80).join('\n'))
    throw result.error || new Error(`${command} failed (${result.signal || result.status})`)
  }
}

// Restore downloaded prebuilds and dependency entries even when a build/test fails.
// link:platform creates real package directories; pnpm also uses symlinks.
// Rename either kind intact, including any relative links inside the package.
// Never remove an existing build backup: its presence means a previous run needs
// inspection rather than another destructive overwrite.
const backups = []
const entries = [
  ['fabric-platform', join(fabric, 'node_modules/@qvac/fabric-linux-x64')],
  ['addon-platform', join(addon, 'node_modules/@qvac/fabric-linux-x64')],
  ['addon-fabric', join(addon, 'node_modules/@qvac/fabric')],
  ['fabric-prebuilds', join(fabric, 'prebuilds')],
  ['addon-prebuilds', join(addon, 'prebuilds')]
].map(([name, path]) => {
  const backup = join(build, `${name}-original`)
  if (lstatSync(backup, { throwIfNoEntry: false })) {
    throw new Error(`Refusing to overwrite a previous backup: ${backup}`)
  }
  return { path, backup }
})

try {
  for (const { path, backup } of entries) {
    if (lstatSync(path, { throwIfNoEntry: false })) {
      renameSync(path, backup)
      backups.push({ path, backup })
    } else {
      backups.push({ path, backup: null })
    }
  }
  const fabricBuild = join(fabric, 'build/server-poc')
  required(
    'bare-make',
    [
      'generate',
      '--build',
      fabricBuild,
      '--platform',
      'linux',
      '--arch',
      'x64',
      '-D',
      'QVAC_FABRIC_SERVER_POC=ON',
      '-D',
      'QVAC_FABRIC_POC_CPU_ONLY=ON'
    ],
    fabric
  )
  required('cmake', ['--build', fabricBuild, '--parallel', '4'], fabric)
  required('cmake', ['--install', fabricBuild, '--prefix', join(fabric, 'prebuilds')], fabric)
  required(process.execPath, ['poc/stage-local.mjs'], fabric)
  required('bare-make', [
    'generate',
    '--build',
    build,
    '--platform',
    'linux',
    '--arch',
    'x64',
    '-D',
    'QVAC_LLM_SERVER_POC=ON',
    '-D',
    'BUILD_TESTING=OFF',
    '-D',
    'BUILD_FUZZING=OFF',
    '-D',
    `QVAC_LIB_INFERENCE_ADDON_CPP_INCLUDE_DIRS=${join(root, 'packages/inference-addon-cpp/src')}`
  ])
  required('cmake', ['--build', build, '--parallel', '4'])
  required('cmake', ['--install', build, '--prefix', join(addon, 'prebuilds')])
  const commands = JSON.parse(readFileSync(join(build, 'compile_commands.json'), 'utf8'))
  if (commands.length !== 1 || !commands[0].file.endsWith('/server-binding.cpp')) {
    throw new Error('The PoC addon must compile only server-binding.cpp')
  }
  const models = ['small-test-model.gguf', 'Qwen3-1.7B-Q4_0.gguf']
  for (const model of models) {
    const path = join(addon, 'test/model', model)
    if (!existsSync(path)) throw new Error(`The CI model manifest did not stage ${model}`)
    required('bare', ['test/poc/server.test.js', path], addon, join(results, `${model}.tap`))
    console.log(`PASS: server PoC JS conformance: ${model}`)
  }
  const capabilitySuites = [
    'grammar',
    'calc-tokens',
    'cache-state-machine',
    'api-behavior',
    'image-elephant',
    'ordered-media-parts',
    'fit',
    'continuous-batching',
    'tool-calling',
    'reasoning',
    'config-parameters',
    'speculative-decoding',
    'generation-params',
    'kv-cache-type-defaults',
    'prime-system-tools',
    'multi-instance',
    'utf8-output'
  ]
  for (const suite of capabilitySuites) {
    required('bare', [`test/integration/${suite}.test.js`], addon, join(results, `${suite}.tap`))
    console.log(`PASS: unchanged integration suite: ${suite}`)
  }
  writeFileSync(
    join(results, 'result.json'),
    JSON.stringify(
      {
        status: 'passed',
        platform: 'linux-x64',
        backend: 'CPU',
        fabric: JSON.parse(readFileSync(join(fabric, 'poc/validation.json'), 'utf8')).provenance
          .fabricCommit,
        models,
        capabilitySuites,
        addonSources: commands.map(({ file }) => file.slice(root.length + 1))
      },
      null,
      2
    ) + '\n'
  )
} finally {
  for (const { path, backup } of backups.reverse()) {
    rmSync(path, { recursive: true, force: true })
    if (backup !== null) renameSync(backup, path)
  }
}
