import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { main, registryKeys } from '../speech-bench-presign.mjs'

const SPEC = {
  _comment: 'ignored',
  asr: { provision: [{ registry: 'parakeet/2026-09-30/asr.gguf' }, { url: 'https://example.test/clip.wav' }] },
  tts: { provision: [{ registry: 'tts/2026-07-20/voice.gguf' }, { registry: 'parakeet/2026-09-30/asr.gguf' }] },
  local: { provision: [{ url: 'https://example.test/model.bin' }] }
}

function fakeAws({ missing = [] } = {}) {
  const calls = []
  const aws = (args) => {
    calls.push(args)
    const arg = (flag) => args[args.indexOf(flag) + 1]
    if (args[1] === 'head-object') {
      if (missing.includes(arg('--key'))) throw new Error('404')
      return ''
    }
    return `https://signed.test/${args[2].replace('s3://', '')}?expires=${arg('--expires-in')}&region=${arg('--region')}`
  }
  return { aws, calls }
}

function setup(env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'speech-bench-presign-'))
  writeFileSync(join(dir, 'families.json'), JSON.stringify(SPEC))
  return {
    output: join(dir, 'urls.json'),
    env: { BUCKET: 'models', FAMILIES_JSON: join(dir, 'families.json'), OUTPUT: join(dir, 'urls.json'), ...env }
  }
}

test('lists each registry file of the requested families once', () => {
  assert.deepEqual(registryKeys(SPEC, ['tts', 'asr', 'local']), [
    'parakeet/2026-09-30/asr.gguf',
    'tts/2026-07-20/voice.gguf'
  ])
})

test('rejects a family the spec does not define', () => {
  assert.throws(() => registryKeys(SPEC, ['asr', 'nope']), /no family named: nope/)
})

test('rejects a registry key that could leave the registry prefix', () => {
  const spec = { bad: { provision: [{ registry: '../secrets/key' }] } }
  assert.throws(() => registryKeys(spec, ['bad']), /not a registry key/)
})

test('writes a URL per registry key, signed in the bucket region for the given lifetime', () => {
  const { env, output } = setup({ FAMILIES: 'asr, tts', EXPIRES_SECONDS: '600' })
  const { aws, calls } = fakeAws()
  main(env, { aws })
  assert.deepEqual(JSON.parse(readFileSync(output, 'utf8')), {
    'parakeet/2026-09-30/asr.gguf':
      'https://signed.test/models/qvac_models_compiled/ggml/parakeet/2026-09-30/asr.gguf?expires=600&region=eu-central-1',
    'tts/2026-07-20/voice.gguf':
      'https://signed.test/models/qvac_models_compiled/ggml/tts/2026-07-20/voice.gguf?expires=600&region=eu-central-1'
  })
  assert.equal(calls.filter((args) => args[1] === 'head-object').length, 2)
})

test('a family with no registry file gets an empty map', () => {
  const { env, output } = setup({ FAMILIES: 'local' })
  main(env, { aws: fakeAws().aws })
  assert.deepEqual(JSON.parse(readFileSync(output, 'utf8')), {})
})

test('a file the bucket lacks gets no URL and is reported, the others are still signed', () => {
  const { env, output } = setup({ FAMILIES: 'asr,tts' })
  const absent = 'qvac_models_compiled/ggml/tts/2026-07-20/voice.gguf'
  const { aws, calls } = fakeAws({ missing: [absent] })
  assert.deepEqual(main(env, { aws }).missing, [absent])
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(output, 'utf8'))), ['parakeet/2026-09-30/asr.gguf'])
  assert.equal(calls.filter((args) => args[1] === 'presign').length, 1)
})

test('requires a bucket and a numeric lifetime', () => {
  assert.throws(() => main({ ...setup().env, BUCKET: '' }, { aws: fakeAws().aws }), /BUCKET is not set/)
  assert.throws(
    () => main({ ...setup({ FAMILIES: 'asr' }).env, EXPIRES_SECONDS: '1h' }, { aws: fakeAws().aws }),
    /not a number of seconds/
  )
})
