// Another QVAC process for the app storage tests. It reports to <resultFile>
// as JSON, so the parent never depends on stdout flushing, then stays alive for
// <ms> so the parent can observe what it holds.
//
// argv: <mode> <home> <resultFile> <ms> <appName> <modelsDir> [sharedPath]
//   registry  Open this process's registry store and keep it open.
//   hold      Link <sharedPath> into the app and hold it as a loaded model does.
//   engine    Start the engine with a first request, as an app does.
//   close     Start the engine, then close it while it is still starting.
//   close-now Start the engine and close it at once, before startup reaches the run folder.
//   close-claim Start the engine, close it at once, then claim the app for removal.
//   cleanup   List storage through the public cleanupStorage() and report it.
import fs from 'bare-fs'
import env from 'bare-env'
import { QVACRegistryClient } from '@qvac/registry-client'
import { initEnv } from '@/runtime/env'
import { setConfig } from '@/runtime/state'
import { claimAppForRemoval, getAppDir, getRunDir } from '@/runtime/app-storage'
import { acquireRegistryClient } from '@/runtime/registry-client'
import { linkModelPath } from '@/utils/cache/model-links'
import { close, send } from '@/dispatch'
import { cleanupStorage } from '@/api/cleanup-storage'
import { registerPlugin } from '@/plugins'
import { makeFakePlugin } from './fake-plugin'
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
    await acquireRegistryClient()
    report({ ok: true, runDir: getRunDir() })
  } else if (mode === 'hold') {
    const linked = await linkModelPath(sharedPath!)
    report({ ok: true, runDir: getRunDir(), path: linked.path })
  } else if (mode === 'cleanup') {
    env['HOME'] = home!
    if (env['SNAP_USER_COMMON'] !== undefined) env['SNAP_USER_COMMON'] = home!
    registerPlugin(makeFakePlugin('fake-storage'))
    const listed = await cleanupStorage()
    report({ ok: true, unlinked: listed.unlinked.map((model) => model.model) })
  } else if (
    mode === 'engine' ||
    mode === 'close' ||
    mode === 'close-now' ||
    mode === 'close-claim'
  ) {
    // Engine startup takes its home from the environment.
    env['HOME'] = home!
    if (env['SNAP_USER_COMMON'] !== undefined) env['SNAP_USER_COMMON'] = home!
    const started = send({ type: 'getRuntimeCapabilities' } as Request)
    if (mode === 'close' || mode === 'close-now' || mode === 'close-claim') {
      if (mode === 'close') await new Promise<void>((resolve) => setTimeout(resolve, 300))
      await close()
      const release = mode === 'close-claim' ? claimAppForRemoval(getAppDir()) : null
      const outcome = await started.then(
        () => 'ran',
        () => 'rejected'
      )
      release?.()
      report({ ok: true, outcome, claimed: release !== null })
    } else {
      await started
      report({ ok: true, runDir: getRunDir() })
    }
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
