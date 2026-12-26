'use strict'

// A Wasm trap, or a JSPI SuspendError: the engine that raised it can no longer be used.
function isFatalWasmError(error) {
  return (
    error instanceof WebAssembly.RuntimeError ||
    error?.name === 'RuntimeError' ||
    error?.name === 'SuspendError'
  )
}

module.exports = { isFatalWasmError }
