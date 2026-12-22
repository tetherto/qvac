// Expo config plugin of the mobile consumer app, used when expo-bare-kit adds Bare Kit: lists the
// app's second Bare worker with expo-bare-kit, which then links its addons in the same module as
// the QVAC worker's.
const fs = require('node:fs')
const { createRequire } = require('node:module')
const path = require('node:path')

const SOURCE = path.join(__dirname, '..', '..', 'shared', 'second-worker', 'worker.js')
const ENTRY = 'second-worker/worker.js'

module.exports = function withSecondWorker(config) {
  const projectRoot = config._internal?.projectRoot ?? process.cwd()
  // expo-bare-kit takes a worker only from inside the project.
  fs.mkdirSync(path.dirname(path.join(projectRoot, ENTRY)), { recursive: true })
  fs.copyFileSync(SOURCE, path.join(projectRoot, ENTRY))

  const appRequire = createRequire(path.join(projectRoot, 'package.json'))
  const { qvacWorkerOptions } = appRequire('@qvac/sdk/expo-plugin')
  const { withPlugins } = appRequire('expo/config-plugins')
  return withPlugins(config, [
    ['expo-bare-kit', { workers: [[ENTRY, qvacWorkerOptions(projectRoot)]] }]
  ])
}

module.exports.SECOND_WORKER_ENTRY = ENTRY
