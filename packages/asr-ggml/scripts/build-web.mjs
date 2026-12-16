// Builds the browser (WebAssembly + WebGPU) prebuild into prebuilds/web.
// Fetches and verifies every source pinned in web/source-lock.json, plus the
// speech engine tree the Bare addon builds Whisper from
// (cmake/qvac-addon/speech-source.json), then configures web/CMakeLists.txt
// with emcmake.
// Uses the Emscripten version pinned in the lock when it is on PATH, or
// installs that version into the build scratch directory. Requires cmake,
// ninja, Python, git, tar and unzip.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateWebPrebuild } from './validate-web-prebuild.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const web = join(root, 'web')
const lock = JSON.parse(readFileSync(join(web, 'source-lock.json'), 'utf8'))
const speechSource = JSON.parse(
  readFileSync(join(root, '..', '..', 'cmake', 'qvac-addon', 'speech-source.json'), 'utf8')
)
const scratch = join(root, 'build', 'web')
const output = join(root, 'prebuilds', 'web')
const VARIANT = 'asr-ggml'
mkdirSync(scratch, { recursive: true })
// CMake compiler checks write probe artifacts into the working directory.
const run = (command, args, options = {}) =>
  execFileSync(command, args, { stdio: 'inherit', cwd: scratch, ...options })

function digest(algorithm, path) {
  return createHash(algorithm).update(readFileSync(path)).digest('hex')
}

function verify(path, algorithm, expected) {
  const actual = digest(algorithm, path)
  if (actual !== expected) {
    throw new Error(`${algorithm} mismatch for ${path}: ${actual} != ${expected}`)
  }
}

async function download(url, name, algorithm, expected) {
  const path = join(scratch, 'downloads', name)
  if (!existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true })
    const response = await fetch(url)
    if (!response.ok) {
      throw new Error(`Download failed: ${response.status} ${url}`)
    }
    writeFileSync(`${path}.part`, Buffer.from(await response.arrayBuffer()))
    renameSync(`${path}.part`, path)
  }
  verify(path, algorithm, expected)
  return path
}

// Extracts a tarball once per pinned digest so a changed lock never reuses a
// stale tree.
async function extract(name, url, algorithm, expected) {
  const archive = await download(url, `${name}-${expected}.tar.gz`, algorithm, expected)
  const dir = join(scratch, 'src', `${name}-${expected.slice(0, 16)}`, name)
  if (!existsSync(dir)) {
    const staging = `${dir}.staging`
    rmSync(staging, { recursive: true, force: true })
    mkdirSync(staging, { recursive: true })
    run('tar', ['-xzf', archive, '--strip-components=1', '-C', staging])
    renameSync(staging, dir)
  }
  return dir
}

// Fetches one directory from a pinned monorepo commit without downloading the
// repository's unrelated package history or release assets.
function extractGitDirectory(name, source) {
  const dir = join(scratch, 'src', `${name}-${source.tree}`, name)
  if (existsSync(dir)) return dir

  const repository = join(scratch, 'git', `${name}-${source.commit}`)
  rmSync(repository, { recursive: true, force: true })
  mkdirSync(repository, { recursive: true })
  run('git', ['init', '--quiet'], { cwd: repository })
  run('git', ['fetch', '--quiet', '--depth=1', '--filter=blob:none', source.url, source.commit], {
    cwd: repository
  })
  const tree = execFileSync('git', ['rev-parse', `FETCH_HEAD:${source.subdir}`], {
    cwd: repository,
    encoding: 'utf8'
  }).trim()
  if (tree !== source.tree) {
    throw new Error(`Git tree mismatch for ${source.subdir}: ${tree} != ${source.tree}`)
  }

  const archive = join(scratch, 'downloads', `${name}-${source.tree}.tar`)
  mkdirSync(dirname(archive), { recursive: true })
  run('git', ['archive', '--format=tar', `--output=${archive}`, 'FETCH_HEAD', source.subdir], {
    cwd: repository
  })
  const staging = `${dir}.staging`
  rmSync(staging, { recursive: true, force: true })
  mkdirSync(staging, { recursive: true })
  run('tar', ['-xf', archive, '--strip-components=3', '-C', staging])
  renameSync(staging, dir)
  rmSync(repository, { recursive: true, force: true })
  return dir
}

function compilerVersion(command, env = process.env) {
  try {
    return execFileSync(command, ['--version'], { encoding: 'utf8', env }).split('\n')[0]
  } catch {
    return null
  }
}

function emscriptenRoot(command, env) {
  const searchDirs = execFileSync(command, ['-print-search-dirs'], { encoding: 'utf8', env })
  const match = searchDirs.match(/^libraries: =(.+?)[\\/]cache[\\/]sysroot[\\/]/m)
  if (!match) throw new Error(`Unable to locate the Emscripten installation from ${command}`)
  return match[1]
}

function emsdkEnvironment(emsdk, env) {
  const config = join(emsdk, '.emscripten')
  const contents = readFileSync(config, 'utf8')
  const match = contents.match(/^PYTHON = emsdk_path \+ ['"](.+)['"]$/m)
  return {
    ...env,
    PATH: match ? `${dirname(join(emsdk, match[1]))}${delimiter}${env.PATH ?? ''}` : env.PATH,
    EM_CONFIG: config,
    EMSDK: emsdk
  }
}

async function emscripten() {
  const active = compilerVersion('emcc')
  if (active?.includes(` ${lock.emscripten.version} `)) {
    return {
      emcc: 'emcc',
      emcmake: 'emcmake',
      env: process.env,
      root: emscriptenRoot('emcc', process.env),
      version: active
    }
  }

  const emsdk = await extract('emsdk', lock.emscripten.url, 'sha256', lock.emscripten.sha256)
  const emcc = join(emsdk, 'upstream', 'emscripten', 'emcc')
  const emcmake = join(emsdk, 'upstream', 'emscripten', 'emcmake')
  let env = { ...process.env, EM_CONFIG: join(emsdk, '.emscripten'), EMSDK: emsdk }
  let version = compilerVersion(emcc, env)
  if (!version?.includes(` ${lock.emscripten.version} `)) {
    run('python3', [join(emsdk, 'emsdk.py'), 'install', lock.emscripten.version], {
      cwd: emsdk,
      env
    })
    run('python3', [join(emsdk, 'emsdk.py'), 'activate', lock.emscripten.version], {
      cwd: emsdk,
      env
    })
    env = emsdkEnvironment(emsdk, env)
    version = compilerVersion(emcc, env)
  }
  if (!version?.includes(` ${lock.emscripten.version} `)) {
    throw new Error(
      `Expected Emscripten ${lock.emscripten.version}, got: ${version ?? active ?? 'not found'}`
    )
  }
  return { emcc, emcmake, env, root: join(emsdk, 'upstream', 'emscripten'), version }
}

const compiler = await emscripten()
const fabric = await extract('fabric', lock.fabric.url, 'sha256', lock.fabric.sha256)
const speech = await extract(
  'speech',
  `https://github.com/${speechSource.repository}/archive/${speechSource.revision}.tar.gz`,
  'sha512',
  speechSource.sha512
)
const inferenceAddonCpp = extractGitDirectory('inference-addon-cpp', lock.inferenceAddonCpp)
const dawnArchive = await download(
  lock.dawn.url,
  `dawn-${lock.dawn.sha256}.zip`,
  'sha256',
  lock.dawn.sha256
)
const dawn = join(scratch, 'src', `dawn-${lock.dawn.sha256.slice(0, 16)}`)
if (!existsSync(dawn)) {
  rmSync(`${dawn}.staging`, { recursive: true, force: true })
  run('unzip', ['-q', dawnArchive, '-d', `${dawn}.staging`])
  renameSync(`${dawn}.staging`, dawn)
}

const jobs = process.env.QVAC_BUILD_JOBS ?? '4'
if (!/^[1-9]\d*$/.test(jobs)) throw new Error('QVAC_BUILD_JOBS must be a positive integer')
rmSync(output, { recursive: true, force: true })
mkdirSync(output, { recursive: true })
const build = join(scratch, `cmake-${VARIANT}`)
run(
  compiler.emcmake,
  [
    'cmake',
    '-S',
    web,
    '-B',
    build,
    '-G',
    'Ninja',
    '-DCMAKE_BUILD_TYPE=Release',
    `-DFABRIC_SOURCE_DIR=${fabric}`,
    `-DSPEECH_SOURCE_DIR=${speech}`,
    `-DEMDAWNWEBGPU_DIR=${join(dawn, 'emdawnwebgpu_pkg')}`,
    `-DINFERENCE_ADDON_CPP_DIR=${inferenceAddonCpp}`,
    `-DOUTPUT_DIR=${output}`
  ],
  { env: compiler.env }
)
run('cmake', ['--build', build, '--target', VARIANT, '--parallel', jobs], { env: compiler.env })

const licenses = join(output, 'licenses')
mkdirSync(licenses, { recursive: true })
copyFileSync(join(fabric, 'LICENSE'), join(licenses, 'fabric.txt'))
cpSync(join(fabric, 'licenses'), join(licenses, 'fabric-third-party'), { recursive: true })
copyFileSync(join(speech, 'engines/speech/LICENSE'), join(licenses, 'speech.txt'))
copyFileSync(
  join(speech, 'engines/speech/third_party/whisper.cpp/LICENSE'),
  join(licenses, 'whisper-cpp.txt')
)
copyFileSync(join(speech, 'engines/speech/parakeet/LICENSE'), join(licenses, 'parakeet-cpp.txt'))
copyFileSync(
  join(speech, 'engines/speech/parakeet/NOTICE'),
  join(licenses, 'parakeet-cpp-notice.txt')
)
copyFileSync(join(dawn, 'emdawnwebgpu_pkg/webgpu/src/LICENSE'), join(licenses, 'dawn-webgpu.txt'))
copyFileSync(
  join(dawn, 'emdawnwebgpu_pkg/webgpu_cpp/LICENSE'),
  join(licenses, 'dawn-webgpu-cpp.txt')
)
copyFileSync(join(compiler.root, 'LICENSE'), join(licenses, 'emscripten.txt'))
copyFileSync(
  join(compiler.root, 'system/lib/libc/musl/COPYRIGHT'),
  join(licenses, 'emscripten-musl.txt')
)
copyFileSync(
  join(compiler.root, 'system/lib/libcxx/LICENSE.TXT'),
  join(licenses, 'emscripten-libcxx.txt')
)
copyFileSync(
  join(compiler.root, 'system/lib/libcxxabi/LICENSE.TXT'),
  join(licenses, 'emscripten-libcxxabi.txt')
)
copyFileSync(
  join(compiler.root, 'system/lib/compiler-rt/LICENSE.TXT'),
  join(licenses, 'emscripten-compiler-rt.txt')
)

writeFileSync(
  join(output, 'build-manifest.json'),
  `${JSON.stringify(
    {
      ...lock,
      speech: speechSource,
      compiler: compiler.version,
      variants: {
        [VARIANT]: {
          wasmSha256: digest('sha256', join(output, `${VARIANT}.wasm`)),
          moduleSha256: digest('sha256', join(output, `${VARIANT}.mjs`))
        }
      }
    },
    null,
    2
  )}\n`
)
validateWebPrebuild(root, output)
console.log(`Browser prebuild written to ${output}`)
