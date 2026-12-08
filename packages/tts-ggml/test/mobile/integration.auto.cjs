'use strict'
require('./integration-runtime.cjs')

// AUTO-GENERATED FILE. Run `npm run test:mobile:generate` to update.
// Each function mirrors a single file under test/integration/.

/* global runIntegrationModule */

async function runAddonTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/addon.test.js', options)
}

async function runAudio8StreamingTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/audio8-streaming.test.js', options)
}

async function runAudio8Test (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/audio8.test.js', options)
}

async function runChatterboxKvCacheGpuTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/chatterbox-kv-cache-gpu.test.js', options)
}

async function runChatterboxMtlTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/chatterbox-mtl.test.js', options)
}

async function runChatterboxSpeedTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/chatterbox-speed.test.js', options)
}

async function runCoremlExitTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/coreml-exit.test.js', options)
}

async function runCosyvoice3CloneTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/cosyvoice3-clone.test.js', options)
}

async function runCosyvoice3LavasrTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/cosyvoice3-lavasr.test.js', options)
}

async function runCosyvoice3Test (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/cosyvoice3.test.js', options)
}

async function runFabricControlsTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/fabric-controls.test.js', options)
}

async function runFitTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/fit.test.js', options)
}

async function runGpuSmokeTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/gpu-smoke.test.js', options)
}

async function runLavasrEnhancerTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/lavasr-enhancer.test.js', options)
}

async function runMossFitTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/moss-fit.test.js', options)
}

async function runMossSfxFitTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/moss-sfx-fit.test.js', options)
}

async function runMossSfxTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/moss-sfx.test.js', options)
}

async function runMossSpeechTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/moss-speech.test.js', options)
}

async function runMossTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/moss.test.js', options)
}

async function runMultipleRunsTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/multiple-runs.test.js', options)
}

async function runNativeOptionsTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/native-options.test.js', options)
}

async function runOutputSampleRateTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/output-sample-rate.test.js', options)
}

async function runParlerWerTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/parler-wer.test.js', options)
}

async function runParlerTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/parler.test.js', options)
}

async function runPocketIntegrationTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/pocket.integration.test.js', options)
}

async function runRtfBenchmarkTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/rtf-benchmark.test.js', options)
}

async function runStreamingBenchmarkTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/streaming-benchmark.test.js', options)
}

async function runSupertonicMtlTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/supertonic-mtl.test.js', options)
}

async function runSupertonicTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/supertonic.test.js', options)
}

async function runSupertonic3QuantTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/supertonic3-quant.test.js', options)
}

async function runVoiceControlsTest (options = {}) { // eslint-disable-line no-unused-vars
  return runIntegrationModule('../integration/voice-controls.test.js', options)
}

module.exports = {
  runAddonTest,
  runAudio8StreamingTest,
  runAudio8Test,
  runChatterboxKvCacheGpuTest,
  runChatterboxMtlTest,
  runChatterboxSpeedTest,
  runCoremlExitTest,
  runCosyvoice3CloneTest,
  runCosyvoice3LavasrTest,
  runCosyvoice3Test,
  runFabricControlsTest,
  runFitTest,
  runGpuSmokeTest,
  runLavasrEnhancerTest,
  runMossFitTest,
  runMossSfxFitTest,
  runMossSfxTest,
  runMossSpeechTest,
  runMossTest,
  runMultipleRunsTest,
  runNativeOptionsTest,
  runOutputSampleRateTest,
  runParlerWerTest,
  runParlerTest,
  runPocketIntegrationTest,
  runRtfBenchmarkTest,
  runStreamingBenchmarkTest,
  runSupertonicMtlTest,
  runSupertonicTest,
  runSupertonic3QuantTest,
  runVoiceControlsTest
}
