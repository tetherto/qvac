// Each invocation gets a fresh native backend registry.
const process = require('bare-process')
const path = require('bare-path')

const [packageDir, entryPoint, backendsDir] = process.argv.slice(2)
const native = entryPoint.startsWith('params')
const api = require(path.join(packageDir, native ? 'binding.js' : 'index.js'))

Promise.resolve(api[entryPoint]({ modelPath: path.join(backendsDir, 'missing.gguf'), backendsDir }))
  .then((result) => {
    if (result.reason !== 'model-unreadable') throw new Error(JSON.stringify(result))
    console.log(JSON.stringify({ entryPoint, reason: result.reason }))
  })
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
