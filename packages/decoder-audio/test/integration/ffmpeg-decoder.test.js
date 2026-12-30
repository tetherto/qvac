'use strict'

const test = require('brittle')
const path = require('bare-path')
const fs = require('bare-fs')
const { loadDecoder, runDecoder } = require('../helpers/ffmpeg-decoder-helper')
const { isMobile, getAssetPath } = require('./utils')
const { FFmpegDecoder } = require('../..')
const { ERR_CODES } = require('../../utils/error.js')

function sampleMp3() {
  return isMobile
    ? getAssetPath('sample_mp3.mp3')
    : path.join(__dirname, '../../example/sample.mp3')
}

test('FFmpegDecoder - rejects invalid decoded byte limits', async (t) => {
  for (const maxDecodedBytes of [0, 1.5]) {
    const decoder = new FFmpegDecoder({ config: { maxDecodedBytes } })
    try {
      await decoder.load()
      t.fail('invalid limit should be rejected')
    } catch (error) {
      t.ok(error instanceof RangeError, 'invalid limit rejects with RangeError')
    }
  }
})

test('FFmpegDecoder - streaming iterator yields PCM without retaining it', async (t) => {
  const decoder = await loadDecoder()
  try {
    const response = decoder.run(fs.createReadStream(sampleMp3()), { retainOutput: false })
    let bytes = 0
    for await (const { outputArray } of response.iterate()) bytes += outputArray.length
    t.ok(bytes > 0, 'iterator received decoded PCM')
    t.alike(await response.await(), [], 'response did not retain PCM')
  } finally {
    await decoder.unload()
  }
})

test('FFmpegDecoder - slow iterator bounds queued PCM', { timeout: 10000 }, async (t) => {
  const decoder = await loadDecoder()
  let secondChunk
  const secondChunkReceived = new Promise((resolve) => {
    secondChunk = resolve
  })
  try {
    const response = decoder.run(fs.createReadStream(sampleMp3()), { retainOutput: false })
    let emitted = 0
    response.onUpdate(() => {
      emitted++
      if (emitted === 2) secondChunk()
    })
    const iterator = response.iterate()
    const first = await iterator.next()
    t.ok(!first.done, 'iterator received the first chunk')
    await t.exception(() => response.iterate().next(), /Only one streaming iterator/)
    await secondChunkReceived
    await new Promise((resolve) => setTimeout(resolve, 100))
    t.is(emitted, 2, 'decoding paused with one queued chunk')
    let consumedBytes = first.value.outputArray.length
    for await (const { outputArray } of iterator) consumedBytes += outputArray.length
    t.ok(emitted > 2, 'decoding resumed after the iterator consumed the queued chunk')
    t.is(consumedBytes, response.stats.outputBytes, 'iterator consumed every emitted byte')
    t.alike(await response.await(), [], 'response did not retain output')
  } finally {
    await decoder.unload()
  }
})

test('FFmpegDecoder - cancellation interrupts a paused consumer', { timeout: 10000 }, async (t) => {
  const decoder = await loadDecoder()
  let firstChunk
  const firstChunkReceived = new Promise((resolve) => {
    firstChunk = resolve
  })
  try {
    const response = decoder.run(fs.createReadStream(sampleMp3()), {
      retainOutput: false,
      waitForConsumer: () => new Promise(() => {})
    })
    response.onError(() => {})
    response.onUpdate(firstChunk)
    await firstChunkReceived
    await response.cancel()
    await t.exception(() => response.await(), /JOB_CANCELLED/)
  } finally {
    await decoder.unload()
  }
})

test(
  'FFmpegDecoder - overlapping runs keep output and stats separate',
  { timeout: 10000 },
  async (t) => {
    const decoder = await loadDecoder()
    let firstChunk
    const firstChunkReceived = new Promise((resolve) => {
      firstChunk = resolve
    })
    let releaseConsumer
    const consumerReady = new Promise((resolve) => {
      releaseConsumer = resolve
    })
    let releaseSecondConsumer
    const secondConsumerReady = new Promise((resolve) => {
      releaseSecondConsumer = resolve
    })
    let secondChunk
    const secondChunkReceived = new Promise((resolve) => {
      secondChunk = resolve
    })
    try {
      const first = decoder.run(fs.createReadStream(sampleMp3()), {
        retainOutput: false,
        waitForConsumer: () => consumerReady
      })
      let firstBytes = 0
      first.onError(() => {})
      first.onUpdate(({ outputArray }) => {
        firstBytes += outputArray.length
        firstChunk()
      })
      await firstChunkReceived
      const second = decoder.run(fs.createReadStream(sampleMp3()), {
        retainOutput: false,
        waitForConsumer: () => secondConsumerReady
      })
      releaseConsumer()
      let secondBytes = 0
      second.onUpdate(({ outputArray }) => {
        secondBytes += outputArray.length
        secondChunk()
      })
      await t.exception(() => first.await(), /Stale job replaced by new run/)
      await secondChunkReceived
      t.is(decoder._activeRun?.response, second, 'older run did not clear the active run')
      releaseSecondConsumer()
      await second.await()
      t.is(decoder._activeRun, null, 'completed run was released')
      t.is(firstBytes, first.stats.outputBytes, 'first stats count only first output')
      t.is(secondBytes, second.stats.outputBytes, 'second stats count only second output')
      t.ok(secondBytes > firstBytes, 'second run received its own decoded output')
    } finally {
      releaseConsumer()
      releaseSecondConsumer()
      await decoder.unload()
    }
  }
)

test('FFmpegDecoder - lifecycle and decoding', async (t) => {
  const decoder = await loadDecoder({
    audioFormat: 's16le',
    sampleRate: 16000
  })

  try {
    // On mobile, use testAssets; on desktop, use example folder
    const sampleFile = isMobile
      ? getAssetPath('sample_mp3.mp3')
      : path.join(__dirname, '../../example/sample.ogg')

    const result = await runDecoder(
      decoder,
      sampleFile,
      {
        minBytes: 100000, // At least 100KB of decoded audio
        minDurationMs: 1000 // At least 1 second of audio
      },
      {
        audioFormat: 's16le',
        sampleRate: 16000,
        saveRaw: false
      }
    )

    t.ok(result.passed, result.output)
    t.ok(result.data.totalBytes > 0, 'received audio data')
    t.ok(result.data.chunksReceived > 0, 'received audio chunks')
  } finally {
    await decoder.unload()
    // Give time for handles to close
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
})

test('FFmpegDecoder - rejects decoded audio beyond the configured limit', async (t) => {
  const decoder = await loadDecoder({ maxDecodedBytes: 1024 })
  const sampleFile = isMobile
    ? getAssetPath('sample_mp3.mp3')
    : path.join(__dirname, '../../example/sample.mp3')

  try {
    const response = decoder.run(fs.createReadStream(sampleFile), { retainOutput: false })
    response.onError(() => {})
    await t.exception(
      async () => await response.await(),
      /Decoded audio exceeds the configured byte limit/
    )
    t.ok(response.stats.outputBytes <= 1024, 'the decoder stopped within the limit')
    t.is(decoder._activeRun, null, 'failed run was released')
  } finally {
    await decoder.unload()
  }
})

test('FFmpegDecoder - streaming response does not retain PCM chunks', async (t) => {
  const decoder = await loadDecoder()
  const sampleFile = isMobile
    ? getAssetPath('sample_mp3.mp3')
    : path.join(__dirname, '../../example/sample.mp3')

  try {
    const response = decoder.run(fs.createReadStream(sampleFile), { retainOutput: false })
    let outputBytes = 0
    response.onUpdate(({ outputArray }) => {
      outputBytes += outputArray.length
    })
    const result = await response.await()
    t.ok(outputBytes > 0, 'PCM chunks were emitted')
    t.alike(result, [], 'PCM chunks were not retained in the response')
    t.is(decoder._activeRun, null, 'completed streaming run was released')
  } finally {
    await decoder.unload()
  }
})

// bare-ffmpeg handles have no GC finalizer, so every handle a run creates must be destroyed.
async function trackFFmpegHandles(fn) {
  const ffmpeg = require('bare-ffmpeg')
  const counts = {
    framesCreated: 0,
    Frame: 0,
    IOContext: 0,
    InputFormatContext: 0,
    Resampler: 0,
    Packet: 0,
    CodecContext: 0
  }
  const restore = []
  for (const name of Object.keys(counts).filter((key) => key !== 'framesCreated')) {
    const original = ffmpeg[name].prototype.destroy
    ffmpeg[name].prototype.destroy = function (...args) {
      counts[name]++
      return original.apply(this, args)
    }
    restore.push(() => {
      ffmpeg[name].prototype.destroy = original
    })
  }
  const OriginalFrame = ffmpeg.Frame
  ffmpeg.Frame = class extends OriginalFrame {
    constructor(...args) {
      super(...args)
      counts.framesCreated++
    }
  }
  restore.push(() => {
    ffmpeg.Frame = OriginalFrame
  })

  try {
    await fn()
  } finally {
    for (const undo of restore) undo()
  }
  return counts
}

function assertDecodeHandlesReleased(t, counts, label) {
  t.is(counts.InputFormatContext, 1, `${label}: format context destroyed`)
  t.ok(counts.IOContext >= 1, `${label}: IO context (which pins the input buffer) destroyed`)
  t.is(counts.CodecContext, 1, `${label}: codec context destroyed`)
  t.is(counts.Resampler, 1, `${label}: resampler destroyed`)
  t.is(counts.Packet, 1, `${label}: packet destroyed`)
  t.ok(counts.framesCreated > 1, `${label}: decoding created frames`)
  t.is(counts.Frame, counts.framesCreated, `${label}: every created frame destroyed`)
}

test('FFmpegDecoder - destroys native FFmpeg objects after a completed run', async (t) => {
  const counts = await trackFFmpegHandles(async () => {
    const decoder = await loadDecoder()
    try {
      await decoder.run(fs.createReadStream(sampleMp3())).await()
    } finally {
      await decoder.unload()
    }
  })
  assertDecodeHandlesReleased(t, counts, 'completed run')
})

test('FFmpegDecoder - destroys native FFmpeg objects when decoding fails midway', async (t) => {
  const counts = await trackFFmpegHandles(async () => {
    const decoder = await loadDecoder({ maxDecodedBytes: 1024 })
    try {
      const response = decoder.run(fs.createReadStream(sampleMp3()), { retainOutput: false })
      response.onError(() => {})
      await t.exception(() => response.await(), /Decoded audio exceeds the configured byte limit/)
    } finally {
      await decoder.unload()
    }
  })
  assertDecodeHandlesReleased(t, counts, 'failed run')
})

test(
  'FFmpegDecoder - destroys native FFmpeg objects when cancelled while waiting for a consumer',
  { timeout: 10000 },
  async (t) => {
    const counts = await trackFFmpegHandles(async () => {
      const decoder = await loadDecoder()
      let firstChunk
      const firstChunkReceived = new Promise((resolve) => {
        firstChunk = resolve
      })
      try {
        const response = decoder.run(fs.createReadStream(sampleMp3()), {
          retainOutput: false,
          waitForConsumer: () => new Promise(() => {})
        })
        response.onError(() => {})
        response.onUpdate(firstChunk)
        await firstChunkReceived
        await response.cancel()
        await t.exception(() => response.await(), /JOB_CANCELLED/)
      } finally {
        await decoder.unload()
      }
    })
    assertDecodeHandlesReleased(t, counts, 'cancelled run')
  }
)

test('FFmpegDecoder - destroys format and IO contexts when stream setup fails', async (t) => {
  const counts = await trackFFmpegHandles(async () => {
    const decoder = await loadDecoder({ streamIndex: 99 })
    try {
      const response = decoder.run(fs.createReadStream(sampleMp3()))
      response.onError(() => {})
      await t.exception(() => response.await(), /STREAM_INDEX_OUT_OF_BOUNDS|stream index/i)
    } finally {
      await decoder.unload()
    }
  })
  t.is(counts.InputFormatContext, 1, 'format context destroyed')
  t.ok(counts.IOContext >= 1, 'IO context destroyed')
  t.is(counts.framesCreated, 0, 'no frames were created')
})

test('FFmpegDecoder - releases a completed retained response', async (t) => {
  const decoder = await loadDecoder()
  try {
    const response = decoder.run(fs.createReadStream(sampleMp3()))
    const output = await response.await()
    t.ok(output.length > 0, 'default response retained PCM chunks')
    t.is(decoder._activeRun, null, 'completed run was released')
  } finally {
    await decoder.unload()
  }
})

test('FFmpegDecoder - waits for a streaming consumer before decoding more frames', async (t) => {
  const decoder = await loadDecoder()
  const sampleFile = isMobile
    ? getAssetPath('sample_mp3.mp3')
    : path.join(__dirname, '../../example/sample.mp3')
  let releaseConsumer
  const consumerReady = new Promise((resolve) => {
    releaseConsumer = resolve
  })
  let firstChunk
  const firstChunkReceived = new Promise((resolve) => {
    firstChunk = resolve
  })
  let received = 0
  let firstWait = true

  try {
    const response = decoder.run(fs.createReadStream(sampleFile), {
      retainOutput: false,
      waitForConsumer: () => {
        if (!firstWait) return Promise.resolve()
        firstWait = false
        return consumerReady
      }
    })
    response.onUpdate(() => {
      received++
      firstChunk()
    })
    await firstChunkReceived
    await Promise.resolve()
    t.is(received, 1, 'decoding paused after the first chunk')
    releaseConsumer()
    await response.await()
    t.ok(received > 1, 'decoding resumed after the consumer became ready')
  } finally {
    releaseConsumer()
    await decoder.unload()
  }
})

test('FFmpegDecoder - decodes multiple audio formats', async (t) => {
  // On mobile, test formats available in testAssets (ogg not supported by Expo's asset pipeline)
  // On desktop, test all formats including ogg
  const formats = isMobile ? ['mp3', 'wav', 'm4a'] : ['mp3', 'wav', 'ogg', 'm4a']

  const decoder = await loadDecoder({
    audioFormat: 's16le',
    sampleRate: 16000
  })

  try {
    for (const format of formats) {
      const sampleFile = isMobile
        ? getAssetPath(`sample_${format}.${format}`)
        : path.join(__dirname, `../../example/sample.${format}`)

      const result = await runDecoder(
        decoder,
        sampleFile,
        {
          minBytes: 100000, // At least 100KB of decoded audio
          minDurationMs: 1000 // At least 1 second of audio
        },
        {
          audioFormat: 's16le',
          sampleRate: 16000,
          saveRaw: false
        }
      )

      t.ok(result.passed, `decoded ${format}: ${result.output}`)
      t.ok(result.data.totalBytes > 0, `${format} produced audio data`)
      t.ok(result.data.chunksReceived > 0, `${format} received chunks`)
    }
  } finally {
    await decoder.unload()
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
})

function fixture(name) {
  return path.join(__dirname, '../fixtures', name)
}

async function decodeFile(filePath, config = {}) {
  const decoder = new FFmpegDecoder({
    config: { audioFormat: 's16le', sampleRate: 16000, ...config }
  })
  await decoder.load()
  try {
    const response = decoder.run(fs.createReadStream(filePath), { retainOutput: false })
    let bytes = 0
    response.onUpdate(({ outputArray }) => {
      bytes += outputArray.length
    })
    await response.await()
    return { bytes, codecName: response.stats.codecName }
  } finally {
    await decoder.unload()
  }
}

// Each fixture is 2 s of example/sample.mp3 in a container with a second stream.
const TWO_SECONDS_S16LE = 2 * 16000 * 2

test('FFmpegDecoder - decodes the audio of files with cover art', { skip: isMobile }, async (t) => {
  for (const [name, codec] of [
    ['cover-art.mp3', 'mp3'],
    ['cover-art.m4a', 'aac']
  ]) {
    const { bytes, codecName } = await decodeFile(fixture(name))
    t.is(codecName, codec, `${name} decodes its ${codec} stream`)
    t.ok(bytes > TWO_SECONDS_S16LE * 0.75, `${name} yields its audio (${bytes} bytes)`)
  }
})

test('FFmpegDecoder - decodes the audio track of a video', { skip: isMobile }, async (t) => {
  for (const [name, codec] of [
    ['video.mp4', 'aac'],
    ['video.webm', 'opus']
  ]) {
    const { bytes, codecName } = await decodeFile(fixture(name))
    t.is(codecName, codec, `${name} decodes its audio track, not stream 0`)
    t.ok(bytes > TWO_SECONDS_S16LE * 0.75, `${name} yields its audio (${bytes} bytes)`)
  }
})

async function decodeSamples(filePath) {
  const decoder = new FFmpegDecoder({ config: { audioFormat: 'f32le', sampleRate: 48000 } })
  await decoder.load()
  try {
    const response = decoder.run(fs.createReadStream(filePath), { retainOutput: false })
    const chunks = []
    response.onUpdate(({ outputArray }) => {
      chunks.push(Buffer.from(outputArray))
    })
    await response.await()
    const pcm = Buffer.concat(chunks)
    return new Float32Array(pcm.buffer, pcm.byteOffset, pcm.byteLength / 4)
  } finally {
    await decoder.unload()
  }
}

// Each opening-burst fixture is 1 s of mono audio: an 80 ms 1 kHz tone at 0.5
// amplitude, then silence. Generated with
//   ffmpeg -f lavfi -i "aevalsrc=exprs=if(lt(t\,0.08)\,0.5*sin(2*PI*1000*t)\,0):s=48000:d=1"
//     -ac 1 -map_metadata -1 -fflags +bitexact -flags:a +bitexact -c:a <codec> opening-burst.<ext>
// with libopus 32k (WebM, Ogg Opus), libmp3lame 64k, aac 64k (M4A) and libvorbis -q:a 2.
test('FFmpegDecoder - keeps the opening audio of lossy codecs', { skip: isMobile }, async (t) => {
  const rate = 48000
  const toneEnergy = 0.5 * 0.5 * 0.5 * rate * 0.08 // mean square of the tone x its samples
  for (const [name, codec] of [
    ['opening-burst.webm', 'opus'],
    ['opening-burst.opus', 'opus'],
    ['opening-burst.mp3', 'mp3'],
    ['opening-burst.m4a', 'aac'],
    ['opening-burst.ogg', 'vorbis']
  ]) {
    const pcm = await decodeSamples(fixture(name))
    const onset = pcm.findIndex((sample) => Math.abs(sample) > 0.05)
    let energy = 0
    for (let i = 0; i < Math.min(pcm.length, rate * 0.12); i++) energy += pcm[i] * pcm[i]
    t.ok(onset >= 0 && onset < rate * 0.005, `${name}: the tone starts in the first 5 ms`)
    t.ok(
      energy > toneEnergy * 0.8,
      `${name}: the opening 80 ms tone survives (energy ${energy.toFixed(1)} of ${toneEnergy})`
    )
    t.ok(
      Math.abs(pcm.length - rate) < rate * 0.01,
      `${name} (${codec}): decodes the full second (${pcm.length} samples)`
    )
  }
})

test(
  'FFmpegDecoder - an explicit streamIndex is decoded as given',
  { skip: isMobile },
  async (t) => {
    // Stream 0 of video.mp4 is the video track. Unset, the audio track is chosen;
    // set, stream 0 is decoded and fails instead of being swapped for the audio.
    await t.exception(
      decodeFile(fixture('video.mp4'), { streamIndex: 0 }),
      'streamIndex 0 decodes the video track'
    )
  }
)

test('FFmpegDecoder - config.streamIndex wins over the top-level fallback, including 0', (t) => {
  t.is(new FFmpegDecoder({ config: { streamIndex: 0 }, streamIndex: 1 }).config.streamIndex, 0)
  t.is(new FFmpegDecoder({ config: {}, streamIndex: 1 }).config.streamIndex, 1)
  t.is(new FFmpegDecoder().config.streamIndex, undefined, 'unset picks the best audio stream')
})

test('FFmpegDecoder - rejects input without an audio stream', { skip: isMobile }, async (t) => {
  try {
    await decodeFile(fixture('video-only.webm'))
    t.fail('a video without audio should not decode')
  } catch (error) {
    t.is(error.code, ERR_CODES.NO_AUDIO_STREAM, 'fails with NO_AUDIO_STREAM')
  }
})

test(
  'FFmpegDecoder - a negative explicit streamIndex is out of bounds, not a missing stream',
  { skip: isMobile },
  async (t) => {
    try {
      await decodeFile(path.join(__dirname, '../../example/sample.wav'), { streamIndex: -1 })
      t.fail('streamIndex -1 should not decode')
    } catch (error) {
      t.is(
        error.code,
        ERR_CODES.STREAM_INDEX_OUT_OF_BOUNDS,
        'fails with STREAM_INDEX_OUT_OF_BOUNDS'
      )
    }
  }
)

// Skip this test on mobile as it creates temp files in __dirname which may not be writable
test('FFmpegDecoder - handles corrupted file', { skip: isMobile }, async (t) => {
  const decoder = await loadDecoder({
    audioFormat: 's16le',
    sampleRate: 16000
  })

  try {
    // Create temporary corrupt file
    const corruptFile = path.join(__dirname, 'corrupt.mp3')
    fs.writeFileSync(corruptFile, 'This is not audio data')

    t.teardown(() => {
      if (fs.existsSync(corruptFile)) {
        fs.unlinkSync(corruptFile)
      }
    })

    const audioStream = fs.createReadStream(corruptFile)
    const response = await decoder.run(audioStream)

    response.onError(() => {}) // Capture expected error

    try {
      await response.await()
      t.fail('Should have failed with corrupted file')
    } catch (err) {
      t.pass('Correctly failed with corrupted file')
    }
  } finally {
    await decoder.unload()
  }
})

test('FFmpegDecoder - returns runtime stats', async (t) => {
  const decoder = await loadDecoder({
    audioFormat: 's16le',
    sampleRate: 16000
  })

  try {
    const sampleFile = isMobile
      ? getAssetPath('sample_mp3.mp3')
      : path.join(__dirname, '../../example/sample.mp3')

    const audioStream = fs.createReadStream(sampleFile)
    const response = await decoder.run(audioStream)

    await response.onFinish(() => {}).await()

    const stats = response.stats
    t.ok(stats.decodeTimeMs > 0, 'decodeTimeMs recorded')
    t.ok(stats.inputBytes > 0, 'inputBytes recorded')
    t.ok(stats.outputBytes > 0, 'outputBytes recorded')
    t.ok(stats.samplesDecoded > 0, 'samplesDecoded recorded')
    t.ok(stats.codecName === 'mp3', 'codecName is mp3')
    t.ok(stats.inputSampleRate > 0, 'inputSampleRate recorded')
    t.is(stats.outputSampleRate, 16000, 'outputSampleRate matches config')
    t.is(stats.audioFormat, 's16le', 'audioFormat matches config')
  } finally {
    await decoder.unload()
  }
})

test('FFmpegDecoder - handles real corrupted mp3 file', async (t) => {
  const decoder = await loadDecoder({
    audioFormat: 's16le',
    sampleRate: 16000
  })

  try {
    // Use getAssetPath for mobile compatibility
    const corruptFile = isMobile
      ? getAssetPath('corrupted.mp3')
      : path.join(__dirname, '../mobile/testAssets/corrupted.mp3')
    const audioStream = fs.createReadStream(corruptFile)
    const response = await decoder.run(audioStream)

    response.onError(() => {}) // Capture expected error

    try {
      await response.await()
      t.fail('Should have failed with corrupted mp3 file')
    } catch (err) {
      t.pass('Correctly failed with corrupted mp3 file')
    }
  } finally {
    await decoder.unload()
  }
})

test('FFmpegDecoder - cancel rejects response and decoder is reusable', async (t) => {
  const decoder = await loadDecoder({
    audioFormat: 's16le',
    sampleRate: 16000
  })

  try {
    const sampleFile = isMobile
      ? getAssetPath('sample_mp3.mp3')
      : path.join(__dirname, '../../example/sample.mp3')

    const audioStream = fs.createReadStream(sampleFile)
    const response = decoder.run(audioStream)
    response.onError(() => {})
    setImmediate(() => response.cancel())

    try {
      await response.await()
      t.fail('cancelled response should reject')
    } catch (err) {
      t.is(err.name, 'JOB_CANCELLED', 'rejected with JOB_CANCELLED')
    }

    const audioStream2 = fs.createReadStream(sampleFile)
    const response2 = decoder.run(audioStream2)
    await response2.onFinish(() => {}).await()
    t.ok(response2.stats.outputBytes > 0, 'second run produced output after a cancel')
  } finally {
    await decoder.unload()
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
})
