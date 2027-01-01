// Same as packages/llm-llamacpp/browser/fatal-error.js. Change both together.
'use strict'

// A WebAssembly trap: the engine that raised it can no longer be used.
function isFatalWasmError(error) {
  return error instanceof WebAssembly.RuntimeError || error?.name === 'RuntimeError'
}

module.exports = { isFatalWasmError }
