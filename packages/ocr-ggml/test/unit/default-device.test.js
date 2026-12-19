'use strict'

const test = require('brittle')
const os = require('bare-os')
const OcrGgml = require('../..').OcrGgml
const { defaultBackendDevice, resolveBackendDevice } = require('../../lib/default-device')

test('defaultBackendDevice: EasyOCR on Apple-silicon macOS uses metal', (t) => {
  t.is(defaultBackendDevice(undefined, 'darwin', 'arm64'), 'metal', 'pipelineType unset')
  t.is(defaultBackendDevice('easyocr', 'darwin', 'arm64'), 'metal', 'pipelineType easyocr')
})

test('defaultBackendDevice: DocTR and other hosts keep the CPU default', (t) => {
  t.absent(defaultBackendDevice('doctr', 'darwin', 'arm64'), 'doctr on macOS')
  t.absent(defaultBackendDevice('easyocr', 'darwin', 'x64'), 'Intel Mac')
  for (const platform of ['ios', 'android', 'linux', 'win32']) {
    t.absent(defaultBackendDevice('easyocr', platform, 'arm64'), platform)
  }
})

test('resolveBackendDevice: a set backendDevice always wins', (t) => {
  for (const backendDevice of ['cpu', 'vulkan', 'metal', 'opencl']) {
    t.is(resolveBackendDevice({ backendDevice }), backendDevice, backendDevice)
    t.is(
      resolveBackendDevice({ backendDevice, pipelineType: 'doctr' }),
      backendDevice,
      backendDevice + ' with doctr'
    )
  }
})

async function loadedConfig(params) {
  const created = []
  const ocr = new OcrGgml({
    params: { pathDetector: 'unused', pathRecognizer: 'unused', ...params }
  })
  ocr._createAddon = (configurationParams) => {
    created.push(configurationParams)
    return {
      activate: () => Promise.resolve(),
      destroy: () => Promise.resolve(),
      cancel: () => Promise.resolve(),
      getBackendInfo: () => null
    }
  }
  await ocr.load()
  await ocr.unload()
  return created[0]
}

test('OcrGgml.load forwards the platform default when backendDevice is unset', async (t) => {
  const expected = defaultBackendDevice(undefined, os.platform(), os.arch())
  const easy = await loadedConfig({ langList: ['en'] })
  t.is(
    easy.backendDevice,
    expected,
    'easyocr gets ' + String(expected) + ' on ' + os.platform() + '/' + os.arch()
  )

  const doctr = await loadedConfig({ pipelineType: 'doctr' })
  t.absent(doctr.backendDevice, 'doctr leaves backendDevice unset')

  const explicit = await loadedConfig({ langList: ['en'], backendDevice: 'cpu' })
  t.is(explicit.backendDevice, 'cpu', 'explicit cpu is forwarded unchanged')
})
