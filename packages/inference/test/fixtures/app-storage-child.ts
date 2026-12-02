// Another QVAC process for the app storage tests. It reports to <resultFile>
// as JSON, so the parent never depends on stdout flushing, then stays alive for
// <ms> so the parent can observe what it holds.
//
// argv: <mode> <home> <resultFile> <ms> <appName> <modelsDir> [sharedPath]
//   registry  Open this process's registry store and keep it open.
//   hold      Link <sharedPath> into the app and hold it as a loaded model does.
//   engine    Start the engine with a first request, as an app does.
import fs from 'bare-fs'
import env from 'bare-env'
import { QVACRegistryClient } from '@qvac/registry-client'
import { initEnv } from '@/runtime/env'
import { setConfig } from '@/runtime/state'
import { getRunDir } from '@/runtime/app-storage'
import { getRegistryClient } from '@/runtime/registry-client'
import { linkModelPath } from '@/utils/cache/model-links'
import { send } from '@/dispatch'
import type { Request } from '@/schemas'

const [mode, home, resultFile, ms, appName, modelsDir, sharedPath] = Bare.argv.slice(2)

function report(result: Record<string, unknown>): void {
  fs.writeFileSync(resultFile!, JSON.stringify(result))
}

async function run(): Promise<void> {
  initEnv({ homeDir: home! })
  setConfig({ appName: appName!, cacheDirectory: modelsDir!, loggerConsoleOutput: false })

  if (mode === 'registry') {
    // Open only the store: the real lock is taken, nothing touches the network.
    const proto = QVACRegistryClient.prototype as unknown as Record<string, unknown>
    proto['_open'] = async function (this: { corestore: { ready(): Promise<void> } }) {
      await this.corestore.ready()
    }
    await getRegistryClient()
    report({ ok: true, runDir: getRunDir() })
  } else if (mode === 'hold') {
    const linked = await linkModelPath(sharedPath!)
    report({ ok: true, runDir: getRunDir(), path: linked.path })
  } else if (mode === 'engine') {
    // Engine startup takes its home from the environment.
    env['HOME'] = home!
    if (env['SNAP_USER_COMMON'] !== undefined) env['SNAP_USER_COMMON'] = home!
    await send({ type: 'getRuntimeCapabilities' } as Request)
    report({ ok: true, runDir: getRunDir() })
  } else {
    report({ ok: false, error: `unknown mode: ${mode}` })
    Bare.exit(1)
  }
  setTimeout(() => Bare.exit(0), Number(ms))
}

run().catch((error: unknown) => {
  report({ ok: false, error: error instanceof Error ? error.message : String(error) })
  Bare.exit(1)
})
