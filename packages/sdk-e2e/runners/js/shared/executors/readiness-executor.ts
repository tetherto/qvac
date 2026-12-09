import { getReadiness, loadModel, resume, suspend, type Readiness } from '@qvac/sdk'
import { ValidationHelpers, type TestResult, type Expectation } from '@qvac/test-suite'
import { AbstractModelExecutor } from './abstract-model-executor.js'
import {
  readinessTests,
  readinessModelReady,
  readinessSuspendedNotReady,
  readinessLoadFailure
} from '../../../../catalog/readiness-tests.js'

const MISSING_MODEL = '/nonexistent/qvac-readiness-missing-model.gguf'

// The mobile consumer has no step interpreter, so it runs the readiness tests' bodies here.
export class ReadinessExecutor extends AbstractModelExecutor<typeof readinessTests> {
  pattern = /^readiness-/

  protected handlers = {
    [readinessModelReady.testId]: this.modelReady.bind(this),
    [readinessSuspendedNotReady.testId]: this.suspendedNotReady.bind(this),
    [readinessLoadFailure.testId]: this.loadFailure.bind(this)
  } as never

  private static completionOf(readiness: Readiness) {
    return readiness.capabilities.find((c) => c.id === 'completion')
  }

  private static modelOf(readiness: Readiness, modelId: string) {
    return readiness.models.find((m) => m.modelId === modelId)
  }

  private static check(
    failures: string[],
    label: string,
    actual: unknown,
    expected: unknown
  ): void {
    if (actual !== expected)
      failures.push(`${label}=${String(actual)}, expected ${String(expected)}`)
  }

  private static result(failures: string[], expectation: unknown, summary: string): TestResult {
    if (failures.length > 0) return { passed: false, output: failures.join('; ') }
    return ValidationHelpers.validate(summary, expectation as Expectation)
  }

  async modelReady(_params: unknown, expectation: unknown): Promise<TestResult> {
    const modelId = await this.resources.ensureLoaded('llm')
    const readiness = await getReadiness()
    const failures: string[] = []
    const check = ReadinessExecutor.check.bind(null, failures)
    check('runtime', readiness.runtime.state, 'active')
    check('completion', ReadinessExecutor.completionOf(readiness)?.state, 'ready')
    check('model', ReadinessExecutor.modelOf(readiness, modelId)?.state, 'ready')
    return ReadinessExecutor.result(failures, expectation, 'completion ready')
  }

  async suspendedNotReady(_params: unknown, expectation: unknown): Promise<TestResult> {
    const modelId = await this.resources.ensureLoaded('llm')
    const failures: string[] = []
    const check = ReadinessExecutor.check.bind(null, failures)
    await suspend()
    try {
      const suspended = await getReadiness()
      check('runtime', suspended.runtime.state, 'suspended')
      check('completion', ReadinessExecutor.completionOf(suspended)?.state, 'registered')
      check('model', ReadinessExecutor.modelOf(suspended, modelId)?.state, 'ready')
    } finally {
      await resume()
    }
    const resumed = await getReadiness()
    check('resumed runtime', resumed.runtime.state, 'active')
    check('resumed completion', ReadinessExecutor.completionOf(resumed)?.state, 'ready')
    return ReadinessExecutor.result(failures, expectation, 'not ready while suspended')
  }

  async loadFailure(_params: unknown, expectation: unknown): Promise<TestResult> {
    const { modelType } = (await this.resources.loadParams('llm')) as { modelType: string }
    try {
      await loadModel({ modelSrc: MISSING_MODEL, modelType } as never)
      return { passed: false, output: 'loading a missing file succeeded' }
    } catch {}
    const readiness = await getReadiness()
    const latest = readiness.models
      .filter((m) => m.state === 'failed')
      .sort((a, b) => b.changedAt - a.changedAt)[0]
    const failures: string[] = []
    ReadinessExecutor.check(failures, 'latest failure', latest?.reason, 'load-failed')
    return ReadinessExecutor.result(failures, expectation, 'load failure reported')
  }
}
