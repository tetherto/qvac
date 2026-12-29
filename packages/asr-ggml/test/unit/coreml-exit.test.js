'use strict'

// coremlShutdownForExit() (lib/coremlExit.js) against a stand-in binding: the
// real native hook is terminal for the whole process, so this suite never
// reaches it.

const test = require('brittle')
const fs = require('bare-fs')
const path = require('bare-path')

function loadCoremlExit(drained = true) {
  const filename = path.resolve(__dirname, '../../lib/coremlExit.js')
  const calls = []
  const binding = {
    coremlShutdownForExit(timeoutMs) {
      calls.push(timeoutMs)
      return Promise.resolve(drained)
    }
  }
  const module = { exports: {} }
  new Function('module', 'exports', 'require', fs.readFileSync(filename, 'utf8'))(
    module,
    module.exports,
    (name) => (name === '../binding.js' ? binding : require(name))
  )
  return { coremlShutdownForExit: module.exports.coremlShutdownForExit, calls }
}

test('ASRGgml.coremlShutdownForExit is the lib/coremlExit.js function', (t) => {
  const { coremlShutdownForExit } = require('../../lib/coremlExit.js')
  t.is(typeof coremlShutdownForExit, 'function')
  t.is(require('../../index.js').coremlShutdownForExit, coremlShutdownForExit)
})

test('coremlShutdownForExit passes the timeout to the native hook and returns its result', async (t) => {
  const drained = loadCoremlExit(true)
  t.is(await drained.coremlShutdownForExit(0), true)
  t.is(await drained.coremlShutdownForExit(1500.5), true)
  t.alike(drained.calls, [0, 1500.5])

  const timedOut = loadCoremlExit(false)
  t.is(await timedOut.coremlShutdownForExit(10), false)
  t.alike(timedOut.calls, [10])
})

test('coremlShutdownForExit rejects a timeout that is not a finite number, 0 or more', async (t) => {
  const { coremlShutdownForExit, calls } = loadCoremlExit()
  for (const timeoutMs of [undefined, null, '100', -1, NaN, Infinity, -Infinity]) {
    await t.exception.all(
      coremlShutdownForExit(timeoutMs),
      /timeoutMs must be a finite number, 0 or more/
    )
  }
  t.is(calls.length, 0, 'the native hook is never reached')
})
