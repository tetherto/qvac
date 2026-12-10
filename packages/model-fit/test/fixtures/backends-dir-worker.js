// Each invocation gets a fresh native backend registry.
const process = require('bare-process')
const path = require('bare-path')

const [packageDir, entryPoint, backendsDir] = process.argv.slice(2)
const llamaConfig = entryPoint.startsWith('llamaConfig')
const binding = llamaConfig
  ? 'binding-internal.js'
  : entryPoint.startsWith('params')
    ? 'binding.js'
    : 'index.js'
const api = require(path.join(packageDir, binding))
const config = { modelPath: path.join(backendsDir, 'missing.gguf'), backendsDir }
if (llamaConfig) {
  config.loadKind = 'completion'
  config.params = { device: 'cpu' }
}

Promise.resolve(api[entryPoint](config))
  .then((result) => {
    console.log(JSON.stringify({ entryPoint, reason: result.reason }))
  })
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
