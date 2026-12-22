import test from 'brittle'
import os from 'bare-os'
import path from 'bare-path'
import { spawn } from 'bare-subprocess'

import { ERROR_CODES } from '@/schemas/index'

const GIB = 1024 ** 3
const BARE = Bare.argv[0] ?? 'bare'
const CHILD = path.resolve(os.cwd(), 'test/dist/test/fixtures/fit-config-child.js')

interface ChildOutcome {
  refused: boolean
  code?: string
  warnings: string[]
  createdWith?: number
  fitted: boolean
}

/** `setConfig()` runs once per process, so each config loads in its own. */
function loadWithConfig(config: object, call: object = {}): Promise<ChildOutcome> {
  return new Promise((resolve, reject) => {
    const child = spawn(BARE, [CHILD, JSON.stringify(config), JSON.stringify(call)], {
      stdio: ['ignore', 'pipe', 'inherit']
    })
    let output = ''
    child.stdout?.on('data', (chunk: unknown) => {
      output += String(chunk)
    })
    child.on('exit', (code: number | null) => {
      const line = output.split('\n').find((entry) => entry.startsWith('RESULT '))
      if (code !== 0 || line === undefined) {
        reject(new Error(`the child ended with code ${code}: ${output}`))
        return
      }
      resolve(JSON.parse(line.slice('RESULT '.length)) as ChildOutcome)
    })
  })
}

const REFUSING = { modelFit: { policy: 'refuse', reserveBytes: 15 * GIB } }

test('config: refuse with a large reserve stops a load that sets no fit options', async (t) => {
  const outcome = await loadWithConfig(REFUSING)
  t.ok(outcome.refused)
  t.is(outcome.code, ERROR_CODES.MODEL_FIT_REFUSED)
  t.alike(outcome.warnings, [])
})

test("config: the call's policy wins, and the config's reserve reaches the load", async (t) => {
  const outcome = await loadWithConfig(REFUSING, { modelFit: { policy: 'log' } })
  t.absent(outcome.refused, 'the model loads')
  t.is(outcome.createdWith, 15 * GIB)
})

test('config: the deprecated modelFitPolicy refuses the load and warns', async (t) => {
  const outcome = await loadWithConfig({
    modelFitPolicy: 'refuse',
    modelFit: { reserveBytes: 15 * GIB }
  })
  t.ok(outcome.refused)
  t.is(outcome.code, ERROR_CODES.MODEL_FIT_REFUSED)
  t.alike(outcome.warnings, ['"modelFitPolicy" is deprecated. Use "modelFit.policy".'])
})

test('config: under policy off the check does not run and the reserve still reaches the load', async (t) => {
  const outcome = await loadWithConfig({ modelFit: { policy: 'off', reserveBytes: 3 * GIB } })
  t.absent(outcome.refused)
  t.absent(outcome.fitted, 'no fit check')
  t.is(outcome.createdWith, 3 * GIB)
})
