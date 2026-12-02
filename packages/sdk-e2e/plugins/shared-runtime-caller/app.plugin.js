// Expo config plugin: packs caller.mjs into caller.bundle.mjs during prebuild,
// before Metro reads it. The bundle refers to native addons by their linked
// names, and the QVAC Expo plugin already links every addon the caller uses,
// because the SDK worker uses them too.

const { execFileSync } = require('node:child_process')
const path = require('node:path')
const { withDangerousMod } = require('@expo/config-plugins')

// Devices only: the runtime's socket path does not fit in an iOS simulator's
// app container, so the caller has nothing to connect to there.
const HOSTS = {
  android: ['android-arm64'],
  ios: ['ios-arm64']
}

function packCallerWorklet(config) {
  const { platform, projectRoot } = config.modRequest
  const hosts = HOSTS[platform].flatMap((host) => ['--host', host])
  execFileSync(
    'npx',
    [
      'bare-pack',
      ...hosts,
      '--linked',
      '--out',
      path.join(__dirname, 'caller.bundle.mjs'),
      path.join(__dirname, 'caller.mjs')
    ],
    { cwd: projectRoot, stdio: 'inherit' }
  )
  return config
}

module.exports = function withSharedRuntimeCallerWorklet(config) {
  config = withDangerousMod(config, ['android', packCallerWorklet])
  config = withDangerousMod(config, ['ios', packCallerWorklet])
  return config
}
