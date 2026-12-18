const test = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')

// Keep the watchdog outside Bare: a blocked native join also blocks its JS
// timers. Each scenario gets fresh native gates and isolates crash failures.
for (const scenario of ['exit', 'terminate', 'cancel', 'stop', 'uncancellable']) {
  for (const logging of [0, 1]) {
    test(
      `${scenario} with pending output, native logging ${logging ? 'enabled' : 'disabled'}`,
      { timeout: 35000 },
      async () => {
        const child = spawn('bare', ['env-teardown.js', scenario, String(logging)], {
          cwd: __dirname,
          stdio: ['ignore', 'pipe', 'pipe'],
          detached: process.platform !== 'win32',
          shell: process.platform === 'win32'
        })
        let output = ''
        let timedOut = false
        child.stdout.on('data', (data) => {
          output += data
        })
        child.stderr.on('data', (data) => {
          output += data
        })
        const timer = setTimeout(() => {
          timedOut = true
          if (process.platform === 'win32') {
            spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'])
          } else {
            process.kill(-child.pid, 'SIGKILL')
          }
        }, 30000)
        try {
          const result = await new Promise((resolve, reject) => {
            child.on('error', reject)
            child.on('close', (code, signal) => resolve({ code, signal }))
          })
          assert.equal(timedOut, false, output)
          assert.equal(result.signal, null, output)
          assert.equal(result.code, 0, output)
          assert.match(output, /ENV TEARDOWN PASS/)
        } finally {
          clearTimeout(timer)
        }
      }
    )
  }
}
