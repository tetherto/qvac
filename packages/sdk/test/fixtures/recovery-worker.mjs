// Worker for worker-lost-recovery.test.ts and worker-host-gone.test.ts: one
// plugin with no native addon, whose models end the worker on request. A model
// file that contains `crash` ends the worker while the model loads. One that
// contains `slow` takes 500 ms to unload, and writes a file beside it when done.

import fs from 'bare-fs'
import os from 'bare-os'
import { z } from 'zod'
import { definePlugin } from '@qvac/inference/surface'
import { startWorker } from '../../dist/src/worker/start.js'

function die() {
  os.kill(os.pid(), 'SIGKILL')
  return new Promise(() => {})
}

const handler = (run) => ({
  requestSchema: z.object({}),
  responseSchema: z.object({ value: z.any() }),
  streaming: false,
  handler: run
})

const plugin = definePlugin({
  modelType: 'crashable',
  displayName: 'Crashable',
  addonPackage: '@qvac/fake-crashable',
  loadConfigSchema: z.object({}),
  createModel: ({ modelPath }) => ({
    model: {
      load: async () => {
        if (fs.readFileSync(modelPath, 'utf8').includes('crash')) await die()
      },
      unload: async () => {
        if (!fs.readFileSync(modelPath, 'utf8').includes('slow')) return
        await new Promise((resolve) => setTimeout(resolve, 500))
        fs.writeFileSync(`${modelPath}.unloaded`, '')
      }
    }
  }),
  handlers: {
    pid: handler(async () => ({ value: os.pid() })),
    die: handler(die),
    throw: handler(() => {
      setTimeout(() => {
        throw new Error('uncaught')
      }, 0)
      return new Promise(() => {})
    }),
    hang: handler(() => new Promise(() => {}))
  }
})

export default function start({ ipc }, ready) {
  return startWorker(ipc, ready, { plugins: [plugin] })
}
