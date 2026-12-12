'use strict'

const MEMORY64_PROBE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 5, 3, 1, 4, 1])

function hasJspi() {
  return typeof WebAssembly.Suspending === 'function' && typeof WebAssembly.promising === 'function'
}

async function defaultFactory(options) {
  const memory64 = WebAssembly.validate(MEMORY64_PROBE)
  let engine
  if (hasJspi()) {
    engine = memory64
      ? await import('../prebuilds/web/llm-llamacpp-64-jspi.mjs')
      : await import('../prebuilds/web/llm-llamacpp-jspi.mjs')
  } else {
    engine = memory64
      ? await import('../prebuilds/web/llm-llamacpp-64.mjs')
      : await import('../prebuilds/web/llm-llamacpp.mjs')
  }
  return engine.default(options)
}

let factory = defaultFactory

function createEngine(options) {
  return factory(options)
}

createEngine.setFactory = (next) => {
  factory = next ?? defaultFactory
}

module.exports = createEngine
