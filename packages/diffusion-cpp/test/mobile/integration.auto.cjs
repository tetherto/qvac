'use strict'
require('./integration-runtime.cjs')

// AUTO-GENERATED FILE. Run `npm run test:mobile:generate` to update.
// Each function mirrors a single file under test/integration/.

/* global runIntegrationModule */

async function runAbotWorldTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/abot-world.test.js', options)
}

async function runApiBehaviorTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/api-behavior.test.js', options)
}

async function runCoremlTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/coreml.test.js', options)
}

async function runEsrganBackendDeviceTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/esrgan-backend-device.test.js', options)
}

async function runFitTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/fit.test.js', options)
}

async function runFlux2CoremlFitTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/flux2-coreml-fit.test.js', options)
}

async function runGenerateImageEsrganUpscaleTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/generate-image-esrgan-upscale.test.js', options)
}

async function runGenerateImageFibo2EditTurboTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/generate-image-fibo2-edit-turbo.test.js', options)
}

async function runGenerateImageFlux2FusionSurjectiveTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/generate-image-flux2-fusion-surjective.test.js', options)
}

async function runGenerateImageFlux2FusionTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/generate-image-flux2-fusion.test.js', options)
}

async function runGenerateImageFlux2I2iLargeTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/generate-image-flux2-i2i-large.test.js', options)
}

async function runGenerateImageFlux2I2iTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/generate-image-flux2-i2i.test.js', options)
}

async function runGenerateImageFlux2Test (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/generate-image-flux2.test.js', options)
}

async function runGenerateImageFlux3I2iTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/generate-image-flux3-i2i.test.js', options)
}

async function runGenerateImageIdeogramTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/generate-image-ideogram.test.js', options)
}

async function runGenerateImageSd3I2iTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/generate-image-sd3-i2i.test.js', options)
}

async function runGenerateImageSd3Test (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/generate-image-sd3.test.js', options)
}

async function runGenerateImageSdxlTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/generate-image-sdxl.test.js', options)
}

async function runGenerateImageSdxsTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/generate-image-sdxs.test.js', options)
}

async function runGenerateImageTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/generate-image.test.js', options)
}

async function runGenerateVideoLtxTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/generate-video-ltx.test.js', options)
}

async function runGenerateVideoWanTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/generate-video-wan.test.js', options)
}

async function runGenerateVideoWan22Test (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/generate-video-wan22.test.js', options)
}

async function runInputValidationTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/input-validation.test.js', options)
}

async function runLoraBridgeTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/lora-bridge.test.js', options)
}

async function runMainGpuBackendTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/main-gpu-backend.test.js', options)
}

async function runModelLoadingTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/model-loading.test.js', options)
}

async function runPrebuildDynamicLinkingTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/prebuild-dynamic-linking.test.js', options)
}

module.exports = {
  runAbotWorldTest,
  runApiBehaviorTest,
  runCoremlTest,
  runEsrganBackendDeviceTest,
  runFitTest,
  runFlux2CoremlFitTest,
  runGenerateImageEsrganUpscaleTest,
  runGenerateImageFibo2EditTurboTest,
  runGenerateImageFlux2FusionSurjectiveTest,
  runGenerateImageFlux2FusionTest,
  runGenerateImageFlux2I2iLargeTest,
  runGenerateImageFlux2I2iTest,
  runGenerateImageFlux2Test,
  runGenerateImageFlux3I2iTest,
  runGenerateImageIdeogramTest,
  runGenerateImageSd3I2iTest,
  runGenerateImageSd3Test,
  runGenerateImageSdxlTest,
  runGenerateImageSdxsTest,
  runGenerateImageTest,
  runGenerateVideoLtxTest,
  runGenerateVideoWanTest,
  runGenerateVideoWan22Test,
  runInputValidationTest,
  runLoraBridgeTest,
  runMainGpuBackendTest,
  runModelLoadingTest,
  runPrebuildDynamicLinkingTest
}
