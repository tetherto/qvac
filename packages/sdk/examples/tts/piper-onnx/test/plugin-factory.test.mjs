// node --test test/plugin-factory.test.mjs
// Exercises the shared plugin definition with a stand-in backend, outside the QVAC worker.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { z } from 'zod'
import { createPiperPlugin } from '../src/plugin-factory.js'

const voiceConfig = {
  audio: { sample_rate: 22050 },
  phoneme_type: 'espeak',
  num_symbols: 256,
  inference: { noise_scale: 0.667, length_scale: 1, noise_w: 0.8 },
  phoneme_id_map: { _: [0], '^': [1], $: [2], a: [14], ŋ: [44] }
}

function fakeBackend(overrides = {}) {
  const log = []
  let nextSession = 1
  const backend = {
    name: 'fake',
    addonPackage: 'none',
    configShape: () => ({}),
    open: async (modelPath, options) => {
      log.push(['open', modelPath, options])
      return nextSession++
    },
    inputs: () => [
      { name: 'input', type: 'int64' },
      { name: 'input_lengths', type: 'int64' },
      { name: 'scales', type: 'float32' }
    ],
    run: async (session, ids, scales, context) => {
      log.push(['run', session, [...ids], Array.from(scales), context])
      return new Float32Array([0, 0.5, -0.5, 2, -2])
    },
    close: (session) => {
      log.push(['close', session])
    },
    describe: () => ({ providers: ['FakeProvider'] }),
    ...overrides
  }
  return { backend, log }
}

function build(backend, files = fs) {
  return createPiperPlugin({
    backend,
    fs: files,
    crypto,
    z,
    definePlugin: (p) => p,
    defineHandler: (h) => h
  })
}

async function load(plugin, modelConfig, modelId = 'm1', modelPath = '/nonexistent/voice.onnx') {
  const parsed = plugin.loadConfigSchema.parse(modelConfig)
  const resolved = await plugin.resolveConfig(parsed, { resolveModelPath: async (src) => src })
  const { model } = plugin.createModel({
    modelId,
    modelPath,
    modelConfig: resolved.config,
    artifacts: resolved.artifacts
  })
  await model.load(false)
  return model
}

async function speak(plugin, request) {
  const frames = []
  for await (const frame of plugin.handlers.textToSpeech.handler({
    modelId: 'm1',
    inputType: 'phoneme_ids',
    stream: false,
    ...request
  })) {
    frames.push(frame)
  }
  return frames
}

test('registers the standard speech operation for the tts-piper model type', () => {
  const plugin = build(fakeBackend().backend)
  assert.equal(plugin.modelType, 'tts-piper')
  assert.equal(plugin.handlers.textToSpeech.streaming, true)
  assert.deepEqual(plugin.provides, [{ id: 'text-to-speech', version: 1 }])
  assert.equal(plugin.addonPackage, 'none')
})

test('config: strict, and configSrc excludes voiceConfig', () => {
  const plugin = build(fakeBackend().backend)
  assert.equal(plugin.loadConfigSchema.safeParse({ voiceConfig }).success, true)
  assert.equal(
    plugin.loadConfigSchema.safeParse({ voiceConfig, configSrc: '/x.json' }).success,
    false
  )
  assert.equal(plugin.loadConfigSchema.safeParse({ voiceConfig, unknownField: 1 }).success, false)
  assert.equal(
    plugin.loadConfigSchema.safeParse({ voiceConfig, expectedSha256: 'XYZ' }).success,
    false
  )
})

test('one request: ids pass through, scales come from the voice, PCM uses the shipped rule', async () => {
  const { backend, log } = fakeBackend()
  const plugin = build(backend)
  await load(plugin, { voiceConfig })
  const frames = await speak(plugin, { text: '[1,0,14,0,2]' })
  const run = log.find((e) => e[0] === 'run')
  assert.deepEqual(run[2], [1, 0, 14, 0, 2])
  assert.deepEqual(run[3], Array.from(new Float32Array([0.667, 1, 0.8])))
  assert.deepEqual(frames[0].buffer, [0, 16383, -16384, 32767, -32768])
  const last = frames.at(-1)
  assert.equal(last.done, true)
  assert.deepEqual(last.buffer, [])
  assert.equal(last.stats.totalSamples, 5)
  assert.equal(last.stats.sampleRate, 22050)
  assert.equal(last.stats.phonemeIds, 5)
})

test('phonemes are mapped with the Piper rule; plain text is refused for a phonemized voice', async () => {
  const { backend, log } = fakeBackend()
  const plugin = build(backend)
  await load(plugin, { voiceConfig })
  await speak(plugin, { text: 'aŋ', inputType: 'phonemes' })
  assert.deepEqual(log.find((e) => e[0] === 'run')[2], [1, 0, 14, 0, 44, 0, 2])
  await assert.rejects(
    () => speak(plugin, { text: 'hello', inputType: 'text' }),
    /needs a phonemizer/
  )
})

test('scale overrides and streaming frames', async () => {
  const { backend, log } = fakeBackend({
    run: async (s, ids, scales) => {
      log.push(['run', s, ids, Array.from(scales)])
      return new Float32Array(1000)
    }
  })
  const plugin = build(backend)
  await load(plugin, { voiceConfig, noiseScale: 0, noiseW: 0, frameSamples: 256 })
  const frames = await speak(plugin, { text: '[1,0,2]', stream: true })
  assert.deepEqual(log.find((e) => e[0] === 'run')[3], [0, 1, 0])
  assert.deepEqual(
    frames.map((f) => f.buffer.length),
    [256, 256, 256, 232, 0]
  )
})

test('integrity: a model whose bytes differ is never opened; a matching one is', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'piper-plugin-'))
  const modelPath = path.join(dir, 'voice.onnx')
  fs.writeFileSync(modelPath, Buffer.alloc(3 * 1024 * 1024 + 17, 7))
  fs.writeFileSync(modelPath + '.json', JSON.stringify(voiceConfig))
  const good = crypto.createHash('sha256').update(fs.readFileSync(modelPath)).digest('hex')
  const { backend, log } = fakeBackend()
  const plugin = build(backend)
  await assert.rejects(
    () => load(plugin, { expectedSha256: '0'.repeat(64) }, 'm1', modelPath),
    /SHA-256 mismatch/
  )
  assert.equal(log.filter((e) => e[0] === 'open').length, 0)
  const model = await load(plugin, { expectedSha256: good }, 'm1', modelPath)
  assert.equal(log.filter((e) => e[0] === 'open').length, 1)
  assert.equal(model.voice.sampleRate, 22050) // read from <model>.json
  fs.rmSync(dir, { recursive: true, force: true })
})

test('a graph without the Piper inputs is rejected and its session closed', async () => {
  const { backend, log } = fakeBackend({ inputs: () => [{ name: 'input_ids', type: 'int64' }] })
  const plugin = build(backend)
  await assert.rejects(() => load(plugin, { voiceConfig }), /Not a Piper VITS graph/)
  assert.deepEqual(
    log.map((e) => e[0]),
    ['open', 'close']
  )
})

test('requests for one voice run one at a time, in order', async () => {
  let running = 0
  let maxRunning = 0
  const order = []
  const { backend } = fakeBackend({
    run: async (s, ids) => {
      running += 1
      maxRunning = Math.max(maxRunning, running)
      await new Promise((r) => setTimeout(r, 10))
      order.push(ids[0])
      running -= 1
      return new Float32Array([0.1])
    }
  })
  const plugin = build(backend)
  await load(plugin, { voiceConfig })
  await Promise.all([
    speak(plugin, { text: '[3]' }),
    speak(plugin, { text: '[4]' }),
    speak(plugin, { text: '[5]' })
  ])
  assert.equal(maxRunning, 1)
  assert.deepEqual(order, [3, 4, 5])
})

test('cancelSpeech interrupts where the backend can, and a cancelled run is an error, not silence', async () => {
  let release
  const cancelled = []
  const { backend } = fakeBackend({
    run: () =>
      new Promise((resolve) => {
        release = () => resolve(new Float32Array(0))
      }),
    cancel: (session, requestId) => {
      cancelled.push(requestId)
      release()
      return true
    }
  })
  const plugin = build(backend)
  await load(plugin, { voiceConfig })
  const pending = speak(plugin, { text: '[1,0,2]' })
  await new Promise((r) => setTimeout(r, 5))
  assert.deepEqual(await plugin.handlers.cancelSpeech.handler({ modelId: 'm1' }), {
    interrupted: true
  })
  await assert.rejects(() => pending, /cancelled/)
  assert.equal(cancelled.length, 1)
  assert.deepEqual(await plugin.handlers.cancelSpeech.handler({ modelId: 'm1' }), {
    interrupted: false
  })
})

test('unload closes the session and later requests fail', async () => {
  const { backend, log } = fakeBackend()
  const plugin = build(backend)
  const model = await load(plugin, { voiceConfig })
  await model.unload()
  assert.deepEqual(log.at(-1), ['close', 1])
  await assert.rejects(() => speak(plugin, { text: '[1,0,2]' }), /No Piper voice is loaded/)
})

// ---------------------------------------------------------------------------------------------
// Exact cancellation, unload, limits, and the optional file output.
// The file-output cases follow the contract the Hiraia Reader app has shipped (its
// tests/qvac-voice.test.ts): caller-supplied request ids, one request at a time, no stale audio.
// ---------------------------------------------------------------------------------------------

const tick = () => new Promise((resolve) => setImmediate(resolve))
const fileRequest = (requestId = 'reader-first') => ({
  modelId: 'm1',
  requestId,
  ids: [1, 0, 17, 0, 2],
  pauseMs: 240
})

// Parse the RIFF header independently and compare against hand-specified PCM.
function assertWav(bytes, expected, pad) {
  const buf = Buffer.from(bytes)
  assert.equal(buf.toString('ascii', 0, 4), 'RIFF')
  assert.equal(buf.toString('ascii', 8, 16), 'WAVEfmt ')
  assert.equal(buf.toString('ascii', 36, 40), 'data')
  assert.equal(buf.readUInt32LE(4), buf.length - 8)
  assert.equal(buf.readUInt32LE(16), 16)
  assert.equal(buf.readUInt16LE(20), 1)
  assert.equal(buf.readUInt16LE(22), 1)
  assert.equal(buf.readUInt32LE(24), 22050)
  assert.equal(buf.readUInt32LE(28), 44100)
  assert.equal(buf.readUInt16LE(32), 2)
  assert.equal(buf.readUInt16LE(34), 16)
  assert.equal(buf.readUInt32LE(40), 2 * (expected.length + pad))
  assert.equal(buf.length, 44 + 2 * (expected.length + pad))
  assert.deepEqual(
    expected.map((_, i) => buf.readInt16LE(44 + 2 * i)),
    expected
  )
  assert(buf.subarray(44 + 2 * expected.length).every((value) => value === 0))
}

/** A backend whose runs finish only when the test says so, and an in-memory file system. */
function fileHarness(overrides = {}) {
  const events = []
  const pending = []
  const files = new Map()
  const { backend } = fakeBackend({
    open: async () => {
      events.push('load')
      return 7
    },
    inputs: () => null,
    run: (session, ids, scales, context) => {
      assert.equal(session, 7)
      events.push('run:' + context.requestId)
      return new Promise((resolve) =>
        pending.push({ ids: [...ids], scales: Array.from(scales), finish: resolve })
      )
    },
    cancel: (session, id) => {
      assert.equal(session, 7)
      events.push('cancel:' + id)
      return true
    },
    close: (session) => {
      assert.equal(session, 7)
      events.push('unload')
    },
    ...overrides
  })
  const io = {
    mkdir: async (dir, options) => {
      assert.deepEqual(options, { recursive: true })
      events.push('mkdir:' + dir)
    },
    writeFile: async (path, bytes) => {
      files.set(path, bytes)
    },
    link: async (source, dest) => {
      if (files.has(dest)) throw new Error('EEXIST')
      files.set(dest, files.get(source))
    },
    unlink: async (path) => {
      files.delete(path)
    }
  }
  const plugin = build(backend, { ...fs, promises: io })
  const toFile = (request) =>
    plugin.handlers.synthesizeToFile.handler(
      plugin.handlers.synthesizeToFile.requestSchema.parse(request)
    )
  const cancel = (requestId) =>
    plugin.handlers.cancelRequest.handler(
      plugin.handlers.cancelRequest.requestSchema.parse({ modelId: 'm1', requestId })
    )
  return { plugin, backend, io, events, pending, files, toFile, cancel }
}
const loadForFiles = (h, extra = {}) =>
  load(h.plugin, { voiceConfig, wavDirectory: '/cache/voice', ...extra })

test('file output: PCM container, clipping and trailing silence use signed little-endian samples', async () => {
  const { pcm16Wav, floatToInt16 } = await import('../src/piper-core.js')
  const samples = new Float32Array([-1.2, -0.5, 0, 0.1, 0.8, 1.3])
  for (const pause of [0, 80, 240, 600]) {
    assertWav(
      pcm16Wav(floatToInt16(samples), 22050, pause),
      [-32768, -16384, 0, 3276, 26213, 32767],
      Math.round(pause * 22.05)
    )
  }
})

test('file output: runs the exact ids and returns a local WAV with real sample metadata', async () => {
  const h = fileHarness()
  const model = await loadForFiles(h)
  const run = h.toFile(fileRequest())
  await tick()
  assert.deepEqual(h.pending[0].ids, [1, 0, 17, 0, 2])
  assert.deepEqual(h.pending[0].scales, Array.from(new Float32Array([0.667, 1, 0.8])))
  const audio = new Float32Array([0.25, -0.4, 0.8])
  h.pending[0].finish(audio)
  const result = await run
  assert.equal(result.cancelled, false)
  assert.equal(result.requestId, 'reader-first')
  assert.equal(result.wavPath, '/cache/voice/reader-first.wav')
  assert.equal(result.sampleRate, 22050)
  assert.equal(result.samples, 3)
  assert.equal(result.seconds, 3 / 22050)
  // One sample in 64 is measured: here only the first.
  assert.ok(Math.abs(result.rms - 0.25) < 1e-6)
  assert.ok(result.elapsedMs >= 0)
  assertWav(h.files.get(result.wavPath), [8191, -13107, 26213], 5292)
  assert.deepEqual(h.plugin.handlers.synthesizeToFile.responseSchema.parse(result), result)
  await model.unload()
  assert.deepEqual(h.events, ['mkdir:/cache/voice', 'load', 'run:reader-first', 'unload'])
})

test('exact cancel interrupts the backend run and discards late, non-silent audio', async () => {
  const h = fileHarness()
  await loadForFiles(h)
  const run = h.toFile(fileRequest())
  await tick()
  assert.deepEqual(await h.cancel('reader-first'), {
    cancelled: true,
    requestId: 'reader-first',
    nativeRunInterrupted: true
  })
  h.pending[0].finish(new Float32Array([0.8]))
  assert.deepEqual(await run, { cancelled: true, requestId: 'reader-first' })
  assert.equal(h.files.size, 0)
  assert.ok(h.events.includes('cancel:reader-first'))
})

test('a cancel that arrives before its request prevents the backend run', async () => {
  const h = fileHarness()
  await loadForFiles(h)
  assert.equal((await h.cancel('reader-first')).nativeRunInterrupted, false)
  assert.deepEqual(await h.toFile(fileRequest()), { cancelled: true, requestId: 'reader-first' })
  assert.equal(h.pending.length, 0)
})

test('unload waits for the cancelled run before it frees the session', async () => {
  const h = fileHarness()
  const model = await loadForFiles(h)
  const run = h.toFile(fileRequest())
  await tick()
  let finished = false
  const close = model.unload().then(() => {
    finished = true
  })
  await tick()
  assert.equal(finished, false)
  assert.equal(h.events.at(-1), 'cancel:reader-first')
  h.pending[0].finish(new Float32Array(0))
  assert.deepEqual(await run, { cancelled: true, requestId: 'reader-first' })
  await close
  assert.equal(h.events.at(-1), 'unload')
  await assert.rejects(
    model.synthesizeToFile({ requestId: 'reader-next', ids: [1, 0, 2], pauseMs: 0 }),
    /not loaded/
  )
  await assert.rejects(async () => h.toFile(fileRequest('reader-next')), /No Piper voice is loaded/)
})

test('a late cancel for a finished request cannot stop the request running now', async () => {
  const h = fileHarness()
  await loadForFiles(h)
  const first = h.toFile(fileRequest())
  await tick()
  h.pending[0].finish(new Float32Array([0.2]))
  await first
  const next = h.toFile(fileRequest('reader-next'))
  await tick()
  assert.equal((await h.cancel('reader-first')).nativeRunInterrupted, false)
  h.pending[1].finish(new Float32Array([0.4]))
  assert.equal((await next).cancelled, false)
  assert.equal(
    h.events.some((event) => event.startsWith('cancel:')),
    false
  )
})

test('a cancel that arrives while the file is being written removes the file', async () => {
  const h = fileHarness()
  let written
  const original = h.io.writeFile
  h.io.writeFile = async (path, bytes) => {
    await original(path, bytes)
    await new Promise((resolve) => {
      written = resolve
    })
  }
  await loadForFiles(h)
  const run = h.toFile(fileRequest())
  await tick()
  h.pending[0].finish(new Float32Array([0.4]))
  await tick()
  await tick()
  assert.equal(h.files.size, 1)
  await h.cancel('reader-first')
  written()
  assert.deepEqual(await run, { cancelled: true, requestId: 'reader-first' })
  assert.equal(h.files.size, 0)
})

test('file output never queues: a second request while the voice is busy is refused', async () => {
  const h = fileHarness()
  await loadForFiles(h)
  const first = h.toFile(fileRequest())
  await tick()
  await assert.rejects(async () => h.toFile(fileRequest('reader-next')), /busy/)
  h.pending[0].finish(new Float32Array([0.2]))
  await first
  assert.equal(h.pending.length, 1)
  // A standard speech request that is running or queued makes the voice busy too.
  const spoken = speak(h.plugin, { text: '[1,0,2]' })
  await tick()
  await assert.rejects(async () => h.toFile(fileRequest('reader-third')), /busy/)
  h.pending[1].finish(new Float32Array([0.1]))
  await spoken
})

test('a standard request that arrives during a file request waits for it', async () => {
  const h = fileHarness()
  await loadForFiles(h)
  const file = h.toFile(fileRequest())
  await tick()
  const spoken = speak(h.plugin, { text: '[1,0,2]' })
  await tick()
  await tick()
  assert.equal(h.pending.length, 1, 'the backend must not run two requests on one session')
  h.pending[0].finish(new Float32Array([0.2]))
  assert.equal((await file).cancelled, false)
  await tick()
  assert.equal(h.pending.length, 2)
  assert.deepEqual(h.pending[1].ids, [1, 0, 2])
  h.pending[1].finish(new Float32Array([0.1]))
  assert.deepEqual((await spoken)[0].buffer, [3276])
})

test('a failed write leaves no partial file and the voice stays usable', async () => {
  const h = fileHarness()
  await loadForFiles(h)
  h.io.writeFile = async (path, bytes) => {
    h.files.set(path, bytes.subarray(0, 10))
    throw new Error('ENOSPC: no space left on device')
  }
  const run = h.toFile(fileRequest())
  await tick()
  h.pending[0].finish(new Float32Array([0.4]))
  await assert.rejects(() => run, /ENOSPC/)
  assert.equal(h.files.size, 0)
  h.io.writeFile = async (path, bytes) => {
    h.files.set(path, bytes)
  }
  const again = h.toFile(fileRequest('reader-next'))
  await tick()
  h.pending[1].finish(new Float32Array([0.4]))
  assert.equal((await again).cancelled, false)
  assert.equal(h.files.size, 1)
})

test('file output is off unless the voice was loaded with an absolute wavDirectory', async () => {
  const h = fileHarness()
  await load(h.plugin, { voiceConfig })
  await assert.rejects(async () => h.toFile(fileRequest()), /wavDirectory/)
  assert.equal(
    h.events.some((event) => event.startsWith('mkdir:')),
    false
  )
  for (const bad of ['cache/voice', './voice', '/cache/../etc', '/cache/voice/..']) {
    assert.equal(
      h.plugin.loadConfigSchema.safeParse({ voiceConfig, wavDirectory: bad }).success,
      false,
      bad
    )
  }
  assert.equal(
    h.plugin.loadConfigSchema.safeParse({
      voiceConfig,
      wavDirectory: '/data/user/0/app/cache/voice'
    }).success,
    true
  )
})

test('request ids are file-name safe, and ids are checked against the voice, not the backend', async () => {
  const h = fileHarness()
  await loadForFiles(h)
  const schema = h.plugin.handlers.synthesizeToFile.requestSchema
  for (const bad of ['', '../x', 'a/b', '.hidden', 'a.wav', 'a b', '#tts-1', 'x'.repeat(129)]) {
    assert.equal(
      schema.safeParse({ ...fileRequest(), requestId: bad }).success,
      false,
      JSON.stringify(bad)
    )
  }
  for (const good of ['reader-first', 'reader-7f3a-12', 'A_b-9', 'x'.repeat(128)]) {
    assert.equal(schema.safeParse({ ...fileRequest(), requestId: good }).success, true, good)
  }
  assert.equal(schema.safeParse({ ...fileRequest(), pauseMs: 5001 }).success, false)
  assert.equal(schema.parse({ modelId: 'm1', requestId: 'r1', ids: [1] }).pauseMs, 0)
  // num_symbols is 256 for this voice: 255 is the last valid id.
  await assert.rejects(
    async () => h.toFile({ ...fileRequest(), ids: [1, 256, 2] }),
    /outside this voice's 256 symbols/
  )
  assert.equal(h.pending.length, 0)
})

test('request limit: the backend limit bounds the option, the default and every request', async () => {
  const limited = (max) => fileHarness({ maxPhonemeIds: max })
  let h = limited(4096)
  await assert.rejects(
    () => loadForFiles(h, { maxPhonemeIds: 5000 }),
    /above the fake backend's limit of 4096/
  )
  assert.equal(h.events.includes('load'), false)
  h = limited(4096)
  await loadForFiles(h)
  assert.equal((await h.plugin.handlers.voiceInfo.handler({ modelId: 'm1' })).maxPhonemeIds, 2000)
  assert.equal((await h.plugin.handlers.voiceInfo.handler({ modelId: 'm1' })).fileOutput, true)
  h = limited(1000)
  await loadForFiles(h)
  assert.equal((await h.plugin.handlers.voiceInfo.handler({ modelId: 'm1' })).maxPhonemeIds, 1000)
  h = limited(4096)
  await loadForFiles(h, { maxPhonemeIds: 4096 })
  await assert.rejects(
    async () => h.toFile({ ...fileRequest(), ids: new Array(4097).fill(1) }),
    /limit is 4096/
  )
  const run = h.toFile({ ...fileRequest(), ids: new Array(4096).fill(1) })
  await tick()
  assert.equal(h.pending[0].ids.length, 4096)
  h.pending[0].finish(new Float32Array([0.1]))
  assert.equal((await run).cancelled, false)
})

test('remembered cancels are bounded: the oldest is forgotten first', async () => {
  const h = fileHarness()
  const model = await loadForFiles(h)
  for (let i = 0; i < 300; i += 1) await h.cancel('old-' + i)
  assert.equal(model.cancelledIds.size, 256)
  assert.equal(model.cancelledIds.has('old-0'), false)
  assert.equal(model.cancelledIds.has('old-299'), true)
  assert.deepEqual(await h.toFile(fileRequest('old-299')), {
    cancelled: true,
    requestId: 'old-299'
  })
  const run = h.toFile(fileRequest('old-0'))
  await tick()
  h.pending[0].finish(new Float32Array([0.3]))
  assert.equal((await run).cancelled, false)
})

test('standard speech: cancelSpeech discards audio that arrives after the cancel', async () => {
  const h = fileHarness()
  await loadForFiles(h)
  const spoken = speak(h.plugin, { text: '[1,0,2]' })
  await tick()
  assert.deepEqual(await h.plugin.handlers.cancelSpeech.handler({ modelId: 'm1' }), {
    interrupted: true
  })
  h.pending[0].finish(new Float32Array([0.5, 0.5]))
  await assert.rejects(() => spoken, /cancelled/)
  // A backend that cannot be interrupted still has its late audio discarded.
  const quiet = fileHarness({ cancel: undefined })
  await loadForFiles(quiet)
  const second = speak(quiet.plugin, { text: '[1,0,2]' })
  await tick()
  assert.deepEqual(await quiet.plugin.handlers.cancelSpeech.handler({ modelId: 'm1' }), {
    interrupted: false
  })
  quiet.pending[0].finish(new Float32Array([0.5]))
  await assert.rejects(() => second, /cancelled/)
})

test('cancelSpeech interrupts only the running request and preserves queued speech in order', async () => {
  const h = fileHarness()
  await loadForFiles(h)
  const cancel = () => h.plugin.handlers.cancelSpeech.handler({ modelId: 'm1' })
  const running = assert.rejects(speak(h.plugin, { text: '[3]' }), /cancelled/)
  const queued = Promise.allSettled([
    speak(h.plugin, { text: '[4]' }),
    speak(h.plugin, { text: '[5]' })
  ])
  await tick()
  assert.deepEqual(
    h.pending.map((run) => run.ids),
    [[3]]
  )
  assert.deepEqual(await cancel(), { interrupted: true })
  h.pending[0].finish(new Float32Array([1]))
  await running
  for (const [index, token, sample] of [
    [1, 4, 0.5],
    [2, 5, -0.5]
  ]) {
    await tick()
    assert.deepEqual(h.pending[index]?.ids, [token])
    h.pending[index].finish(new Float32Array([sample]))
  }
  const results = await queued
  assert.deepEqual(
    results.map((result) => result.status),
    ['fulfilled', 'fulfilled']
  )
  assert.deepEqual(
    results.map((result) => result.value[0].buffer),
    [[16383], [-16384]]
  )
  assert.equal(h.events.filter((event) => event.startsWith('cancel:')).length, 1)
  assert.deepEqual(await cancel(), { interrupted: false })
})

test('unload does not run requests that were still queued', async () => {
  const h = fileHarness()
  const model = await loadForFiles(h)
  const results = [
    speak(h.plugin, { text: '[3]' }),
    speak(h.plugin, { text: '[4]' }),
    speak(h.plugin, { text: '[5]' })
  ].map((p) =>
    p.then(
      () => 'spoke',
      (error) => error.message
    )
  )
  await tick()
  const close = model.unload()
  await tick()
  assert.equal(h.pending.length, 1)
  h.pending[0].finish(new Float32Array(0))
  await close
  assert.deepEqual(await Promise.all(results), [
    'Speech request was cancelled',
    'Voice model is not loaded',
    'Voice model is not loaded'
  ])
  assert.equal(h.pending.length, 1, 'no queued request reached the backend')
  const [loaded, ran, cancelled, unloaded] = h.events.filter((event) => !event.startsWith('mkdir'))
  assert.match(ran, /^run:#tts-\d+$/)
  assert.deepEqual([loaded, cancelled, unloaded], ['load', 'cancel:' + ran.slice(4), 'unload'])
})

test('modern SDK gets sample rate in the first frame and can abort before the next one', async () => {
  const plugin = build(fakeBackend({ run: async () => new Float32Array(800).fill(0.5) }).backend)
  await load(plugin, { voiceConfig, frameSamples: 256 })
  const controller = new AbortController()
  const frames = plugin.handlers.textToSpeech.handler(
    { modelId: 'm1', text: '[1,0,2]', inputType: 'phoneme_ids' },
    undefined,
    { requestId: 'ctx', signal: controller.signal }
  )
  const first = (await frames.next()).value
  assert.equal(first.sampleRate, 22050)
  assert.equal(first.buffer.length, 256)
  controller.abort()
  await assert.rejects(frames.next(), /cancelled/)
})

test('cancellation stays effective after unrelated cancellation history rolls over', async () => {
  const h = fileHarness()
  await loadForFiles(h)
  const pending = h.toFile(fileRequest('in-flight'))
  await tick()
  await h.cancel('in-flight')
  for (let i = 0; i < 270; ++i) await h.cancel('other-' + i)
  h.pending[0].finish(new Float32Array([1]))
  assert.equal((await pending).cancelled, true)
  assert.equal(h.files.size, 0)
})

test('a duplicate output id cannot overwrite the previous completed clip', async () => {
  const h = fileHarness()
  await loadForFiles(h)
  const first = h.toFile(fileRequest('repeat'))
  await tick()
  h.pending[0].finish(new Float32Array([0.5]))
  const { wavPath } = await first
  const saved = h.files.get(wavPath)
  const second = h.toFile(fileRequest('repeat'))
  await tick()
  h.pending[1].finish(new Float32Array([-0.4]))
  await assert.rejects(second, /EEXIST/)
  assert.deepEqual(h.files.get(wavPath), saved)
  assert.equal(h.files.size, 1)
})

test('concurrent preload is shared and unload during initialization closes the late session once', async () => {
  let opened = 0,
    closed = 0,
    finish
  const plugin = build(
    fakeBackend({
      open: () => {
        opened++
        return new Promise((resolve) => {
          finish = resolve
        })
      },
      close: () => {
        closed++
      }
    }).backend
  )
  const { model } = plugin.createModel({
    modelId: 'loading',
    modelPath: '/voice.onnx',
    modelConfig: { voiceConfig }
  })
  const first = model.load(),
    other = model.load()
  assert.equal(first, other)
  const unload = model.unload()
  assert.equal(unload, model.unload())
  finish(17)
  await assert.rejects(first, /unloaded/)
  await unload
  assert.equal(opened, 1)
  assert.equal(closed, 1)
  await assert.rejects(plugin.handlers.voiceInfo.handler({ modelId: 'loading' }), /No Piper voice/)
})
