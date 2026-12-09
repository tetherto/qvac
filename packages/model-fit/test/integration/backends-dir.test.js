'use strict'

const test = require('brittle')
const fs = require('bare-fs')
const process = require('bare-process')
const path = require('bare-path')
const { fitParams, fitParamsAsync } = require('../..')
const { paramsFit, paramsFitAsync } = require('../../binding')

// ModelFitBackendsDirIsolation (CTest) checks actual library loads in fresh
// processes; this shared desktop/mobile test also covers directory validation.
test('legacy backend directories are ignored by public and native fit entry points', async (t) => {
  const directory = fs.mkdtempSync(
    path.join(global.testDir || process.cwd(), 'model-fit-backends-')
  )
  const modelPath = path.join(directory, 'missing.gguf')
  try {
    for (const backendsDir of ['relative/backends', path.join(directory, 'missing'), directory]) {
      for (const fit of [fitParams, fitParamsAsync, paramsFit, paramsFitAsync]) {
        const result = await fit({ modelPath, backendsDir })
        t.is(result.reason, 'model-unreadable', 'model validation uses the discovered backends')
      }
    }
  } finally {
    fs.rmdirSync(directory)
  }
})
