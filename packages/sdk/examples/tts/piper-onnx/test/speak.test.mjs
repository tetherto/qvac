import assert from 'node:assert/strict'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { text } from 'node:stream/consumers'
import { test } from 'node:test'
import spawnBare from 'bare-runtime/spawn'

async function runExample(t, model) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'piper-speak-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const entry = path.join(dir, 'speak.mjs')
  fs.copyFileSync(new URL('../examples/speak.mjs', import.meta.url), entry)
  const fixture = new URL('./fixtures/speak-inference.mjs', import.meta.url).href
  // Bare's import map substitutes the engine and native plugin. WAV output uses the real helpers.
  const imports = {
    '@qvac/inference': fixture,
    'qvac-tts-piper/plugin': fixture,
    'qvac-tts-piper': import.meta.resolve('qvac-tts-piper'),
    'bare-fs': import.meta.resolve('bare-fs')
  }
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ imports }))
  const output = path.join(dir, 'voice.wav')
  const child = spawnBare({
    args: [entry, model, 'voice.json', output],
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 10000
  })
  const [[status, signal], stdout, stderr] = await Promise.all([
    once(child, 'close'),
    text(child.stdout),
    text(child.stderr)
  ])
  assert.equal(signal, null, stderr)
  const eventFile = output + '.events'
  assert.ok(fs.existsSync(eventFile), stderr || 'Bare exited before loading the voice')
  const events = fs.readFileSync(eventFile, 'utf8').trim().split('\n')
  return { status, stdout, stderr, events, output }
}

test('Bare speech example unloads the voice and awaits engine close before exiting', async (t) => {
  const result = await runExample(t, 'voice')
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(result.events, ['load', 'unload', 'close'])
  assert.equal(JSON.parse(result.stdout).samples, 3)
  const wav = fs.readFileSync(result.output)
  assert.equal(wav.readUInt32LE(24), 16000)
  assert.equal(wav.readUInt32LE(40), 6)
})

test('Bare speech example closes the engine and reports a rejected unload on stderr', async (t) => {
  const result = await runExample(t, 'unload-failure')
  assert.equal(result.status, 1)
  assert.deepEqual(result.events, ['load', 'unload', 'close'])
  assert.equal(result.stderr.trim(), '✖ could not unload voice')
})

test('Bare speech example reports a failed load and closes without trying to unload', async (t) => {
  const result = await runExample(t, 'load-failure')
  assert.equal(result.status, 1)
  assert.equal(result.stderr.trim(), '✖ could not load voice')
  assert.deepEqual(result.events, ['load', 'close'])
  assert.equal(fs.existsSync(result.output), false)
})
