'use strict'

// bare-fs stand-in for the browser build. Model files are absolute OPFS paths
// or files handed over by path (globalThis[Symbol.for('qvac.browser.mountedFiles')]);
// binding.browser.js mounts them read-only when the model loads.
const { MOUNTED_FILES_KEY } = require('./model-files.js')

// OPFS cannot be checked synchronously, so an absolute path is accepted here
// and a missing file is reported when the model loads.
function existsSync(path) {
  if (typeof path !== 'string') return false
  return globalThis[MOUNTED_FILES_KEY]?.has(path) === true || path.startsWith('/')
}

function unsupported(name) {
  return () => {
    throw new Error(`fs.${name} is not supported in the browser build`)
  }
}

module.exports = {
  existsSync,
  // Engine sniffing reads the model's magic bytes; in the browser it fails
  // with INVALID_ENGINE, which asks for an explicit engine.
  openSync: unsupported('openSync'),
  readSync: unsupported('readSync'),
  closeSync: unsupported('closeSync')
}
