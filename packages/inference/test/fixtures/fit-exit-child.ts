import fs from 'bare-fs'
import os from 'bare-os'

import type { FitProbeRequest } from '@/model-fit/run/engine'
import { runFit, runningMarkerPath } from '@/model-fit/run/run'

const [stateDir, ending, probeJson] = Bare.argv.slice(2)
const probe = JSON.parse(probeJson!) as FitProbeRequest

const hangs = ending === 'exit-hung'
const fit = runFit(probe, {
  stateDir: stateDir!,
  callFit: () => new Promise(() => {}),
  ...(hangs && { timeoutMs: 10 })
})

if (hangs) {
  void fit.then(() => Bare.exit(0))
} else {
  const marker = runningMarkerPath(stateDir!, probe)
  const started = setInterval(() => {
    try {
      fs.accessSync(marker)
    } catch {
      return
    }
    clearInterval(started)
    if (ending === 'exit') Bare.exit(0)
    else os.kill(os.pid(), 'SIGKILL')
  }, 5)
}
