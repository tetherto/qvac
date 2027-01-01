const test = require('node:test')
const assert = require('node:assert/strict')
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const notify = require('../sdk-perf-notify.cjs')

test('the tracking issue names a missing comparison even when the control reported', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sdk-perf-'))
  const env = process.env
  t.after(() => {
    process.env = env
    rmSync(dir, { recursive: true, force: true })
  })
  process.env = { ...env, SUMMARIES: dir, DESKTOP_PLATFORMS: '["macos"]' }

  const comments = []
  const github = {
    paginate: async () => [{ title: 'SDK perf check failing on main', number: 1 }],
    rest: { issues: { createComment: async ({ body }) => comments.push(body) } }
  }
  const context = { repo: { owner: 'org', repo: 'repo' }, serverUrl: 'https://github.com', runId: 1 }
  const post = () => notify({ github, context, core: { info() {} } })

  for (const name of ['sdk-perf-aa-macos', 'sdk-perf-ab-macos']) mkdirSync(join(dir, name))
  writeFileSync(join(dir, 'sdk-perf-aa-macos', 'summary.md'), 'Control passed')
  await post()
  assert.match(comments[0], /No summary for sdk-perf-ab-macos\./)
  assert.match(comments[0], /Control passed/)

  writeFileSync(join(dir, 'sdk-perf-ab-macos', 'summary.md'), 'Comparison passed')
  await post()
  assert.doesNotMatch(comments[1], /No summary/)
  assert.match(comments[1], /Comparison passed/)
})
