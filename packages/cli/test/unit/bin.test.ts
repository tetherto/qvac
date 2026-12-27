import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../..', import.meta.url))

function qvac(...args: string[]): { status: number | null; stdout: string; stderr: string } {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'src/index.ts', ...args],
    { cwd: cli, encoding: 'utf8' }
  )
  return { status, stdout, stderr }
}

describe('qvac', () => {
  it('fails a top-level SDK command without running it', () => {
    const run = qvac('serve', '--openai', '--api-key', 'secret')
    assert.equal(run.status, 1)
    assert.equal(run.stdout, '')
    assert.equal(
      run.stderr,
      'error: `qvac serve` is now `qvac sdk serve`, with the same arguments.\n'
    )
  })

  it('fails an unknown command', () => {
    const run = qvac('sk-secret')
    assert.equal(run.status, 1)
    assert.match(run.stderr, /unknown command/)
    assert.doesNotMatch(run.stderr, /sk-secret/)
  })

  it('prints its help and exits 0', () => {
    const run = qvac('--help')
    assert.equal(run.status, 0)
    assert.match(run.stdout, /^Usage: qvac /)
    assert.match(run.stdout, /sdk <command>/)
    assert.equal(run.stderr, '')
  })

  it('prints its own version', () => {
    const run = qvac('--version')
    assert.equal(run.status, 0)
    assert.match(run.stdout, /^\d+\.\d+\.\d+/)
  })
})
