// Expo config plugin: packs caller.mjs during prebuild and writes it, before
// Metro reads it, as caller.bundle.mjs next to the compiled mobile executor
// that imports it. The bundle refers to native addons by their linked
// names, and the QVAC Expo plugin already links every addon the caller uses,
// because the SDK worker uses them too.

const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

// The mobile e2e legs run on devices, so only device prebuilds are linked.
const HOSTS = {
  android: ['android-arm64'],
  ios: ['ios-arm64']
}

// iOS runs worklets on JavaScriptCore, which has no ES modules. The modules
// are lowered to the syntax and CommonJS format bare-stow uses for the SDK
// worker on JavaScriptCore; Android loads the same bundle.
const LOWER_OPTIONS = { target: 'es2021', format: 'cjs' }

const EXECUTORS_DIR = path.join('dist', 'runners', 'js', 'mobile', 'executors')

// The SDK packs its own worker with bare-stow, so the converter bare-stow uses
// is installed with the SDK.
function requireBesideBareStow(sdk, name) {
  const stow = path.dirname(require.resolve('bare-stow/package', { paths: [sdk] }))
  return require(require.resolve(name, { paths: [stow] }))
}

function packCallerWorklet(config) {
  const { platform, projectRoot } = config.modRequest
  const hosts = HOSTS[platform].flatMap((host) => ['--host', host])
  // bare-pack resolves imports from the folder of the entry. The SDK's worker
  // resolves @qvac/inference from the SDK's folder, and the app can hold
  // other copies of it, so the caller is packed from a folder inside the SDK's
  // and runs the copy the worker runs.
  const sdk = path.dirname(require.resolve('@qvac/sdk/package', { paths: [projectRoot] }))
  const workDir = path.join(sdk, '.shared-runtime-caller')
  fs.rmSync(workDir, { recursive: true, force: true })
  fs.mkdirSync(workDir, { recursive: true })
  const entry = path.join(workDir, 'caller.mjs')
  fs.copyFileSync(path.join(__dirname, 'caller.mjs'), entry)
  const packed = path.join(workDir, 'caller.bundle')
  execFileSync('npx', ['bare-pack', ...hosts, '--linked', '--out', packed, entry], {
    cwd: projectRoot,
    stdio: 'inherit'
  })
  const lower = requireBesideBareStow(sdk, 'bare-bundle-lower')
  const bundle = lower(fs.readFileSync(packed), LOWER_OPTIONS)
  fs.rmSync(workDir, { recursive: true, force: true })
  // The form bare-pack writes for an output named *.bundle.mjs.
  const text = bundle.toBuffer().toString('utf8')
  fs.writeFileSync(
    path.join(projectRoot, EXECUTORS_DIR, 'caller.bundle.mjs'),
    `export default ${JSON.stringify(text)}\n`
  )
  return config
}

module.exports = function withSharedRuntimeCallerWorklet(config) {
  // The app is configured with this file's path, so Node resolves this
  // require from the sdk-e2e folder; the app's own copy is the one Expo runs.
  const projectRoot = config._internal?.projectRoot ?? process.cwd()
  const { withDangerousMod } = require(
    require.resolve('@expo/config-plugins', { paths: [projectRoot] })
  )
  config = withDangerousMod(config, ['android', packCallerWorklet])
  config = withDangerousMod(config, ['ios', packCallerWorklet])
  return config
}
