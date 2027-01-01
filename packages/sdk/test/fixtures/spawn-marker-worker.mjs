import fs from 'bare-fs'
import os from 'bare-os'

// Records that the worker started, then fails before it is ready.
fs.writeFileSync(os.getEnv('QVAC_TEST_SPAWN_MARKER'), 'spawned')
throw new Error('the worker must not start')
