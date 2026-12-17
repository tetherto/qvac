import { appendFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
const env = process.env
const log = line => {
  console.log(line)
  appendFileSync(env.DEVICEFARM_LOG_DIR + '/bare_console.log', line + '\n')
}
const bundleId = 'io.tether.test.qvac'
const base = 'http://127.0.0.1:4723/wd/hub/session'
let session = ''
async function command(path, body, method = body ? 'POST' : 'GET') {
  const response = await fetch(base + session + path, {
    method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(150000)
  })
  const { value } = await response.json()
  if (!response.ok) throw new Error(path + ' ' + value.error)
  return value
}
const mobile = action => command('/execute/sync', {script:'mobile: ' + action, args:[{bundleId}]})
async function wait(stage, target, limit) {
  let last, changed = Date.now()
  const end = changed + limit * 60000
  while (Date.now() < end) {
    const xml = await command('/source')
    const state = xml.match(/<XCUIElementTypeStaticText\b[^>]*?\blabel="([^"]+)"/)?.[1]
    if (state && state !== last) {
      last = state
      changed = Date.now()
      log(stage + ' ' + state)
    }
    if (state?.startsWith(target)) return state
    if (state?.startsWith('FAIL')) throw new Error(state)
    if (!xml.includes(bundleId) && !xml.includes('QwenPhone') && !xml.includes('Upstream') && await mobile('queryAppState') !== 4)
      throw new Error('app exited at ' + last)
    if (Date.now()-changed > 480000) throw new Error('stalled at ' + last)
    await sleep(5000)
  }
  throw new Error('timeout at ' + last)
}
try {
  log(env.DEVICEFARM_DEVICE_NAME + ' iOS ' + env.DEVICEFARM_DEVICE_OS_VERSION)
  const started = await command('', {capabilities: {alwaysMatch: {
    platformName:'iOS', 'appium:automationName':'XCUITest', 'appium:bundleId':bundleId,
    'appium:noReset':true, 'appium:forceAppLaunch':true, 'appium:newCommandTimeout':300,
    'appium:usePrebuiltWDA':true, 'appium:wdaLocalPort':8100, 'appium:waitForIdleTimeout':1
  }, firstMatch:[{}]}})
  session = '/' + started.sessionId
  await wait('stage', 'READY', 65)
  const failed = new Set()
  let first = true
  for (const engine of ['Fabric','Upstream','Upstream','Fabric']) {
    if (failed.has(engine)) continue
    if (!first) {
      await mobile('terminateApp').catch(()=>{})
      await sleep(3000)
      await mobile('activateApp')
      await wait('restart', 'READY', 1)
    }
    first = false
    try {
      const button = await command('/element',{using:'accessibility id',value:engine})
      await command('/element/' + Object.values(button)[0] + '/click', {})
      const result = await wait(engine, 'DONE', 12)
      if (!result.includes('pp22=') || !result.includes('pp23=')) throw new Error('missing result')
    } catch (e) {
      failed.add(engine)
      log(engine + ' failed ' + e.message)
    }
  }
  if (failed.size) throw new Error('incomplete comparison')
} catch(e) {
  log('FAILED ' + e.message)
  process.exitCode = 1
} finally {
  if (session) await command('',undefined,'DELETE').catch(()=>{})
}
