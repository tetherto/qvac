import test from 'brittle'
import Buffer from 'bare-buffer'
import env from 'bare-env'
import fs from 'bare-fs'
import http from 'bare-http1'
import os from 'bare-os'
import path from 'bare-path'
import { close, duplex, send, stream } from '@/dispatch'
import { clearPlugins, registerPlugin } from '@/plugins'
import { ttsPlugin } from '@/plugins/builtin/tts-ggml/plugin'
import {
  addModelLease,
  clearRegistry,
  getModelEntry,
  registerModel,
  type AnyModel
} from '@/runtime/model-registry'
import { assertRuntimePermission } from '@/runtime/session-grants'
import { OWNER_SESSION_ID } from '@/runtime/session-id'
import { clearSessions, closeSession } from '@/runtime/session-registry'
import {
  CapabilityNotGrantedError as CapabilityNotGranted,
  SessionNotOpenError as SessionNotOpen
} from '@/errors'
import type { Request } from '@/schemas'
import { useTempHome } from './fixtures/app-home'

// What a session with a grant can make the runtime fetch or delete.

type Teardown = { teardown(fn: () => void | Promise<void>): void }

// The engine reads HOME each time it starts, and these tests delete files.
env['HOME'] = path.join(os.tmpdir(), `qvac-inference-session-file-access-test-${os.pid()}`)

const SessionNotOpenError = SessionNotOpen as unknown as new () => Error
const SPEECH = ['text-to-speech/textToSpeech', 'text-to-speech/textToSpeechStream']
const DOWNLOAD = 'runtime/downloadAsset'
const DELETE = 'runtime/deleteModelFiles'
const MODEL = 'speech-model'

function setup(t: Teardown): string {
  const suiteHome = env['HOME']
  const home = useTempHome(t)
  env['HOME'] = home
  clearPlugins()
  clearRegistry()
  clearSessions()
  registerPlugin(ttsPlugin)
  t.teardown(async () => {
    clearSessions()
    clearRegistry()
    await close()
    clearPlugins()
    env['HOME'] = suiteHome
  })
  return home
}

function addSpeechModel(): unknown[] {
  const runs: unknown[] = []
  const response = {
    stats: { totalSamples: 2 },
    async *iterate() {
      yield { outputArray: new Int16Array([1, 2]), sampleRate: 24000 }
    }
  }
  const run = (...args: unknown[]) => {
    runs.push(args)
    return Promise.resolve(response)
  }
  registerModel(MODEL, {
    model: {
      load: async () => {},
      unload: async () => {},
      cancel: async () => {},
      getEngineType: () => 'qwen3-tts',
      run,
      runStream: run,
      runStreaming: run
    } as unknown as AnyModel,
    path: '/tmp/speech.gguf',
    config: { ttsEngine: 'qwen3-tts' },
    modelType: 'tts-ggml'
  })
  addModelLease(MODEL, OWNER_SESSION_ID)
  return runs
}

async function open(sessionId: string, grant?: string[]): Promise<void> {
  await send({ type: 'openSession', sessionId, ...(grant && { grant }) } as Request)
}

async function startServer(t: Teardown) {
  const requests: string[] = []
  const body = Buffer.from('RIFF')
  const server = http.createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`)
    res.setHeader('Content-Length', String(body.byteLength))
    res.end(req.method === 'HEAD' ? undefined : body)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  t.teardown(() => new Promise<void>((resolve) => server.close(() => resolve())))
  return { url: `http://127.0.0.1:${server.address()!.port}/voice.wav`, requests }
}

function speech(referenceAudioSrc: unknown, sessionId?: string): Request {
  return {
    type: 'textToSpeech',
    modelId: MODEL,
    inputType: 'text',
    text: 'Hello.',
    stream: false,
    referenceAudioSrc,
    ...(sessionId !== undefined && { sessionId })
  } as unknown as Request
}

async function drain(responses: AsyncIterable<unknown>): Promise<void> {
  for await (const _ of responses) {
    // Only the outcome matters.
  }
}

async function refusalOf(work: () => unknown): Promise<CapabilityNotGranted | undefined> {
  try {
    await work()
  } catch (error) {
    if (error instanceof CapabilityNotGranted) return error
    throw error
  }
  return undefined
}

test('speech from a session without the download permission fetches no remote recording', async function (t) {
  setup(t)
  const runs = addSpeechModel()
  const server = await startServer(t)
  await open('s', SPEECH)

  for (const src of [
    server.url,
    { src: server.url },
    `pear://${'a'.repeat(64)}/voice.wav`,
    'registry://hf/voices/voice.wav'
  ]) {
    const error = await refusalOf(() => drain(stream(speech(src, 's'))))
    t.is(error?.required, DOWNLOAD, JSON.stringify(src))
    t.is(error?.operation, 'textToSpeech')
  }

  const session = await duplex({
    type: 'textToSpeechStream',
    modelId: MODEL,
    inputType: 'text',
    referenceAudioSrc: server.url,
    sessionId: 's'
  } as unknown as Request)
  session.requestStream.end()
  let output = ''
  for await (const chunk of session.responseStream) output += chunk.toString()
  t.ok(output.includes(DOWNLOAD), 'the duplex call ends with the refusal')

  t.alike(server.requests, [], 'nothing reached the server')
  t.is(runs.length, 0, 'nothing was synthesized')
})

test('a plugin invoke cannot fetch a recording by naming another session', async function (t) {
  setup(t)
  const runs = addSpeechModel()
  const server = await startServer(t)
  await open('s', SPEECH)
  await open('free')

  const error = await refusalOf(() =>
    drain(
      stream({
        type: 'pluginInvokeStream',
        modelId: MODEL,
        handler: 'textToSpeech',
        params: speech(server.url, 'free'),
        sessionId: 's'
      } as unknown as Request)
    )
  )
  t.is(error?.required, DOWNLOAD)
  t.alike(server.requests, [])
  t.is(runs.length, 0)
})

test('a recording the owner already downloaded is refused too', async function (t) {
  setup(t)
  addSpeechModel()
  const server = await startServer(t)
  await drain(stream(speech(server.url)))
  const before = server.requests.length
  t.ok(before > 0, "the owner's call downloads the recording")

  await open('s', SPEECH)
  const error = await refusalOf(() => drain(stream(speech(server.url, 's'))))
  t.is(error?.required, DOWNLOAD)
  t.is(server.requests.length, before, 'the cached file is not checked against its server')
})

test('a remote recording is fetched with the download permission or without a grant', async function (t) {
  setup(t)
  const runs = addSpeechModel()
  const server = await startServer(t)
  await open('granted', [...SPEECH, DOWNLOAD])
  await open('free')
  await drain(stream(speech(`${server.url}?granted`, 'granted')))
  await drain(stream(speech(`${server.url}?free`, 'free')))
  t.is(runs.length, 2)
  t.ok(server.requests.some((request) => request.endsWith('?granted')))
  t.ok(server.requests.some((request) => request.endsWith('?free')))
})

test('a local recording needs no download permission', async function (t) {
  const home = setup(t)
  const runs = addSpeechModel()
  const recording = path.join(home, 'voice.wav')
  fs.writeFileSync(recording, 'RIFF')
  await open('s', SPEECH)
  await drain(stream(speech(recording, 's')))
  t.is(runs.length, 1)
})

test('a closing session is still held to its grant', async function (t) {
  setup(t)
  await open('s', SPEECH)
  closeSession('s')
  t.is(
    (await refusalOf(() => assertRuntimePermission('s', 'downloadAsset', 'textToSpeech')))
      ?.required,
    DOWNLOAD
  )
  await t.exception(
    async () => assertRuntimePermission('unknown', 'downloadAsset', 'textToSpeech'),
    SessionNotOpenError
  )
})

function addFileModel(home: string, modelId: string, sessionId: string): string {
  const file = path.join(home, `${modelId}.bin`)
  fs.writeFileSync(file, 'weights')
  registerModel(
    modelId,
    {
      model: { load: async () => {}, unload: async () => {} } as unknown as AnyModel,
      path: file,
      config: {},
      modelType: 'tts-ggml'
    },
    sessionId
  )
  return file
}

function unload(modelId: string, clearStorage: boolean, sessionId?: string): Request {
  return {
    type: 'unloadModel',
    modelId,
    clearStorage,
    ...(sessionId !== undefined && { sessionId })
  } as Request
}

test('clearStorage without the permission is refused before anything is released', async function (t) {
  const home = setup(t)
  await open('s', ['runtime/loadModel', DOWNLOAD])
  const file = addFileModel(home, 'm', 's')

  const error = await refusalOf(() => send(unload('m', true, 's')))
  t.is(error?.required, DELETE)
  t.is(error?.operation, 'unloadModel')
  t.ok(fs.existsSync(file), 'the file stays')
  t.ok(getModelEntry('m')?.leases.has('s'), 'the session keeps its lease')

  const reply = await send(unload('m', false, 's'))
  t.is((reply as { unloaded?: boolean }).unloaded, true, 'a plain unload needs no permission')
  t.ok(fs.existsSync(file))
})

test('clearStorage deletes for the permission, the owner and a session without a grant', async function (t) {
  const home = setup(t)
  await open('granted', [DELETE])
  await open('free')
  for (const sessionId of ['granted', 'free', undefined]) {
    const modelId = `m-${sessionId ?? 'owner'}`
    const file = addFileModel(home, modelId, sessionId ?? OWNER_SESSION_ID)
    await send(unload(modelId, true, sessionId))
    t.absent(fs.existsSync(file), modelId)
  }
})
