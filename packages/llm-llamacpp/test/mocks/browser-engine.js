'use strict'

const binding = require('../../binding.browser.js')
const { memoryFs } = require('./browser-opfs.js')

function finetuneEngine(options) {
  const module = {
    FS: memoryFs(),
    finetuneParams: [],
    // The cancel mode each stopped run saw: 2 saves a pause checkpoint.
    cancelModes: [],
    ccall(name, _returnType, _types, args) {
      if (name === 'qvac_web_create') return 1
      if (name === 'qvac_web_finetune') {
        module.finetuneParams.push(JSON.parse(args[2]))
        return new Promise((resolve) => {
          const poll = () => {
            const mode = options.qvacCancelMode(args[0], args[1])
            if (mode === 0) return setTimeout(poll, 0)
            module.cancelModes.push(mode)
            options.qvacEmit(
              args[0],
              args[1],
              'JobEnded',
              JSON.stringify({ op: 'finetune', status: 'PAUSED' })
            )
            options.qvacEmit(args[0], args[1], 'JobEnded', '{}')
            resolve(0)
          }
          options.qvacEmit(
            args[0],
            args[1],
            'FinetuneProgress',
            JSON.stringify({ stats: { global_steps: 1 } })
          )
          poll()
        })
      }
      if (name === 'qvac_web_result') return '{}'
      return 0
    }
  }
  return module
}

function completedFinetuneEngine(options) {
  const module = {
    FS: memoryFs(),
    ccall(name, _returnType, _types, args) {
      if (name === 'qvac_web_create') return 1
      if (name === 'qvac_web_finetune') {
        const params = JSON.parse(args[2])
        module.FS.set(`${params.outputParametersDir}/adapter.gguf`, Uint8Array.of(7, 8, 9))
        module.FS.set(
          `${params.checkpointSaveDir}/pause_checkpoint_step_1/state.bin`,
          Uint8Array.of(1, 2, 3)
        )
        module.FS.set(
          `${params.checkpointSaveDir}/checkpoint_step_2/state.bin`,
          Uint8Array.of(4, 5, 6)
        )
        const periodic = `${params.checkpointSaveDir}/checkpoint_step_2`
        return options.qvacPersistPath(args[0], periodic).then(() => {
          module.FS.unlink(`${params.checkpointSaveDir}/pause_checkpoint_step_1/state.bin`)
          module.FS.rmdir(`${params.checkpointSaveDir}/pause_checkpoint_step_1`)
          options.qvacEmit(
            args[0],
            args[1],
            'JobEnded',
            JSON.stringify({ op: 'finetune', status: 'COMPLETED' })
          )
          options.qvacEmit(args[0], args[1], 'JobEnded', '{}')
          return 0
        })
      }
      if (name === 'qvac_web_result') return '{}'
      return 0
    }
  }
  return module
}

function persistenceOrderingEngine(options, cooperative = false) {
  const submitted = new Map()
  let nextHandle = 1
  const module = {
    FS: memoryFs(),
    runCalls: 0,
    finetuneCalls: 0,
    destroyCalls: 0,
    discardCalls: 0,
    ccall(name, _returnType, _types, args) {
      if (name === 'qvac_web_create') return nextHandle++
      if (name === 'qvac_web_destroy') {
        module.destroyCalls++
        return 0
      }
      if (name === 'qvac_web_supports_cooperative') return cooperative ? 1 : 0
      if (name === 'qvac_web_validate' || name === 'qvac_web_validate_batch') return 0
      if (name === 'qvac_web_run') {
        const messages = JSON.parse(args[2])
        module.runCalls++
        for (const cacheKey of new Set(
          messages.map((message) => message.cacheKey).filter(Boolean)
        )) {
          module.FS.set(cacheKey, Uint8Array.of(module.runCalls))
        }
        options.qvacEmit(args[0], args[1], 'JobEnded', '{}')
        return 0
      }
      if (name === 'qvac_web_submit') {
        submitted.set(args[0], { id: args[1], messages: JSON.parse(args[3]) })
        return 0
      }
      if (name === 'qvac_web_step') {
        const pending = submitted.get(args[0])
        if (!pending) return 0
        submitted.delete(args[0])
        module.runCalls++
        for (const cacheKey of new Set(
          pending.messages.map((message) => message.cacheKey).filter(Boolean)
        )) {
          module.FS.set(cacheKey, Uint8Array.of(module.runCalls))
        }
        options.qvacEmit(args[0], pending.id, 'JobEnded', '{}')
        return 0
      }
      if (name === 'qvac_web_active_slots') return submitted.has(args[0]) ? 1 : 0
      if (name === 'qvac_web_discard_cache' || name === 'qvac_web_cache_request') {
        if (name === 'qvac_web_discard_cache' || args[3] === 1) module.discardCalls++
        return 0
      }
      if (name === 'qvac_web_finetune') {
        const params = JSON.parse(args[2])
        module.finetuneCalls++
        module.FS.set(
          `${params.outputParametersDir}/adapter.gguf`,
          Uint8Array.of(module.finetuneCalls)
        )
        options.qvacEmit(
          args[0],
          args[1],
          'JobEnded',
          JSON.stringify({ op: 'finetune', status: 'COMPLETED' })
        )
        options.qvacEmit(args[0], args[1], 'JobEnded', '{}')
        return 0
      }
      if (name === 'qvac_web_result') return '{}'
      return 0
    }
  }
  return module
}

// The last unload releases the engine, so the next load gets a fresh one.
async function nextEngineIsFresh(module) {
  const handle = binding.createInstance({}, { path: '', config: {} }, () => {})
  await binding.activate(handle).catch(() => {})
  const fresh = handle.engine.module !== module
  await binding.destroyInstance(handle)
  return fresh
}

module.exports = {
  completedFinetuneEngine,
  finetuneEngine,
  nextEngineIsFresh,
  persistenceOrderingEngine
}
