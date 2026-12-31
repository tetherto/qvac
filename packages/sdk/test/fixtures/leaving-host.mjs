// Host for worker-host-gone.test.ts: loads the model file it is given, then
// exits without close(), or waits to be killed.

import { loadModel } from '../../dist/src/index.js'

const [modelSrc, how] = process.argv.slice(2)
await loadModel({ modelSrc, modelType: 'crashable', modelConfig: {} })
process.stdout.write('READY\n', () => {
  if (how === 'exit') process.exit(0)
})
setInterval(() => {}, 1000)
