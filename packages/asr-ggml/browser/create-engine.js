'use strict'

async function defaultFactory(options) {
  const engine = await import('../prebuilds/web/asr-ggml.mjs')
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
