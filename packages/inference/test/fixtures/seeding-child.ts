// Another process of an app for the seeding tests. It reports to <resultFile>
// as JSON, then stays alive for <ms> so the parent can observe what it holds.
//
// argv: <mode> <home> <resultFile> <ms> <modelsDir> <bootstrap JSON> [file] [name]
//   seed     Seed <file> at the dedicated address <name> and keep serving it.
//   paused   The same with seeding disabled in the config.
//   limit    Report the status with a configured upload limit.
//   mobile   Call the seeding API as a mobile runtime would.
import fs from 'bare-fs'
import os from 'bare-os'
import { initEnv } from '@/runtime/env'
import { setConfig, setRuntimeContext } from '@/runtime/state'
import { getRegisteredResourceCounts } from '@/runtime/runtime-lifecycle'
import { setSwarmBootstrapForTest } from '@/runtime/swarm-options'
import { getSeedingStatus, seedModel, stopSeeding } from '@/seeding/manager'

const [mode, home, resultFile, ms, modelsDir, bootstrap, file, name] = Bare.argv.slice(2)

function report(result: Record<string, unknown>): void {
  fs.writeFileSync(resultFile!, JSON.stringify(result))
}

async function outcome(call: () => unknown): Promise<string> {
  try {
    await call()
    return 'ok'
  } catch (error) {
    return (error as { name?: string }).name ?? 'Error'
  }
}

async function run(): Promise<void> {
  initEnv({ homeDir: home! })
  setSwarmBootstrapForTest(JSON.parse(bootstrap!) as { host: string; port: number }[])
  const base = { cacheDirectory: modelsDir!, loggerConsoleOutput: false }

  if (mode === 'seed') {
    setConfig(base)
    const seed = await seedModel({ modelSrc: file!, address: { name: name! } })
    report({ ok: true, pid: os.pid(), seed })
  } else if (mode === 'paused') {
    setConfig({ ...base, seeding: { enabled: false } })
    const seed = await seedModel({ modelSrc: file!, address: { name: name! } })
    report({
      ok: true,
      seed,
      status: getSeedingStatus(),
      swarms: getRegisteredResourceCounts().swarms
    })
  } else if (mode === 'limit') {
    setConfig({ ...base, seeding: { uploadLimitBytesPerSecond: 131072 } })
    report({ ok: true, status: getSeedingStatus() })
  } else if (mode === 'mobile') {
    setConfig(base)
    setRuntimeContext({ runtime: 'react-native', platform: 'android' })
    report({
      ok: true,
      seed: await outcome(() => seedModel({ modelSrc: file! })),
      stop: await outcome(() => stopSeeding({ all: true })),
      status: await outcome(() => getSeedingStatus())
    })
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
