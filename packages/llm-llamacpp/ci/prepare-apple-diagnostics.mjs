// Isolated validation ref: preserve the ordinary app and model preparation,
// then restrict the paid device run to the original failing Gemma runner.
import './stage-ios-vm-prebuilds.mjs'
import { emitOutputs } from '../../../scripts/ci/mobile-prestage.mjs'

await import('./prepare-mobile.mjs')

emitOutputs({
  'test-groups': JSON.stringify([{ name: 'gemma4Diagnostics', grep: 'runGemma4Test' }]),
  'device-env': 'QVAC_VM_TRACE=1',
  'mocha-timeout-ms': '360000',
  'per-test-timeout-minutes': '8'
})
