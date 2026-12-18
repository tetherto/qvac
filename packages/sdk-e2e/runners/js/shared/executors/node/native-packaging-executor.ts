import { readdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { heartbeat } from '@qvac/sdk'
import {
  checkNativeArtifact,
  checkWorkerAddons,
  findBuiltinPlugins,
  selectBackends
} from '@qvac/sdk/commands'
import {
  BaseExecutor,
  ValidationHelpers,
  type Expectation,
  type TestResult
} from '@qvac/test-suite'
import {
  nativePackagingBackendRejected,
  nativePackagingCapabilityLookup,
  nativePackagingSecondWorker,
  nativePackagingTests
} from '../../../../../catalog/native-packaging-tests.js'

const HOST = `${process.platform}-${process.arch}`
const SDK_WORKER = { name: 'qvac', dir: join(process.cwd(), 'qvac', 'worker') }
const SECOND_WORKER = {
  name: 'second',
  entry: join(process.cwd(), 'runners', 'js', 'shared', 'second-worker', 'worker.js'),
  dir: join(process.cwd(), '.sdk-e2e', 'second-worker')
}
const REPLY_TIMEOUT_MS = 30_000

type Stow = (
  entry: string,
  target: string,
  out: string,
  options: { hosts: string[] }
) => AsyncIterable<{ type: string; url: URL }>

interface Harness {
  start(): Promise<{
    ipc: {
      write(data: Buffer): void
      once(event: 'data', listener: (data: Buffer) => void): void
      terminate(): Promise<number | null>
    }
  }>
}

// The app does not depend on bare-stow: it bundles with the one the SDK depends on.
const sdkRequire = createRequire(import.meta.resolve('@qvac/sdk/commands'))

function bundleIn(dir: string): string {
  const bundle = readdirSync(dir).find((name) => name.endsWith('.bundle'))
  if (bundle === undefined) throw new Error(`No worker bundle in ${dir}`)
  return join(dir, bundle)
}

async function stowSecondWorker(): Promise<string> {
  const stow = sdkRequire('bare-stow') as Stow
  rmSync(SECOND_WORKER.dir, { recursive: true, force: true })
  let bundlePath: string | undefined
  for await (const artifact of stow(
    pathToFileURL(SECOND_WORKER.entry).href,
    'bare-sidecar',
    pathToFileURL(SECOND_WORKER.dir).href,
    { hosts: [HOST] }
  )) {
    if (artifact.type === 'bundle') bundlePath = fileURLToPath(artifact.url.href)
  }
  if (bundlePath === undefined) throw new Error('bare-stow wrote no bundle for the second worker')
  return bundlePath
}

/** Starts the second worker beside the SDK worker and returns what it answers. */
async function askSecondWorker(): Promise<string> {
  const harness = (await import(pathToFileURL(join(SECOND_WORKER.dir, 'index.js')).href)) as Harness
  const { ipc } = await harness.start()
  try {
    return await new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error(`The second worker did not answer within ${REPLY_TIMEOUT_MS}ms`)),
        REPLY_TIMEOUT_MS
      )
      ipc.once('data', (data) => {
        clearTimeout(timeout)
        resolve(data.toString())
      })
      ipc.write(Buffer.from('exports'))
    })
  } finally {
    await ipc.terminate()
  }
}

export class NativePackagingExecutor extends BaseExecutor<typeof nativePackagingTests> {
  pattern = /^native-packaging-/

  protected handlers = {
    [nativePackagingSecondWorker.testId]: this.secondWorker.bind(this),
    [nativePackagingCapabilityLookup.testId]: this.capabilityLookup.bind(this),
    [nativePackagingBackendRejected.testId]: this.backendRejected.bind(this)
  }

  private async secondWorker(_params: unknown, expectation: Expectation): Promise<TestResult> {
    const bundles = [
      { name: SDK_WORKER.name, bundlePath: bundleIn(SDK_WORKER.dir) },
      { name: SECOND_WORKER.name, bundlePath: await stowSecondWorker() }
    ]
    const projectRoot = process.cwd()
    const { packages, conflicts } = await checkWorkerAddons({ projectRoot, bundles, hosts: [HOST] })
    const sharedFabric = packages.some(
      (pkg) => pkg.name.startsWith('@qvac/fabric-') && pkg.workers.length === bundles.length
    )

    const issues: string[] = []
    for (const [index, dir] of [SDK_WORKER.dir, SECOND_WORKER.dir].entries()) {
      const result = await checkNativeArtifact({
        projectRoot,
        artifactPath: dir,
        bundles: [bundles[index]!],
        hosts: [HOST]
      })
      issues.push(...result.issues.map((issue) => issue.message))
    }

    // Both workers run at once: the SDK worker answers while the second one is up.
    await heartbeat()
    const reply = await askSecondWorker()
    await heartbeat()

    return ValidationHelpers.validate(
      JSON.stringify({
        conflicts: conflicts.length,
        sharedFabric,
        issues: issues.length,
        details: [...conflicts.map((conflict) => conflict.message), ...issues],
        reply: JSON.parse(reply) as unknown
      }),
      expectation
    )
  }

  private async capabilityLookup(
    params: { capabilityIds: string[] },
    expectation: Expectation
  ): Promise<TestResult> {
    const specifiers = findBuiltinPlugins(params.capabilityIds).map((plugin) => plugin.specifier)
    return ValidationHelpers.validate(specifiers.join('\n'), expectation)
  }

  private async backendRejected(
    params: { backends: string[] },
    expectation: Expectation
  ): Promise<TestResult> {
    try {
      await selectBackends({
        projectRoot: process.cwd(),
        bundles: [{ name: SDK_WORKER.name, bundlePath: bundleIn(SDK_WORKER.dir) }],
        roots: [SDK_WORKER.dir],
        selection: { [HOST]: params.backends }
      })
    } catch (error) {
      return ValidationHelpers.validate(
        error instanceof Error ? error.message : String(error),
        expectation
      )
    }
    return { passed: false, output: 'The selection was applied; it must be rejected' }
  }
}
