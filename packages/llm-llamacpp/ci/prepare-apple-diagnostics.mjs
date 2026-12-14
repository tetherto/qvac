// Isolated validation ref: preserve the ordinary app and model preparation,
// then restrict the paid device run to the original failing Gemma runner.
import './prepare-mobile.mjs'
import { emitOutputs } from '../../../scripts/ci/mobile-prestage.mjs'

emitOutputs({
  'test-groups': JSON.stringify([{ name: 'gemma4Diagnostics', grep: 'runGemma4Test' }]),
  'device-env': 'QVAC_SERVER_DIAGNOSTICS=1',
  'mocha-timeout-ms': '360000',
  'per-test-timeout-minutes': '8'
})
