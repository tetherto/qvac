import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { FastifyInstance } from 'fastify'
import { useModelServer } from '../helpers/server.js'

const STT_RATE = 16000

const CONFIG = {
  serve: {
    models: {
      'test-tts': {
        model: 'TTS_EN_SUPERTONIC_Q4_0',
        type: 'tts',
        preload: true,
        config: { ttsEngine: 'supertonic', language: 'en', voice: 'F1', ttsNumInferenceSteps: 5 }
      },
      'test-whisper-stream': {
        model: 'WHISPER_EN_TINY_Q8_0',
        preload: true,
        config: { vadModelSrc: 'VAD_SILERO_5_1_2', language: 'en' }
      }
    }
  }
}

interface Session {
  events: Array<Record<string, unknown>>
  binary: Buffer[]
  close: number
}

async function converse(
  app: FastifyInstance,
  path: string,
  send: (ws: Awaited<ReturnType<FastifyInstance['injectWS']>>) => void
): Promise<Session> {
  const events: Array<Record<string, unknown>> = []
  const binary: Buffer[] = []
  let closed: (code: number) => void = () => {}
  const close = new Promise<number>((resolve) => (closed = resolve))
  const ws = await app.injectWS(
    path,
    { headers: { host: '127.0.0.1' } },
    {
      onInit(socket) {
        socket.on('message', (data: Buffer, isBinary: boolean) => {
          if (isBinary) binary.push(data)
          else events.push(JSON.parse(data.toString()) as Record<string, unknown>)
        })
        socket.on('close', (code: number) => closed(code))
      }
    }
  )
  send(ws)
  return { events, binary, close: await close }
}

// Linear resampling of s16le mono; enough fidelity for whisper to read it back.
function resample(pcm: Buffer, from: number, to: number): Buffer {
  const input = pcm.length / 2
  const output = Math.floor((input * to) / from)
  const out = Buffer.alloc(output * 2)
  for (let i = 0; i < output; i++) {
    const position = (i * from) / to
    const left = Math.floor(position)
    const right = Math.min(left + 1, input - 1)
    const weight = position - left
    const sample = pcm.readInt16LE(left * 2) * (1 - weight) + pcm.readInt16LE(right * 2) * weight
    out.writeInt16LE(Math.round(sample), i * 2)
  }
  return out
}

describe('audio stream sockets (local models)', () => {
  const server = useModelServer(CONFIG)

  it('speaks text in over the speech socket and hears it back over the transcription socket', async () => {
    const speech = await converse(server(), '/qvac/v1/audio/speech/stream?model=test-tts', (ws) => {
      ws.send(JSON.stringify({ type: 'input_text.delta', delta: 'Hello from ' }))
      ws.send(JSON.stringify({ type: 'input_text.delta', delta: 'QVAC.' }))
      ws.send(JSON.stringify({ type: 'input_text.done' }))
    })
    assert.equal(speech.close, 1000, JSON.stringify(speech.events))
    const format = speech.events[0] as { type: string; sample_rate: number }
    assert.equal(format.type, 'speech.audio.format')
    assert.equal(speech.events.at(-1)?.['type'], 'speech.audio.done')
    const pcm = Buffer.concat(speech.binary)
    assert.ok(pcm.length > 0 && pcm.length % 2 === 0, `expected 16-bit PCM, got ${pcm.length}`)

    // Trailing silence lets the VAD close the last segment.
    const audio = Buffer.concat([
      resample(pcm, format.sample_rate, STT_RATE),
      Buffer.alloc(STT_RATE * 2)
    ])
    const transcript = await converse(
      server(),
      '/qvac/v1/audio/transcriptions/stream?model=test-whisper-stream',
      (ws) => {
        const chunk = STT_RATE / 10
        for (let offset = 0; offset < audio.length; offset += chunk * 2) {
          ws.send(audio.subarray(offset, offset + chunk * 2))
        }
        ws.send(JSON.stringify({ type: 'input_audio.done' }))
      }
    )
    assert.equal(transcript.close, 1000, JSON.stringify(transcript.events))
    const done = transcript.events.at(-1) as { type: string; text: string }
    assert.equal(done.type, 'transcript.text.done')
    assert.match(done.text, /hello/i)
  })
})
