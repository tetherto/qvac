import {
  assessModelFit,
  getLoadedModelInfo,
  loadModel,
  loggingStream,
  SDK_LOG_ID,
  SDK_SERVER_ERROR_CODES,
  type AssessModelFitResult,
  type ModelFitCheckInput,
  type ModelFitSettings
} from '@qvac/sdk'
import { ValidationHelpers, type TestResult, type Expectation } from '@qvac/test-suite'
import { AbstractModelExecutor } from './abstract-model-executor.js'
import type { ResourceManager } from '../resource-manager.js'
import {
  modelFitAssessTests,
  modelFitInvalidSettings,
  modelFitLlamaGpuReserve,
  modelFitProbeTests,
  modelFitRefuseLoad,
  modelFitTests,
  modelFitTogether
} from '../../../../catalog/model-fit-tests.js'

interface FitParams {
  dep: string
  measured: boolean
  /** Host OSes where the fitter may answer `unknown` (see the catalog). */
  unsizedOn?: string[]
  /** Per host OS, the major version below which the fitter may answer `unknown` (see the catalog). */
  unsizedBelow?: Record<string, number>
}

interface TogetherParams {
  deps: string[]
  check?: ModelFitCheckInput
}

interface InvalidSettingsParams {
  dep: string
  invalid: Record<string, unknown>[]
}

interface RefuseLoadParams {
  dep: string
  check: ModelFitCheckInput
}

interface GpuReserveParams {
  dep: string
  leaveBytes: number
}

const GIB = 1024 ** 3

const DEFAULT_SETTINGS: ModelFitSettings = { strategy: 'use-free-memory' }

type Pool = AssessModelFitResult['pools'][number]

/** What the assessment and the load-time check both report. */
interface FitAnswer {
  verdict: string
  settings: ModelFitSettings
  pools: Pool[]
  models: { status: string; engineStatus: string; devices: { usedBytes: number }[] }[]
}

/**
 * What a pool keeps free and what that leaves: free memory, or total memory
 * under `use-total-memory` off iOS, minus `reserveBytes`, or with none set the
 * smaller of 1 GiB and 10% of that figure.
 */
function expectedLimit(
  pool: Pool,
  settings: ModelFitSettings,
  appLimited: boolean
): { reserveBytes?: number; limitBytes?: number } {
  const base =
    appLimited || settings.strategy === 'use-free-memory' ? pool.freeBytes : pool.totalBytes
  if (base === undefined) return {}
  const reserveBytes = settings.reserveBytes ?? Math.min(GIB, Math.floor(base * 0.1))
  return { reserveBytes, limitBytes: Math.max(0, base - reserveBytes) }
}

function isShort(pool: Pool): boolean {
  return pool.limitBytes !== undefined && pool.usedBytes > pool.limitBytes
}

/**
 * The verdict owed from the pools alone: does-not-fit when a pool needs more
 * than is available, unknown when there are no rows, a model has none, or a
 * pool has no figure, fits otherwise.
 */
function expectedVerdict(answer: FitAnswer): string {
  const { pools, models } = answer
  if (pools.some(isShort)) return 'does-not-fit'
  const unmeasured =
    pools.length === 0 ||
    models.some((model) => model.status === 'unknown') ||
    pools.some((pool) => pool.limitBytes === undefined)
  return unmeasured ? 'unknown' : 'fits'
}

function sameSettings(actual: ModelFitSettings, expected: ModelFitSettings): boolean {
  return actual.strategy === expected.strategy && actual.reserveBytes === expected.reserveBytes
}

/** The settings asked for reach the answer, set what each pool has available, and decide the verdict. */
function judgedChecks(
  answer: FitAnswer,
  settings: ModelFitSettings,
  appLimited: boolean
): Record<string, boolean> {
  return {
    settingsReported: sameSettings(answer.settings, settings),
    availableFollowsSettings: answer.pools.every((pool) => {
      const expected = expectedLimit(pool, answer.settings, appLimited)
      return pool.reserveBytes === expected.reserveBytes && pool.limitBytes === expected.limitBytes
    }),
    verdictFollowsPools: answer.verdict === expectedVerdict(answer)
  }
}

const MEASURED_VERDICTS = ['fits', 'does-not-fit']

const LLAMA_MODEL_TYPES = ['llamacpp-completion', 'llamacpp-embedding']

/**
 * A llama load that runs on the CPU, which the llama fitters answer with `unknown`: pinned there by
 * its config, or left on the host's default where the host places llama loads on the CPU.
 */
function pinnedToCpu(
  load: { modelType?: unknown; modelConfig?: unknown },
  hostLlamaOnCpu: boolean
): boolean {
  if (!LLAMA_MODEL_TYPES.includes(String(load.modelType))) return false
  const device = (load.modelConfig as { device?: unknown } | undefined)?.device
  if (typeof device !== 'string') return hostLlamaOnCpu
  return device.toLowerCase() === 'cpu'
}

/**
 * Whether a verdict is what this engine owes: a measured engine reaches a
 * verdict unless the load runs on the CPU, and every other engine answers
 * `unknown`. A measured engine may also answer `unknown` on a host it cannot
 * size there.
 */
function verdictMatches(
  measured: boolean,
  cpu: boolean,
  verdict: string,
  unsized = false
): boolean {
  if (!measured) return verdict === 'unknown'
  if (cpu) return verdict === 'unknown'
  if (unsized && verdict === 'unknown') return true
  return MEASURED_VERDICTS.includes(verdict)
}

/** A model the engine measured reports the devices it uses; one it could not reports none. */
function rowsMatchStatus(model: FitAnswer['models'][number]): boolean {
  return model.engineStatus === 'unknown' ? model.devices.length === 0 : model.devices.length > 0
}

/** The pools hold every model's rows, no more and no less. */
function poolsSumRows(result: FitAnswer): boolean {
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0)
  const pooled = sum(result.pools.map((pool) => pool.usedBytes))
  const rows = sum(result.models.flatMap((model) => model.devices.map((row) => row.usedBytes)))
  return pooled === rows
}

const FIT_LOG_MARKERS = ['[model-fit]', '[advisory-fit:']
const STREAM_OPEN_DELAY_MS = 300
const STREAM_REOPEN_DELAY_MS = 100
const FIT_LOG_WAIT_MS = 1000

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * The SDK's fit log lines for one case, which name every pool and device row
 * behind a verdict. Opened before the case's setup, so a probe sees the line
 * its own load writes there.
 */
class FitLog {
  private lines: string[] = []
  private controller: AbortController | undefined

  async open(): Promise<void> {
    this.close()
    const controller = new AbortController()
    this.controller = controller
    this.lines = []
    const lines = this.lines
    void (async () => {
      // The setup can restart the worker before it loads the model, which ends
      // the stream; it reopens on the new worker until the case closes it.
      while (!controller.signal.aborted) {
        try {
          for await (const entry of loggingStream(
            { id: SDK_LOG_ID },
            { signal: controller.signal }
          )) {
            const { message } = entry as { message: string }
            if (FIT_LOG_MARKERS.some((marker) => message.includes(marker))) lines.push(message)
          }
        } catch {
          // A worker shutdown or the case's own abort ends this pass.
        }
        if (!controller.signal.aborted) await sleep(STREAM_REOPEN_DELAY_MS)
      }
    })()
    await sleep(STREAM_OPEN_DELAY_MS)
  }

  close(): void {
    this.controller?.abort()
    this.controller = undefined
  }

  /** The case's matching lines, waiting briefly for them to cross the RPC. */
  async collect(match: (line: string) => boolean = () => true): Promise<string[]> {
    const deadline = Date.now() + FIT_LOG_WAIT_MS
    for (;;) {
      const found = this.lines.filter(match)
      if (found.length > 0 || Date.now() >= deadline) return found
      await sleep(50)
    }
  }
}

/** Prints the fit lines under the case, and returns them for a failure's output. */
function reportFitLog(lines: string[]): string {
  const text = lines.length > 0 ? lines.join('\n') : 'no fit log line was received'
  for (const line of text.split('\n')) console.log(`   fit log: ${line}`)
  return `\n${text}`
}

export class ModelFitExecutor extends AbstractModelExecutor<typeof modelFitTests> {
  pattern = /^model-fit-/

  private readonly fitLog = new FitLog()

  /**
   * @param hostLlamaOnCpu Whether the host's device defaults place llm and embedding loads on the
   * CPU, as the SDK does on Pixel phones.
   * @param hostOs The host OS (`process.platform` or `Platform.OS`), matched against a case's
   * `unsizedOn` and `unsizedBelow`.
   * @param hostOsMajor The host OS's major version, such as 15 on macOS 15, compared with a
   * case's `unsizedBelow`. `undefined` when the runner cannot read it.
   */
  constructor(
    resources: ResourceManager,
    private readonly hostLlamaOnCpu = false,
    private readonly hostOs?: string,
    private readonly hostOsMajor?: number
  ) {
    super(resources)
  }

  private unsizedHere(p: FitParams): boolean {
    if (this.hostOs === undefined) return false
    if (p.unsizedOn?.includes(this.hostOs)) return true
    const floor = p.unsizedBelow?.[this.hostOs]
    return floor !== undefined && this.hostOsMajor !== undefined && this.hostOsMajor < floor
  }

  override async setup(testId: string, context: unknown) {
    await this.fitLog.open()
    await super.setup(testId, context)
  }

  override async teardown(testId: string, context: unknown) {
    this.fitLog.close()
    await super.teardown(testId, context)
  }

  protected handlers = {
    ...Object.fromEntries(modelFitAssessTests.map((t) => [t.testId, this.assess.bind(this)])),
    [modelFitTogether.testId]: this.together.bind(this),
    ...Object.fromEntries(modelFitProbeTests.map((t) => [t.testId, this.probe.bind(this)])),
    [modelFitInvalidSettings.testId]: this.invalidSettings.bind(this),
    [modelFitRefuseLoad.testId]: this.refuseLoad.bind(this),
    [modelFitLlamaGpuReserve.testId]: this.gpuReserve.bind(this)
  } as never

  /** On iOS the memory available is always taken from what the app may still take. */
  private get appLimited(): boolean {
    return this.hostOs === 'ios'
  }

  /** Each out-of-range or unknown setting is refused, and the error names it. */
  async invalidSettings(params: unknown, expectation: unknown): Promise<TestResult> {
    const p = params as InvalidSettingsParams
    const load = await this.resources.loadParams(p.dep)
    const wrong: string[] = []

    for (const check of p.invalid) {
      const key = Object.keys(check)[0] ?? ''
      try {
        await assessModelFit({ models: [load], ...check } as never)
        wrong.push(`${JSON.stringify(check)} was accepted`)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (!message.includes(key)) wrong.push(`${JSON.stringify(check)} failed with: ${message}`)
      }
    }

    if (wrong.length > 0) {
      return { passed: false, output: `Invalid settings mishandled: ${wrong.join('; ')}` }
    }
    return ValidationHelpers.validate(
      `dep=${p.dep}, refused ${p.invalid.length} invalid settings`,
      expectation as Expectation
    )
  }

  /**
   * With a reserve larger than any memory the assessment does not fit, and a
   * load under `refuse` with the same settings is stopped with
   * `MODEL_FIT_REFUSED`, naming the memory that is short. A llama load on the
   * CPU reports no rows, so it is `unknown` and nothing is refused.
   */
  async refuseLoad(params: unknown, expectation: unknown): Promise<TestResult> {
    const p = params as RefuseLoadParams

    try {
      const load = await this.resources.loadParams(p.dep)
      const result = await assessModelFit({ models: [load], ...p.check } as never)
      const settings = { ...DEFAULT_SETTINGS, ...p.check }
      const checks = judgedChecks(result, settings, this.appLimited)
      const summary =
        `dep=${p.dep}, verdict=${result.verdict}, pools=${JSON.stringify(result.pools)}, ` +
        `checks=${JSON.stringify(checks)}`

      if (!Object.values(checks).every(Boolean)) {
        return { passed: false, output: `Assessment mismatch: ${summary}` }
      }

      if (pinnedToCpu(load, this.hostLlamaOnCpu)) {
        if (result.verdict !== 'unknown') {
          return { passed: false, output: `A CPU load answered ${result.verdict}, owed unknown` }
        }
        return ValidationHelpers.validate(`${summary}, cpu=true`, expectation as Expectation)
      }

      if (result.verdict !== 'does-not-fit') {
        return { passed: false, output: `The assessment did not refuse: ${summary}` }
      }

      // A load of a resident model shares it without a fit check.
      await this.resources.evict(p.dep)
      try {
        const modelId = await loadModel({
          ...load,
          modelFit: { policy: 'refuse', ...p.check }
        } as never)
        this.resources.adoptTestLoad(modelId)
        return { passed: false, output: `The load under refuse was not stopped: ${summary}` }
      } catch (error) {
        const code = (error as { code?: unknown }).code
        const message = error instanceof Error ? error.message : String(error)
        if (code !== SDK_SERVER_ERROR_CODES.MODEL_FIT_REFUSED || !message.includes('available')) {
          return { passed: false, output: `Unexpected load error: ${String(code)}: ${message}` }
        }
        return ValidationHelpers.validate(
          `${summary}, refused: ${message}`,
          expectation as Expectation
        )
      }
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error)
      return { passed: false, output: `Refuse check failed for dep="${p.dep}": ${errorMsg}` }
    }
  }

  /**
   * Sets a reserve that leaves `leaveBytes` on the graphics card with its own
   * memory, less than the load needs. llama.cpp keeps the same reserve free,
   * so it puts part of the model on the card and the rest in main memory: the
   * assessment fits, the card holds some of the model within its limit, and a
   * load under `refuse` with the same reserve goes through.
   */
  async gpuReserve(params: unknown, expectation: unknown): Promise<TestResult> {
    const p = params as GpuReserveParams

    try {
      const load = await this.resources.loadParams(p.dep)
      const unreserved = await assessModelFit({ models: [load] } as never)
      const card = unreserved.pools.find((pool) => !pool.unified)
      if (card?.freeBytes === undefined) {
        return {
          passed: false,
          output: `No graphics card with its own memory: ${JSON.stringify(unreserved.pools)}`
        }
      }
      if (card.usedBytes <= p.leaveBytes) {
        return {
          passed: false,
          output: `The load needs ${card.usedBytes} bytes on the card, not more than the ${p.leaveBytes} left`
        }
      }

      const check = { reserveBytes: card.freeBytes - p.leaveBytes }
      const result = await assessModelFit({ models: [load], ...check } as never)
      const onCard = result.pools.find((pool) => pool.id === card.id)
      const host = result.pools.find((pool) => pool.unified)
      const summary =
        `dep=${p.dep}, reserveBytes=${check.reserveBytes}, verdict=${result.verdict}, ` +
        `pools=${JSON.stringify(result.pools)}`

      if (host !== undefined && isShort(host)) {
        return {
          passed: false,
          output: `Main memory cannot hold the reserve and the rest of the model: ${summary}`
        }
      }

      const checks = {
        ...judgedChecks(result, { ...DEFAULT_SETTINGS, ...check }, this.appLimited),
        fits: result.verdict === 'fits',
        cardHoldsPart: onCard !== undefined && onCard.usedBytes > 0,
        cardWithinLimit: onCard !== undefined && !isShort(onCard)
      }
      if (!Object.values(checks).every(Boolean)) {
        const fitLog = reportFitLog(await this.fitLog.collect())
        return {
          passed: false,
          output: `Assessment mismatch: ${summary}, checks=${JSON.stringify(checks)}${fitLog}`
        }
      }

      // A load of a resident model shares it without a fit check.
      await this.resources.evict(p.dep)
      const modelId = await loadModel({
        ...load,
        modelFit: { policy: 'refuse', ...check }
      } as never)
      this.resources.adoptTestLoad(modelId)
      const probe = (await getLoadedModelInfo({ modelId })).fitProbe
      if (probe?.verdict !== 'fits') {
        return {
          passed: false,
          output: `The load's own check answered ${probe?.verdict}: ${JSON.stringify(probe?.pools)}`
        }
      }
      return ValidationHelpers.validate(`${summary}, loaded`, expectation as Expectation)
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error)
      return { passed: false, output: `Reserve check failed for dep="${p.dep}": ${errorMsg}` }
    }
  }

  /**
   * Assesses the load this dep would run, without running it. A measured
   * verdict stands for the whole chain: registry lookup, stub fetch, the plugin
   * resolving every companion source, and the addon's own `assessFit`.
   */
  async assess(params: unknown, expectation: unknown): Promise<TestResult> {
    const p = params as FitParams

    try {
      const load = await this.resources.loadParams(p.dep)
      const result = await assessModelFit({ models: [load] } as never)
      const model = result.models[0]
      const fitLog = reportFitLog(await this.fitLog.collect())

      if (!model) {
        return { passed: false, output: `No per-model result for dep="${p.dep}"${fitLog}` }
      }

      const cpu = pinnedToCpu(load, this.hostLlamaOnCpu)
      const checks = {
        oneModelAssessed: result.models.length === 1,
        engineMatches: verdictMatches(p.measured, cpu, model.engineStatus, this.unsizedHere(p)),
        setIsTheModel: result.verdict === model.status,
        ...judgedChecks(result, DEFAULT_SETTINGS, this.appLimited),
        rowsMatchStatus: rowsMatchStatus(model),
        poolsSumRows: poolsSumRows(result)
      }

      const summary =
        `dep=${p.dep}, verdict=${result.verdict}, engine=${model.engineStatus}, cpu=${cpu}, ` +
        `devices=${JSON.stringify(model.devices)}, pools=${JSON.stringify(result.pools)}, ` +
        `stats=${JSON.stringify(model.stats)}, checks=${JSON.stringify(checks)}`

      if (!Object.values(checks).every(Boolean)) {
        return { passed: false, output: `Assessment mismatch: ${summary}${fitLog}` }
      }

      return ValidationHelpers.validate(summary, expectation as Expectation)
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error)
      return { passed: false, output: `assessModelFit failed for dep="${p.dep}": ${errorMsg}` }
    }
  }

  /**
   * Assesses measured loads from different addons as one set, with the
   * settings the case passes. Each engine must reach an answer unless its load
   * runs on the CPU, and the set must too unless one does: a pool both use sums
   * their rows, and the memory available in it follows the settings.
   */
  async together(params: unknown, expectation: unknown): Promise<TestResult> {
    const p = params as TogetherParams

    try {
      const loads = await Promise.all(p.deps.map((dep) => this.resources.loadParams(dep)))
      const result = await assessModelFit({ models: loads, ...p.check } as never)
      const engines = result.models.map((model) => model.engineStatus)
      const cpu = loads.map((load) => pinnedToCpu(load, this.hostLlamaOnCpu))
      const fitLog = reportFitLog(await this.fitLog.collect())

      const checks = {
        everyModelAssessed: result.models.length === loads.length,
        everyEngineMatches: engines.every((engine, i) =>
          verdictMatches(true, cpu[i] === true, engine)
        ),
        setMeasured: cpu.some(Boolean) || MEASURED_VERDICTS.includes(result.verdict),
        ...judgedChecks(result, { ...DEFAULT_SETTINGS, ...p.check }, this.appLimited),
        everyModelReportsRows: result.models.every(rowsMatchStatus),
        poolsSumRows: poolsSumRows(result)
      }

      const summary =
        `deps=${p.deps.join('+')}, settings=${JSON.stringify(result.settings)}, ` +
        `verdict=${result.verdict}, engines=${engines.join(',')}, ` +
        `models=${result.models.map((model) => model.status).join(',')}, ` +
        `pools=${JSON.stringify(result.pools)}, checks=${JSON.stringify(checks)}`

      if (!Object.values(checks).every(Boolean)) {
        return { passed: false, output: `Assessment mismatch: ${summary}${fitLog}` }
      }

      return ValidationHelpers.validate(summary, expectation as Expectation)
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error)
      return {
        passed: false,
        output: `assessModelFit failed for deps="${p.deps.join('+')}": ${errorMsg}`
      }
    }
  }

  /** Reads the fit check the load itself ran. */
  async probe(params: unknown, expectation: unknown): Promise<TestResult> {
    const p = params as FitParams

    try {
      const load = await this.resources.loadParams(p.dep)
      const modelId = await this.resources.ensureLoaded(p.dep)
      const info = await getLoadedModelInfo({ modelId })
      const fit = info.fitProbe
      // A model loaded by this case's setup wrote its line there; one still
      // resident from an earlier case wrote it then, outside this case's log.
      const fitLog = reportFitLog(
        await this.fitLog.collect((line) => line.includes(`:${modelId}]`))
      )

      if (!fit) {
        return {
          passed: false,
          output: `No fitProbe on the loaded model for dep="${p.dep}"${fitLog}`
        }
      }

      const cpu = pinnedToCpu(load, this.hostLlamaOnCpu)
      const model = fit.models[0]
      const checks = {
        oneModelChecked: fit.models.length === 1,
        engineMatches:
          model !== undefined &&
          verdictMatches(p.measured, cpu, model.engineStatus, this.unsizedHere(p)),
        ...judgedChecks(fit, DEFAULT_SETTINGS, this.appLimited),
        rowsMatchStatus: model !== undefined && rowsMatchStatus(model),
        poolsSumRows: poolsSumRows(fit)
      }

      const summary =
        `dep=${p.dep}, verdict=${fit.verdict}, engine=${model?.engineStatus}, cpu=${cpu}, ` +
        `devices=${JSON.stringify(model?.devices)}, pools=${JSON.stringify(fit.pools)}, ` +
        `checks=${JSON.stringify(checks)}`

      if (!Object.values(checks).every(Boolean)) {
        return { passed: false, output: `Probe mismatch: ${summary}${fitLog}` }
      }

      return ValidationHelpers.validate(summary, expectation as Expectation)
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error)
      return { passed: false, output: `fitProbe read failed for dep="${p.dep}": ${errorMsg}` }
    }
  }
}
