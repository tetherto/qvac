import test from 'brittle'
import Buffer from 'bare-buffer'
import env from 'bare-env'
import fs from 'bare-fs'
import http from 'bare-http1'
import os from 'bare-os'
import path from 'bare-path'
import { z } from 'zod'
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
import { REQUEST_FILE_PATH_RULES, requestFilePaths } from '@/runtime/request-file-paths'
import { assertRuntimePermission, assertSessionGrant } from '@/runtime/session-grants'
import { OWNER_SESSION_ID } from '@/runtime/session-id'
import { clearSessions, closeSession, openSession } from '@/runtime/session-registry'
import {
  CapabilityNotGrantedError as CapabilityNotGranted,
  SessionNotOpenError as SessionNotOpen
} from '@/errors'
import { requestSchema, type Request } from '@/schemas'
import { useTempHome } from './fixtures/app-home'

// What a session with a grant can make the runtime fetch, open on another host
// or delete.

type Teardown = { teardown(fn: () => void | Promise<void>): void }
type JsonSchema = Record<string, unknown>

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

const UNC = '\\\\host\\share\\input.wav'
const media = { type: 'filePath', value: UNC }
const history = [{ role: 'user', content: [{ type: 'media', path: UNC }] }]
const NETWORK_PATH_REQUESTS: Array<[string, Record<string, unknown>]> = [
  ['completion/completionStream', { type: 'completionStream', history }],
  ['completion/completionStream', { type: 'completionOrchestrate', history }],
  ['completion/batchCompletionStream', { type: 'batchCompletionStream', prompts: [{ history }] }],
  ['transcription/transcribe', { type: 'transcribe', audioChunk: media }],
  ['text-to-speech/textToSpeech', { type: 'textToSpeech', referenceAudioSrc: UNC }],
  ['text-to-speech/textToSpeech', { type: 'textToSpeech', referenceAudioSrc: { src: UNC } }],
  ['runtime/vectorIndex', { type: 'vectorIndex', operation: 'write', path: UNC }]
]

test('a network path needs the download permission on Windows', async function (t) {
  setup(t)
  for (const [index, [permission, fields]] of NETWORK_PATH_REQUESTS.entries()) {
    const label = `${String(fields['type'])} ${index}`
    // The registry has no plugin for most of these, so the session is not
    // opened through dispatch, which would refuse the grant.
    openSession(`no-${index}`, undefined, [permission])
    openSession(`yes-${index}`, undefined, [permission, DOWNLOAD])
    openSession(`free-${index}`)
    const check = (sessionId: string | undefined, platform: string) => () =>
      assertSessionGrant({ ...fields, sessionId } as unknown as Request, platform)

    t.is((await refusalOf(check(`no-${index}`, 'win32')))?.required, DOWNLOAD, label)
    t.absent(await refusalOf(check(`no-${index}`, 'linux')), `${label}: local elsewhere`)
    t.absent(await refusalOf(check(`yes-${index}`, 'win32')), `${label}: permitted`)
    t.absent(await refusalOf(check(`free-${index}`, 'win32')), `${label}: no grant`)
    t.absent(await refusalOf(check(undefined, 'win32')), `${label}: owner`)
  }
})

test('a network path inside plugin invoke params is refused on Windows', async function (t) {
  setup(t)
  addSpeechModel()
  await open('s', SPEECH)
  const invoke = {
    type: 'pluginInvokeStream',
    modelId: MODEL,
    handler: 'textToSpeech',
    params: { referenceAudioSrc: UNC },
    sessionId: 's'
  } as unknown as Request
  t.is((await refusalOf(() => assertSessionGrant(invoke, 'win32')))?.required, DOWNLOAD)
})

test('inline base64 that starts like a network path is not read as one', function (t) {
  const audioChunk = { type: 'base64', value: '//uQZAAAAAAA' }
  t.alike(requestFilePaths({ type: 'transcribe', audioChunk } as unknown as Request), [])
})

// Every place in a request schema that holds a file path, as a request that has
// only that field set.
const PATH_FIELD = /(path|dir|src|lora|file|url)$/i
// These name an entry of the model registry or a data URL, not a file.
const NOT_A_FILE = new Set(['registryPath', 'files'])

function resolveRef(node: JsonSchema, root: JsonSchema): JsonSchema {
  const ref = node['$ref']
  if (typeof ref !== 'string') return node
  const name = ref.split('/').pop()!
  return (root['$defs'] as Record<string, JsonSchema>)[name]!
}

function pathSamples(
  schema: JsonSchema,
  root: JsonSchema,
  name = '',
  depth = 0
): Array<{ at: string; sample: unknown }> {
  const node = resolveRef(schema, root)
  if (depth > 12) return []
  const variants = [...((node['anyOf'] ?? node['oneOf'] ?? []) as JsonSchema[])]
  const found = variants.flatMap((variant) => pathSamples(variant, root, name, depth + 1))
  if (node['type'] === 'string' && node['const'] === undefined && !node['enum']) {
    if (PATH_FIELD.test(name)) found.push({ at: '', sample: UNC })
  }
  if (node['type'] === 'array' && node['items'] && !Array.isArray(node['items'])) {
    for (const inner of pathSamples(node['items'] as JsonSchema, root, name, depth + 1)) {
      found.push({ at: `[]${inner.at}`, sample: [inner.sample] })
    }
  }
  const properties = (node['properties'] ?? {}) as Record<string, JsonSchema>
  const kind = properties['type']?.['const']
  for (const [key, value] of Object.entries(properties)) {
    if (NOT_A_FILE.has(key)) continue
    const inside =
      kind === 'filePath' && key === 'value'
        ? [{ at: '', sample: UNC }]
        : pathSamples(value, root, key, depth + 1)
    for (const inner of inside) {
      found.push({
        at: `.${key}${inner.at}`,
        sample: { ...(kind !== undefined && { type: kind }), [key]: inner.sample }
      })
    }
  }
  return found
}

test('every file path a request schema declares is read by its rule', function (t) {
  const root = z.toJSONSchema(requestSchema, { io: 'input', unrepresentable: 'any' }) as JsonSchema
  const requests = (root['anyOf'] as JsonSchema[]).flatMap(function flatten(node): JsonSchema[] {
    const resolved = resolveRef(node, root)
    const variants = (resolved['anyOf'] ?? resolved['oneOf']) as JsonSchema[] | undefined
    return variants ? variants.flatMap(flatten) : [resolved]
  })
  const covered = new Set<string>()
  for (const request of requests) {
    const properties = request['properties'] as Record<string, JsonSchema>
    const type = properties['type']!['const'] as Request['type']
    const rule = REQUEST_FILE_PATH_RULES[type]
    if (rule === 'ownPermission') continue
    for (const { at, sample } of pathSamples(request, root)) {
      // An owner-only request never reaches the check from a session.
      if (['deleteCache', 'cleanupStorage', 'startRpcServer'].includes(type)) continue
      const read = requestFilePaths({ ...(sample as object), type } as unknown as Request)
      t.alike(read, [UNC], `${type}${at}`)
      covered.add(type)
    }
  }
  const readers = Object.entries(REQUEST_FILE_PATH_RULES)
    .filter(([, rule]) => typeof rule === 'function')
    .map(([type]) => type)
  t.alike([...covered].sort(), readers.sort(), 'the scan reaches every type that names a file')
})
