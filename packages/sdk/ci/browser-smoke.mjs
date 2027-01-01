#!/usr/bin/env node
// The SDK's browser worker started for real, as a consumer gets it: this build's tarball with the in-repo
// @qvac/inference, @qvac/llm-llamacpp from npm at the version the SDK declares, a Vite production build of a page that
// imports @qvac/sdk, and that build served as built to headless Chrome. It checks the worker starts and answers, then
// closes and restarts, and is replaced with its session after a crash; no model runs. Run by the sdk's test:unit after its build, in temporary directories only.
// CHROME_PATH names the browser when it is not at a standard path. Without one it fails in CI and is skipped elsewhere.

import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { spawnSync, execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, normalize, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const DEADLINE_MS = 60_000
const CHROME = [
  process.env.CHROME_PATH,
  '/usr/bin/google-chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
].find((path) => path && existsSync(path))

const sdk = fileURLToPath(new URL('..', import.meta.url))
const inference = join(sdk, '..', 'inference')
const shell = process.platform === 'win32'

function fail(message) {
  console.log(`::error::${message}`)
  process.exit(1)
}

if (!CHROME) {
  if (process.env.CI) fail('browser smoke: no Chrome found; set CHROME_PATH')
  console.log('::notice::browser smoke skipped: no Chrome found; set CHROME_PATH to run it')
  process.exit(0)
}
if (!existsSync(join(sdk, 'dist/worker.browser.mjs'))) fail('browser smoke: build the SDK first')
// As consumer-install: a train's checks install the SDK alone, so nothing has built the checkout's engine yet.
if (!existsSync(join(inference, 'dist/index.js'))) {
  for (const args of [
    ['install', '--ignore-scripts'],
    ['run', 'build']
  ]) {
    execFileSync('npm', args, { cwd: inference, stdio: 'inherit', shell })
  }
}

const pack = (dir, dest) =>
  join(
    dest,
    execFileSync('npm', ['pack', '--ignore-scripts', '--silent', '--pack-destination', dest], {
      cwd: dir,
      encoding: 'utf8',
      shell
    })
      .trim()
      .split('\n')
      .pop()
  )

const work = mkdtempSync(join(tmpdir(), 'sdk-browser-smoke-'))
process.on('exit', () => rmSync(work, { recursive: true, force: true }))
process.on('uncaughtException', (error) => fail(`browser smoke: ${error.stack ?? error}`))
process.on('unhandledRejection', (error) => fail(`browser smoke: ${error?.stack ?? error}`))
const inferenceTgz = pack(inference, work)
const sdkTgz = pack(sdk, work)

// The consumer app. Vite and Playwright, which run code during the smoke, install from the lockfile committed in
// ci/browser-smoke. The manifest is stored under a fixture name because Nx reads a package.json that its base
// checkout lacks as a deleted project and selects every project. The SDK is then added as a consumer adds it, its
// dependencies resolved from its own ranges. @qvac/llm-llamacpp resolves from the SDK's own dependency on it, so its
// JavaScript and WebAssembly are the published pair the SDK declares.
const app = join(work, 'app')
mkdirSync(app)
for (const file of ['package', 'package-lock']) {
  copyFileSync(join(sdk, 'ci', 'browser-smoke', `${file}.fixture.json`), join(app, `${file}.json`))
}
const tools = spawnSync('npm', ['ci', '--no-fund', '--no-audit', '--ignore-scripts'], {
  cwd: app,
  stdio: 'inherit',
  shell
})
if (tools.status !== 0) fail('browser smoke: npm ci failed')
const manifest = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8'))
manifest.overrides = { '@qvac/inference': `file:${inferenceTgz}` }
writeFileSync(join(app, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)
const install = spawnSync(
  'npm',
  ['install', '--no-save', '--no-fund', '--no-audit', '--ignore-scripts', sdkTgz],
  { cwd: app, stdio: 'inherit', shell }
)
if (install.status !== 0) fail('browser smoke: npm install failed')

writeFileSync(
  join(app, 'vite.config.js'),
  "export default { worker: { format: 'es' }, logLevel: 'warn' }\n"
)
writeFileSync(
  join(app, 'index.html'),
  '<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><script type="module" src="/main.js"></script>\n'
)
const CRASH = 'crash made by the smoke'
// A well-formed session descriptor; nothing listens at its address.
const DESCRIPTOR =
  'qvac-session-1:7b2261646472657373223a222f746d702f71652f343332312ec3a9616263222c22746f6b656e223a2230303031303230333034303530363037303830393061306230633064306530663130313131323133313431353136313731383139316131623163316431653166222c2272756e74696d654964223a2230313233343536373839616263646566227d'
writeFileSync(
  join(app, 'main.js'),
  `import {
  close,
  connectSession,
  getLastRuntimeExit,
  getReadiness,
  mintSessionToken,
  mountBrowserFile,
  openSession,
  SessionConnectUnavailableError,
  SessionEndpointUnavailableError
} from '@qvac/sdk'

async function refusal(call, expected) {
  try {
    await call()
    return 'resolved'
  } catch (error) {
    return error instanceof expected ? 'refused' : String(error)
  }
}

// The browser reports a crashed worker with this event; the SDK then ends it and starts another.
async function crash() {
  const session = openSession({ name: 'kept' })
  const lost = (await session.getReadiness()).runtime
  window.smokeWorkers.at(-1).dispatchEvent(new ErrorEvent('error', { message: ${JSON.stringify(CRASH)} }))
  const replacement = (await session.getReadiness()).runtime
  return { lost, replacement, exit: await getLastRuntimeExit() }
}

async function smoke() {
  const before = (await getReadiness()).runtime
  const mounted = await mountBrowserFile(new File(['GGUF'], 'tiny.gguf'))
  const connect = await refusal(() => connectSession(${JSON.stringify(DESCRIPTOR)}), SessionConnectUnavailableError)
  const mint = await refusal(() => mintSessionToken({ grant: [] }), SessionEndpointUnavailableError)
  await close()
  const after = (await getReadiness()).runtime
  const crashed = await crash()
  await close()
  return { before, mounted, connect, mint, after, crashed }
}

smoke().then(
  (result) => (window.smokeResult = { ok: true, result }),
  (error) => (window.smokeResult = { ok: false, error: String(error?.stack ?? error) })
)
`
)

const build = spawnSync('npx', ['vite', 'build'], { cwd: app, stdio: 'inherit', shell })
if (build.status !== 0) fail('browser smoke: vite build failed')

const problems = []
// The build served as built: a missing or misnamed file is a 404, never rewritten.
const dist = join(app, 'dist')
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.wasm': 'application/wasm',
  '.json': 'application/json'
}
function builtFile(path) {
  try {
    const file = normalize(join(dist, path === '/' ? 'index.html' : decodeURIComponent(path)))
    return file.startsWith(dist + sep) && statSync(file).isFile() ? file : null
  } catch {
    return null
  }
}
const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname
  const file = builtFile(path)
  if (!file) {
    // Every file the page asks for must be in the build: a missing one is a delivery failure.
    problems.push(`the build has no ${path}`)
    res.writeHead(404)
    res.end()
    return
  }
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' })
  res.end(readFileSync(file))
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${server.address().port}`

const { chromium } = await import(
  pathToFileURL(join(app, 'node_modules/playwright-core/index.mjs')).href
)
const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--disable-gpu']
})
let page
try {
  page = await browser.newPage()
  page.on('pageerror', (error) => problems.push(`page error: ${error.message}`))
  // The SDK handles a worker's error events and prevents their default, so they never
  // reach pageerror: record every one the page's workers fire, as they are constructed.
  await page.addInitScript((crash) => {
    const errors = (globalThis.smokeWorkerErrors = [])
    globalThis.smokeWorkers = []
    const PageWorker = globalThis.Worker
    globalThis.Worker = class extends PageWorker {
      constructor(...args) {
        super(...args)
        globalThis.smokeWorkers.push(this)
        this.addEventListener('error', (event) => {
          if (event.message === crash) return
          errors.push(`worker error: ${event.message || event.error?.message || 'failed to load'}`)
        })
        this.addEventListener('messageerror', () => errors.push('worker messageerror'))
      }
    }
  }, CRASH)
  page.on('console', (message) =>
    console.log(`browser smoke [${message.type()}] ${message.text()}`)
  )
  page.on('worker', (worker) => console.log(`browser smoke: worker ${worker.url()}`))
  await page.goto(origin)
  await page.waitForFunction(() => globalThis.smokeResult !== undefined, null, {
    timeout: DEADLINE_MS
  })
  const outcome = await page.evaluate(() => globalThis.smokeResult)
  if (!outcome.ok) {
    problems.push(`smoke failed: ${outcome.error}`)
  } else {
    const { before, mounted, connect, mint, after, crashed } = outcome.result
    console.log(`browser smoke: ${JSON.stringify(outcome.result)}`)
    if (before.state !== 'active') {
      problems.push(`runtime before close is ${before.state}, not active`)
    }
    if (after.state !== 'active') problems.push(`runtime after close is ${after.state}, not active`)
    if (!before.runtimeId || !after.runtimeId || before.runtimeId === after.runtimeId) {
      problems.push('the runtime after close has the same runtimeId: no new worker started')
    }
    if (crashed.replacement.runtimeId === crashed.lost.runtimeId) {
      problems.push('the session is still on the crashed runtime: no new worker started')
    }
    if (crashed.exit?.reason !== 'unknown') {
      problems.push(`the crashed run is reported as ${JSON.stringify(crashed.exit)}, not unknown`)
    }
    if (!mounted.startsWith('/.qvac/mounted/')) {
      problems.push(`mount path ${mounted} is outside /.qvac/mounted/`)
    }
    if (connect !== 'refused') {
      problems.push(`connectSession: ${connect}, not SessionConnectUnavailableError`)
    }
    if (mint !== 'refused') {
      problems.push(`mintSessionToken: ${mint}, not SessionEndpointUnavailableError`)
    }
  }
} catch (error) {
  problems.push(`browser smoke did not finish: ${error.message}`)
} finally {
  // Read on every path: a worker that fails to start is the likeliest reason the wait above times out.
  try {
    problems.push(...((await page?.evaluate(() => globalThis.smokeWorkerErrors)) ?? []))
  } catch (error) {
    problems.push(`could not read the worker errors: ${error.message}`)
  }
  await browser.close()
  server.close()
}

if (problems.length > 0) {
  for (const problem of problems) console.log(`::error::${problem}`)
  process.exit(1)
}
console.log(
  '::notice::browser smoke: the worker started, answered, closed, started again and was replaced after a crash'
)
