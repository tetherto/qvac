// Device Farm host-side probe: one Appium allocation, alternating fresh signed apps.
const { expect, driver } = require('@wdio/globals')
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const input = require('./ios-pair-inputs.json')
const bundle = 'io.tether.test.qvac'
const logDir = process.env.DEVICEFARM_LOG_DIR
const udid = process.env.DEVICEFARM_DEVICE_UDID
if (!udid) throw new Error('A physical Device Farm device identity is required')
const report = {
  status: 'incomplete',
  method:
    'Five alternating AB/BA pairs, fresh app process for each sample, one physical Appium allocation',
  deviceFingerprint: crypto.createHash('sha256').update(udid).digest('hex'),
  deviceModel: process.env.DEVICEFARM_DEVICE_NAME,
  os: process.env.DEVICEFARM_DEVICE_OS_VERSION,
  apps: Object.fromEntries(
    Object.entries(input).map(([k, v]) => [k, { sha256: v.sha256, sourceRun: v.run }])
  ),
  cases: []
}
const resultFile = path.join(logDir, 'ios-paired-results.json')
const save = () => fs.writeFileSync(resultFile, JSON.stringify(report, null, 2) + '\n')
const selector = (text) => driver.$('-ios predicate string:label CONTAINS "' + text + '"')
const median = (xs) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)]
save()

describe('Same-phone inference parity', () => {
  for (let pair = 0; pair < 5; pair++) {
    for (const variant of pair % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate']) {
      it(`runServerPocIosParityTest pair ${pair} ${variant}`, async () => {
        // App termination/reinstallation is intentional. Crash checks resume before measured inference.
        if (global.crashMonitor) clearInterval(global.crashMonitor)
        global._crashCheckDisabled = true
        try {
          if ((await driver.queryAppState(bundle)) > 1) await driver.terminateApp(bundle)
          if ((await driver.queryAppState(bundle)) > 1)
            throw new Error('Previous app process did not terminate')
          await driver.execute('mobile: installApp', {
            app: input[variant].file,
            timeoutMs: 180000,
            checkVersion: false
          })
          await driver.activateApp(bundle)
          await (await selector('INITIALIZED')).waitForDisplayed({ timeout: 90000 })
        } finally {
          global._crashCheckDisabled = false
        }
        await driver.pushFile(
          '@' + bundle + ':documents/testFilter.txt',
          Buffer.from('runServerPocIosParityTest').toString('base64')
        )
        await driver.pushFile(
          '@' + bundle + ':documents/qvacPerfConfig.txt',
          Buffer.from('QVAC_IOS_POC_ROUNDS=1\n').toString('base64')
        )
        await (await selector('Run Automated Tests')).click()
        const pass = await selector('runServerPocIosParityTest: PASS')
        const fail = await selector('runServerPocIosParityTest: FAIL')
        await driver.waitUntil(
          async () => {
            const state = await driver.queryAppState(bundle)
            if (state < 3) throw new Error('App terminated during measured inference')
            return (
              (await pass.isDisplayed().catch(() => false)) ||
              (await fail.isDisplayed().catch(() => false))
            )
          },
          { timeout: 1200000, interval: 3000, timeoutMsg: 'Controlled inference did not complete' }
        )
        expect(await pass.isDisplayed()).toBe(true)
        expect(await fail.isDisplayed().catch(() => false)).toBe(false)
        await driver.pause(3000)
        const log = Buffer.from(
          await driver.pullFile('@' + bundle + ':documents/bare_console.log'),
          'base64'
        ).toString()
        const samples = log
          .split(/\r?\n/)
          .filter((l) => l.includes('IOS_SERVER_POC_SAMPLE '))
          .map((l) => JSON.parse(l.split('IOS_SERVER_POC_SAMPLE ')[1]))
        if (samples.length < 4) throw new Error('Missing fresh controlled samples')
        const current = samples.slice(-4)
        const keys = current.map((s) => s.backend + ':' + s.kind)
        if (new Set(keys).size !== 4) throw new Error('Expected CPU/Metal text/image samples')
        const entry = { pair, variant, samples: current }
        report.cases.push(entry)
        save()
        console.log('IOS_PAIR_CASE ' + JSON.stringify(entry))
        await driver.pause(10000)
      })
    }
  }
  it('runServerPocIosParityTest performance thresholds', () => {
    report.comparisons = []
    if (report.cases.length === 10) {
      for (const backend of ['cpu', 'metal'])
        for (const kind of ['text', 'image']) {
          const metrics = {}
          for (const variant of ['baseline', 'candidate']) {
            const samples = report.cases
              .filter((c) => c.variant === variant)
              .flatMap((c) => c.samples)
              .filter((s) => s.backend === backend && s.kind === kind)
            metrics[variant] = {
              wallMs: median(samples.map((s) => s.measured.wallMs)),
              firstTokenMs: median(samples.map((s) => s.measured.firstTokenMs)),
              generationTps: median(samples.map((s) => s.measured.stats.TPS)),
              prefillTps: median(samples.map((s) => s.measured.stats.ppTPS)),
              promptTokens: [...new Set(samples.map((s) => s.measured.stats.promptTokens))],
              generatedTokens: [...new Set(samples.map((s) => s.measured.stats.generatedTokens))]
            }
          }
          const ratios = Object.fromEntries(
            ['wallMs', 'firstTokenMs', 'generationTps', 'prefillTps'].map((k) => [
              k,
              metrics.candidate[k] / metrics.baseline[k]
            ])
          )
          const equalWork =
            JSON.stringify(metrics.baseline.promptTokens) ===
              JSON.stringify(metrics.candidate.promptTokens) &&
            JSON.stringify(metrics.baseline.generatedTokens) ===
              JSON.stringify(metrics.candidate.generatedTokens)
          const passed =
            equalWork &&
            ratios.wallMs <= 1.1 &&
            ratios.firstTokenMs <= 1.1 &&
            ratios.generationTps >= 0.9 &&
            ratios.prefillTps >= 0.9
          report.comparisons.push({
            backend,
            kind,
            pairs: 5,
            ...metrics,
            ratios,
            equalWork,
            status: passed ? 'passed' : 'needs-investigation'
          })
        }
      report.status = report.comparisons.every((c) => c.status === 'passed')
        ? 'passed'
        : 'needs-investigation'
    }
    save()
    console.log('IOS_PAIRED_RESULT ' + JSON.stringify(report))
    // Preserve failed gates in the workflow verdict as well as the report.
    expect(report.status).toBe('passed')
  })
  after(() => {
    save()
    console.log('IOS_PAIRED_RESULT ' + JSON.stringify(report))
  })
})
