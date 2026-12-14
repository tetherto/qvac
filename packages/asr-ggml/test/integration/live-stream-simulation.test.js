'use strict'

const fs = require('bare-fs')
const path = require('bare-path')
const test = require('brittle')
const { Readable } = require('streamx')

const ASRGgml = require('../../index.js')
const {
  ensureWhisperModel,
  ensureVADModel,
  getTestPaths,
  createAudioStream,
  isMobile,
  WHISPER_TEST_THREADS,
  NO_GPU,
  WHISPER_GPU_CONTEXT_PARAMS
} = require('./helpers.js')

// Create a pushable Readable to simulate a live input source.
function createLiveReadable() {
  const r = new Readable({
    read(cb) {
      cb(null)
    }
  })
  return r
}

// Paces pushing chunks at a given bytes-per-second rate.
async function feedStreamLive({ readable, filePath, chunkBytes, bytesPerSecond }) {
  const fileStream = fs.createReadStream(filePath, { highWaterMark: chunkBytes })
  const delayPerChunkMs = Math.max(1, Math.round(1000 * (chunkBytes / Math.max(1, bytesPerSecond))))
  let idx = 0
  let total = 0
  for await (const buf of fileStream) {
    // Push as Uint8Array slice to avoid using whole underlying ArrayBuffer
    const view = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
    total += view.byteLength
    console.log(`[feed] chunk #${idx} bytes=${view.byteLength} total=${total}`) // eslint-disable-line
    readable.push(view)
    await new Promise((resolve) => setTimeout(resolve, delayPerChunkMs))
    idx++
  }
  readable.push(null) // End of stream
  return { chunksProcessed: idx, totalBytes: total }
}

// Skip on mobile - requires 10min audio file (~19MB) which is too large to bundle
test(
  'Live stream simulation using pushable Readable with model.run()',
  { timeout: 180000, skip: isMobile || NO_GPU },
  async (t) => {
    // Use standardized test paths from helpers
    const { modelPath } = getTestPaths()
    // Use the 10-minute s16le sample from examples (provided by repo)
    const audioPath = path.resolve(__dirname, '../../examples/samples/10min-16k-s16le.raw')

    const whisperResult = await ensureWhisperModel(modelPath)

    // Verify test audio exists; skip if not present in repo checkout
    if (!fs.existsSync(audioPath)) {
      console.log(` Live stream test skipped: audio file not found at ${audioPath}`) // eslint-disable-line
      t.pass('Live stream simulation skipped (10min audio not available)')
      return
    }

    const constructorArgs = {
      files: {
        model: modelPath
      }
    }

    const config = {
      engine: 'whisper',
      path: modelPath,
      contextParams: WHISPER_GPU_CONTEXT_PARAMS,
      whisperConfig: {
        language: 'en',
        audio_format: 's16le',
        temperature: 0.0,
        suppress_nst: true,
        n_threads: WHISPER_TEST_THREADS,
        // the no_context = false is important because it allows maintaining the context in live transcription
        // to provide better output quality
        no_context: false
      }
    }

    let model
    try {
      model = new ASRGgml({ ...constructorArgs, config })
      await model.load()

      const liveReadable = createLiveReadable()

      // Start model run first with an "empty" stream that will be fed
      const response = await model.run(liveReadable)
      const segments = []
      let firstUpdateAt = null
      response.onUpdate((outputArr) => {
        const items = Array.isArray(outputArr) ? outputArr : [outputArr]
        // Print each segment as it arrives to verify live output delivery
        for (const seg of items) {
          if (seg && typeof seg === 'object') {
            const txt = typeof seg.text === 'string' ? seg.text : JSON.stringify(seg)
            console.log(`[onUpdate] segment:`, txt) // eslint-disable-line
          } else {
            console.log(`[onUpdate] raw:`, seg) // eslint-disable-line
          }
        }
        if (firstUpdateAt === null) firstUpdateAt = Date.now()
        segments.push(...items)
      })

      // Feed audio in pseudo real-time (accelerated) with 3-second chunks.
      // s16le@16kHz → 32000 B/s; 3s chunk = 96000 bytes.
      const chunkBytes = 96000 // ~3s per chunk at 16k s16le
      const bytesPerSecond = chunkBytes * 1000 // keep ~1ms delay per chunk for fast tests
      const feedStart = Date.now()
      const feedStats = await feedStreamLive({
        readable: liveReadable,
        filePath: audioPath,
        chunkBytes,
        bytesPerSecond
      })
      const feedEnd = Date.now()

      // Wait for completion
      await response.await()

      // Timing diagnostics to understand if updates came before feed completion
      if (firstUpdateAt) {
        console.log(
          `[timing] first update after ${firstUpdateAt - feedStart} ms from start feeding`
        ) // eslint-disable-line
        console.log(
          `[timing] feed duration ${feedEnd - feedStart} ms; time to first update vs end: ${firstUpdateAt - feedEnd} ms`
        ) // eslint-disable-line
      } else {
        console.log('[timing] no onUpdate received during/after feed') // eslint-disable-line
      }

      // Asserts: el feed debe haber empujado al menos 1 chunk y >0 bytes
      t.ok(feedStats.chunksProcessed > 0, 'Se han enviado chunks al stream (chunksProcessed > 0)')
      t.ok(feedStats.totalBytes > 0, 'Se han enviado bytes al stream (totalBytes > 0)')

      // Assertions (lenient to allow placeholder/real model paths)
      if (whisperResult.isReal) {
        t.ok(segments.length >= 1, 'Se recibió al menos un segmento en onUpdate con modelo real')
      } else {
        // With placeholder, we still expect no crashes and completion
        t.pass('Live run completed (placeholder model)')
      }
    } catch (err) {
      console.error('Live stream simulation failed:', err)
      t.fail(err.message)
    } finally {
      if (model) {
        await model.destroy()
      }
    }
  }
)

// Skip on mobile - requires 10min audio file (~19MB) which is too large to bundle
test(
  'Live segmented loop: repeated model.run per 3s chunk (no model teardown until end)',
  { timeout: 180000, skip: isMobile || NO_GPU },
  async (t) => {
    // Use standardized test paths from helpers
    const { modelPath } = getTestPaths()
    const audioPath = path.resolve(__dirname, '../../examples/samples/10min-16k-s16le.raw')

    const whisperResult = await ensureWhisperModel(modelPath)

    if (!fs.existsSync(audioPath)) {
      console.log(` Segmented-live test skipped: audio file not found at ${audioPath}`) // eslint-disable-line
      t.pass('Segmented-live skipped (audio not available)')
      return
    }

    const constructorArgs = {
      files: {
        model: modelPath
      }
    }

    const config = {
      engine: 'whisper',
      path: modelPath,
      contextParams: WHISPER_GPU_CONTEXT_PARAMS,
      whisperConfig: {
        language: 'en',
        audio_format: 's16le',
        temperature: 0.0,
        suppress_nst: true,
        n_threads: WHISPER_TEST_THREADS
      }
    }

    let model
    try {
      model = new ASRGgml({ ...constructorArgs, config })
      await model.load()

      // 3-second chunks (s16le@16kHz → 96000 bytes per chunk)
      const chunkBytes = 96000
      const fileStream = fs.createReadStream(audioPath, { highWaterMark: chunkBytes })

      let idx = 0
      const MAX_CHUNKS = 5 // keep test fast; adjust as needed
      const allSegments = []
      let runsCompleted = 0
      let updatesCount = 0

      for await (const buf of fileStream) {
        // Use createAudioStream from helpers - it handles Buffer/Uint8Array inputs correctly
        // Create a proper Uint8Array view to avoid byteOffset issues
        const view = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
        const chunkReadable = createAudioStream(view)

        console.log(`[segmented] running chunk #${idx} size=${view.byteLength}`) // eslint-disable-line
        const response = await model.run(chunkReadable)
        response.onUpdate((outputArr) => {
          const items = Array.isArray(outputArr) ? outputArr : [outputArr]
          for (const seg of items) {
            const txt = seg && typeof seg.text === 'string' ? seg.text : JSON.stringify(seg)
            console.log(`[segmented:onUpdate] #${idx} ->`, txt) // eslint-disable-line
          }
          allSegments.push(...items)
          updatesCount += items.length
        })
        await response.await()
        runsCompleted++

        idx++
        if (idx >= MAX_CHUNKS) break
      }

      // Asserts básicos del bucle segmentado
      t.is(runsCompleted, idx, 'Each model.run() per chunk must complete (runsCompleted == idx)')
      t.ok(idx > 0, 'At least one chunk should have been processed in segmented mode (idx > 0)')

      if (whisperResult.isReal) {
        t.ok(
          updatesCount >= 1,
          'With real model, at least one update should be received in segmented mode'
        )
      } else {
        t.pass('Segmented live run completed (placeholder model)')
      }
    } catch (err) {
      console.error('Segmented live simulation failed:', err)
      t.fail(err.message)
    } finally {
      if (model) {
        await model.destroy()
      }
    }
  }
)

test(
  'Conversation mode streaming emits VAD events with transcript output',
  { timeout: 180000, skip: isMobile },
  async (t) => {
    const { modelPath, vadModelPath } = getTestPaths()
    const audioPath = path.resolve(__dirname, '../../examples/samples/sample.raw')

    const whisperResult = await ensureWhisperModel(modelPath)
    const hasVadModel = await ensureVADModel(vadModelPath)

    if (!fs.existsSync(audioPath)) {
      console.log(` Conversation stream test skipped: audio file not found at ${audioPath}`) // eslint-disable-line
      t.pass('Conversation stream skipped (audio not available)')
      return
    }

    if (!whisperResult.isReal || !hasVadModel) {
      t.pass('Conversation stream skipped (model or VAD unavailable)')
      return
    }

    const constructorArgs = {
      files: {
        model: modelPath,
        vadModel: vadModelPath
      }
    }

    const config = {
      engine: 'whisper',
      path: modelPath,
      whisperConfig: {
        language: 'en',
        audio_format: 's16le',
        temperature: 0.0,
        suppress_nst: true,
        n_threads: WHISPER_TEST_THREADS,
        vad_params: {
          threshold: 0.5,
          min_silence_duration_ms: 300,
          min_speech_duration_ms: 250,
          max_speech_duration_s: 30,
          speech_pad_ms: 30,
          samples_overlap: 0.1
        }
      },
      vadModelPath
    }

    let model
    try {
      model = new ASRGgml({ ...constructorArgs, config })
      await model.load()

      const response = await model.runStreaming(createAudioStream(audioPath), {
        emitVadEvents: true,
        endOfTurnSilenceMs: 750,
        vadRunIntervalMs: 300
      })

      const updates = []
      response.onUpdate((data) => {
        updates.push(data)
      })

      await response.await()

      const vadEvents = updates.filter((data) => data?.type === 'vad')
      const transcriptOutputs = updates
        .flatMap((data) => {
          if (data?.type === 'vad' || data?.type === 'endOfTurn') return []
          return Array.isArray(data) ? data : [data]
        })
        .filter((item) => typeof item?.text === 'string' && item.text.trim().length > 0)

      t.ok(vadEvents.length > 0, 'Conversation stream should emit VAD events')
      t.ok(transcriptOutputs.length > 0, 'Conversation stream should emit transcript output')
    } catch (err) {
      console.error('Conversation stream simulation failed:', err)
      t.fail(err.message)
    } finally {
      if (model) {
        await model.destroy()
      }
    }
  }
)

test(
  'Streaming timestamps and segment ids follow the session across VAD slices',
  { timeout: 240000, skip: isMobile },
  async (t) => {
    const { modelPath, vadModelPath } = getTestPaths()
    const audioPath = path.resolve(__dirname, '../../examples/samples/sample.raw')

    const whisperResult = await ensureWhisperModel(modelPath)
    const hasVadModel = await ensureVADModel(vadModelPath)
    if (!fs.existsSync(audioPath) || !whisperResult.isReal || !hasVadModel) {
      t.pass('Session timeline test skipped (audio, model or VAD unavailable)')
      return
    }

    // runStreaming() feeds the chunks as fast as the source yields them, and
    // the addon drops the oldest pending audio once more than
    // max_speech_duration_s of it waits. A 30 s cap dropped 15 s of the first
    // utterance here, so the cap sits above the whole 46 s input: this test
    // times every sample, and dropped audio has its own native timeline tests.
    const config = {
      engine: 'whisper',
      path: modelPath,
      whisperConfig: {
        language: 'en',
        audio_format: 's16le',
        temperature: 0.0,
        suppress_nst: true,
        n_threads: WHISPER_TEST_THREADS,
        vad_params: {
          threshold: 0.5,
          min_silence_duration_ms: 300,
          min_speech_duration_ms: 250,
          max_speech_duration_s: 60,
          speech_pad_ms: 30,
          samples_overlap: 0.1
        }
      },
      vadModelPath
    }

    // Leading silence, an utterance, a pause, the utterance again: VAD
    // slices each utterance separately, and whisper times every slice from
    // its own start.
    const BYTES_PER_SECOND = 32000 // s16le @ 16 kHz
    const SILENCE_S = 3
    const speech = new Uint8Array(fs.readFileSync(audioPath))
    const speechS = speech.byteLength / BYTES_PER_SECOND
    const silence = new Uint8Array(SILENCE_S * BYTES_PER_SECOND)
    const chunks = []
    for (const part of [silence, speech, silence, speech]) {
      for (let offset = 0; offset < part.byteLength; offset += BYTES_PER_SECOND) {
        chunks.push(part.subarray(offset, offset + BYTES_PER_SECOND))
      }
    }

    let model
    try {
      model = new ASRGgml({ files: { model: modelPath, vadModel: vadModelPath }, config })
      await model.load()

      const response = await model.runStreaming(chunks, { vadRunIntervalMs: 300 })
      const segments = []
      response.onUpdate((data) => {
        for (const item of Array.isArray(data) ? data : [data]) {
          if (typeof item?.text === 'string' && item.text.trim().length > 0) segments.push(item)
        }
      })
      await response.await()

      t.ok(segments.length >= 2, `both utterances were transcribed (${segments.length} segments)`)
      t.ok(
        segments[0].start >= SILENCE_S - 1,
        `the first segment starts after the leading silence (start=${segments[0].start})`
      )
      const secondUtteranceS = 2 * SILENCE_S + speechS
      const secondStart = segments.find((segment) => segment.start >= secondUtteranceS - 1)
      t.ok(
        secondStart,
        `the second utterance is timed from the session start (expected >= ${secondUtteranceS - 1} s)`
      )
      // Both utterances are the same audio, so each starts the same distance
      // into its own part of the session. Audio lost before or inside the
      // first one moves its start away from the second's.
      if (secondStart) {
        const firstLeadS = segments[0].start - SILENCE_S
        const secondLeadS = secondStart.start - secondUtteranceS
        t.ok(
          Math.abs(firstLeadS - secondLeadS) <= 1,
          `both utterances start the same way into their audio (first +${firstLeadS.toFixed(2)} s, second +${secondLeadS.toFixed(2)} s)`
        )
      }
      for (let i = 1; i < segments.length; i++) {
        t.ok(
          segments[i].id > segments[i - 1].id,
          `segment ids keep increasing (${segments[i - 1].id} -> ${segments[i].id})`
        )
        t.ok(
          segments[i].start >= segments[i - 1].start,
          `segment times do not restart (${segments[i - 1].start} -> ${segments[i].start})`
        )
      }
    } catch (err) {
      console.error('Session timeline test failed:', err) // eslint-disable-line
      t.fail(err.message)
    } finally {
      if (model) await model.destroy()
    }
  }
)
