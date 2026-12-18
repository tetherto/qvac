'use strict'

const fs = require('bare-fs')
const path = require('bare-path')
const process = require('bare-process')
const { spawn } = require('bare-subprocess')
const test = require('brittle')

const { env } = process
const addonPath = env.QVAC_ASR_CONVERSATION_ADDON
if (!addonPath) {
  throw new Error('Set QVAC_ASR_CONVERSATION_ADDON to the conversation-enabled .bare file')
}

require('@qvac/fabric')
const {
  runConversationTurn,
  openLiveConversation,
  pollLiveConversation,
  respondLiveConversationTool,
  stopLiveConversation,
  testLiveConversationInterruption,
  testLiveConversationFinished,
  testLiveConversationPendingTools
} = require.addon(addonPath)

const sampleRate = 16000
const modelPaths = {
  asrModelPath: env.QVAC_ASR_CONVERSATION_ASR,
  llmModelPath: env.QVAC_ASR_CONVERSATION_LLM,
  ttsModelPath: env.QVAC_ASR_CONVERSATION_TTS
}
const expectVulkan = env.QVAC_ASR_CONVERSATION_EXPECT_VULKAN === '1'

test('conversation validates input before loading models', (t) => {
  t.exception(() => runConversationTurn(), /conversation options/)
  t.exception(() => runConversationTurn({ pcm: new Uint8Array(1) }), /float32array/)
  t.exception(() => runConversationTurn({ pcm: new Float32Array(0) }), /utterance limit/)
  t.exception(
    () => runConversationTurn({ pcm: new Float32Array(sampleRate * 30 + 1) }),
    /utterance limit/
  )
  t.exception(() => runConversationTurn({ pcm: Float32Array.of(NaN) }), /finite samples/)
  t.exception(
    () => runConversationTurn({ pcm: new Float32Array(new SharedArrayBuffer(4)) }),
    /cannot use a SharedArrayBuffer/
  )
  t.exception(
    () => runConversationTurn({ pcm: new Float32Array(1), asrModelPath: '' }),
    /asrModelPath/
  )
})

function requestWithMissingModels() {
  const missingPath = `${addonPath}.missing.gguf`
  return {
    asrModelPath: missingPath,
    llmModelPath: missingPath,
    ttsModelPath: missingPath,
    pcm: new Float32Array(1)
  }
}

test('live conversation rejects invalid recording paths', (t) => {
  const request = requestWithMissingModels()
  const captureOutputPath = `${addonPath}.wav`
  t.exception(
    () =>
      openLiveConversation({ ...request, captureOutputPath, replyOutputPath: captureOutputPath }),
    /distinct output paths/
  )
  t.exception(
    () => openLiveConversation({ ...request, captureOutputPath: 'invalid\0path.wav' }),
    /valid output paths/
  )
})

test('live conversation rejects aliases for the same recording file', (t) => {
  const request = requestWithMissingModels()
  const captureOutputPath = `${addonPath}.wav`
  const aliases = [
    path.relative(process.cwd(), captureOutputPath),
    `${path.dirname(captureOutputPath)}/./${path.basename(captureOutputPath)}`
  ]
  for (const replyOutputPath of aliases) {
    t.exception(
      () => openLiveConversation({ ...request, captureOutputPath, replyOutputPath }),
      /distinct output paths/
    )
  }
  const directory = fs.mkdtempSync(path.join(path.dirname(addonPath), 'recording-alias-'))
  try {
    const capture = path.join(directory, 'capture.wav')
    const reply = path.join(directory, 'reply.wav')
    fs.writeFileSync(capture, 'existing file')
    fs.linkSync(capture, reply)
    t.exception(
      () =>
        openLiveConversation({ ...request, captureOutputPath: capture, replyOutputPath: reply }),
      /distinct output paths/
    )
    t.is(fs.readFileSync(capture, 'utf8'), 'existing file')
  } finally {
    fs.rmSync(directory, { recursive: true })
  }
})

test('recorded and live conversation reject invalid LLM GPU layer counts', (t) => {
  for (const llmGpuLayers of [-1, 0.5, Infinity, Number.MAX_SAFE_INTEGER]) {
    const request = { ...requestWithMissingModels(), llmGpuLayers }
    t.exception(() => runConversationTurn(request), /llmGpuLayers must be a non-negative integer/)
    t.exception(() => openLiveConversation(request), /llmGpuLayers must be a non-negative integer/)
  }
  const incompatible = { ...requestWithMissingModels(), useGpu: true, llmGpuLayers: 0 }
  t.exception(() => runConversationTurn(incompatible), /useGpu requires a positive llmGpuLayers/)
  t.exception(() => openLiveConversation(incompatible), /useGpu requires a positive llmGpuLayers/)
})

test(
  'conversation reports model load failure asynchronously',
  { skip: expectVulkan, timeout: 60_000 },
  async (t) => {
    await t.exception(runConversationTurn(requestWithMissingModels()), /failed to load GGUF/)
  }
)

test(
  'recorded conversation allows only one pending model load',
  { skip: expectVulkan },
  async (t) => {
    const request = requestWithMissingModels()
    const first = runConversationTurn(request)
    t.exception(() => runConversationTurn(request), /already running/)
    await t.exception(first, /failed to load GGUF/)
    await t.exception(runConversationTurn(request), /failed to load GGUF/, 'releases the slot')
  }
)

test('conversation rejects Windows Vulkan before inference', { skip: !expectVulkan }, async (t) => {
  await t.exception(
    runConversationTurn(requestWithMissingModels()),
    /requires Fabric without Vulkan/
  )
})

const inputPath = env.QVAC_ASR_CONVERSATION_PCM
const fixtures = inputPath && Object.values(modelPaths).every(Boolean)
const fixtureOptions = { skip: !fixtures || expectVulkan, timeout: 120_000 }

async function collectLiveEvents(session, onEvent = () => {}, timeout = 10_000) {
  const deadline = Date.now() + timeout
  const collected = []
  try {
    while (Date.now() < deadline) {
      const { events, done } = pollLiveConversation(session)
      for (const line of events) {
        const event = JSON.parse(line)
        collected.push(event)
        onEvent(event)
      }
      if (done) return collected
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    throw new Error('Live conversation did not finish in time')
  } finally {
    stopLiveConversation(session)
  }
}

// Stop only signals the worker; the session slot is free once poll reports done.
async function stopAndWaitForDone(session, timeout = 3000) {
  stopLiveConversation(session)
  const deadline = Date.now() + timeout
  while (!pollLiveConversation(session).done) {
    if (Date.now() >= deadline) throw new Error('Live conversation did not finish in time')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

test('conversation validates model settings before loading models', (t) => {
  const budget = /llmMaxTokens must be less than llmContextTokens/
  const invalid = [
    [{ llmTemperature: -1 }, /llmTemperature is out of range/],
    [{ llmTopP: 0 }, /llmTopP is out of range/],
    [{ llmTopP: 1e-50 }, /llmTopP is out of range/],
    [{ llmTopP: 1.5 }, /llmTopP is out of range/],
    [{ llmTopK: 0 }, /llmTopK is out of range/],
    [{ llmTopK: 2.5 }, /llmTopK must be an integer/],
    [{ llmRepeatPenalty: 0.5 }, /llmRepeatPenalty is out of range/],
    [{ llmRepeatPenalty: 2.5 }, /llmRepeatPenalty is out of range/],
    [{ llmMaxTokens: 0 }, /llmMaxTokens is out of range/],
    [{ llmContextTokens: 127, llmMaxTokens: 64 }, /llmContextTokens is out of range/],
    [{ llmContextTokens: 512, llmMaxTokens: 512 }, budget],
    [{ llmContextTokens: 512 }, /llmMaxTokens must be less than llmContextTokens \(512\)/],
    [{ llmMaxTokens: 4096 }, /llmMaxTokens must be less than llmContextTokens \(4096\)/],
    [{ llmReasoning: true, llmMaxTokens: 4016 }, /With llmReasoning, llmMaxTokens plus 80/],
    [{ llmSeed: NaN }, /llmSeed is out of range/],
    [{ systemPrompt: 'a\0b' }, /systemPrompt must not contain NUL/]
  ]
  for (const [settings, error] of invalid) {
    const request = { ...requestWithMissingModels(), ...settings }
    t.exception(() => runConversationTurn(request), error)
    t.exception(() => openLiveConversation(request), error)
  }
})

test('conversation accepts model settings at Fabric limits', { skip: expectVulkan }, async (t) => {
  const accepted = [
    { llmTopP: 1, llmTopK: 1, llmRepeatPenalty: 1 },
    { llmRepeatPenalty: 2 },
    { llmContextTokens: 128, llmMaxTokens: 127 },
    { llmReasoning: true, llmMaxTokens: 4015 }
  ]
  for (const settings of accepted) {
    // Reaching the model load shows the binding accepted the settings.
    await t.exception(
      runConversationTurn({ ...requestWithMissingModels(), ...settings }),
      /failed to load GGUF/
    )
  }
})

test('live conversation validates tools, AmphionLive and interruption gates', (t) => {
  const request = requestWithMissingModels()
  const tools = (count) => Array.from({ length: count }, (_, index) => ({ name: `tool_${index}` }))
  const invalid = [
    [{ tools: ['get_weather'] }, /tool must be an object/],
    [{ tools: [{ description: 'no name' }] }, /tool needs a name/],
    [{ tools: tools(17) }, /at most 16 tools/],
    [{ tools: [{ name: 'get weather' }] }, /at most 64 letters, digits/],
    [{ tools: [{ name: 'a'.repeat(65) }] }, /at most 64 letters, digits/],
    [{ tools: [{ name: 'lookup' }, { name: 'lookup' }] }, /names must be unique/],
    [{ tools: [{ name: 'a', description: 'x'.repeat(32 * 1024) }] }, /limited to 32 KiB together/],
    [{ amphionLiveYieldModelPath: 'yield.gguf' }, /AmphionLive needs both/],
    [
      { amphionLiveEncoderModelPath: '', amphionLiveYieldModelPath: 'yield.gguf' },
      /AmphionLive needs both/
    ],
    [{ amphionLiveYieldThreshold: 0 }, /amphionLiveYieldThreshold is out of range/],
    [{ amphionLiveYieldThreshold: 1 }, /amphionLiveYieldThreshold is out of range/],
    [{ amphionLiveYieldThreshold: 0.99999999 }, /amphionLiveYieldThreshold is out of range/],
    [{ amphionLiveYieldThreshold: 2 }, /amphionLiveYieldThreshold is out of range/],
    [{ playbackBargeInMs: -1 }, /playbackBargeInMs is out of range/],
    [{ playbackBargeInMs: 5001 }, /playbackBargeInMs is out of range/],
    [{ interruptionSpeechMs: 0 }, /interruptionSpeechMs is out of range/],
    [{ speechVadThreshold: 0 }, /speechVadThreshold is out of range/],
    [{ speechVadThreshold: 1 }, /speechVadThreshold is out of range/],
    [{ speechVadThreshold: 1.5 }, /speechVadThreshold is out of range/]
  ]
  for (const [settings, error] of invalid) {
    t.exception(() => openLiveConversation({ ...request, ...settings }), error)
  }
})

test(
  'live conversation accepts tools and interruption gates at Fabric limits',
  { skip: expectVulkan },
  async (t) => {
    const parameters = '{"type":"object","properties":{}}'
    const tools = Array.from({ length: 16 }, (_, index) => ({
      name: index === 0 ? 'a'.repeat(64) : `tool_${index}`,
      parameters
    }))
    const used = tools.reduce((sum, tool) => sum + tool.name.length + parameters.length, 0)
    tools[0].description = 'x'.repeat(32 * 1024 - used)
    const session = openLiveConversation({
      ...requestWithMissingModels(),
      tools,
      amphionLiveYieldThreshold: 0.999,
      playbackBargeInMs: 5000,
      interruptionSpeechMs: 1,
      speechVadThreshold: 0.001,
      llmContextTokens: 128,
      llmMaxTokens: 127
    })
    // Reaching the model load shows the binding accepted the settings.
    const events = await collectLiveEvents(session)
    t.ok(events.some((event) => /failed to load GGUF/.test(event.message)))
  }
)

test('live conversation validates device indices and handles', (t) => {
  t.exception(
    () => openLiveConversation({ ...requestWithMissingModels(), captureDevice: 0.5 }),
    /captureDevice must be a device index/
  )
  t.exception(() => pollLiveConversation({}), /live conversation handle/)
  t.exception(() => stopLiveConversation({}), /live conversation handle/)
  t.exception(() => respondLiveConversationTool({}, '1', '{}'), /live conversation handle/)
  t.exception(() => respondLiveConversationTool('1', '{}'), /a tool call id and a result/)
})

test('live conversation emits startup failure and closes', { skip: expectVulkan }, async (t) => {
  const session = openLiveConversation({
    ...requestWithMissingModels(),
    captureOutputPath: `${addonPath}.capture.wav`,
    replyOutputPath: `${addonPath}.reply.wav`
  })
  const events = await collectLiveEvents(session)
  t.alike(
    events.map((event) => event.state),
    ['loading', 'error', 'stopped']
  )
  t.ok(/failed to load GGUF/.test(events[1].message))
  t.alike(pollLiveConversation(session), { events: [], done: true })
})

test(
  'live conversation rejects a concurrent open until native cleanup completes',
  { skip: !testLiveConversationFinished || expectVulkan },
  async (t) => {
    const options = requestWithMissingModels()
    const session = openLiveConversation({ ...options, testDelayModelLoad: true })
    t.exception(() => openLiveConversation(options), /already open/)

    let loading = false
    await collectLiveEvents(session, (event) => {
      if (event.state !== 'loading') return
      loading = true
      stopLiveConversation(session)
      t.exception(
        () => openLiveConversation(options),
        /already open/,
        'still reserved during cleanup'
      )
    })
    t.ok(loading, 'first caller reached model loading')

    const reopened = openLiveConversation(options)
    const events = await collectLiveEvents(reopened)
    t.ok(events.some((event) => /failed to load GGUF/.test(event.message)))
  }
)

test(
  'live event overflow cancels the worker and completes',
  { skip: !testLiveConversationFinished },
  async (t) => {
    const session = openLiveConversation({
      ...requestWithMissingModels(),
      testOverflowEvents: true
    })
    const deadline = Date.now() + 3000
    try {
      while (!testLiveConversationFinished(session) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      t.ok(testLiveConversationFinished(session), 'worker finished after observing cancellation')
      const { events, done } = pollLiveConversation(session)
      t.is(done, true)
      t.alike(events.map(JSON.parse), [
        { type: 'state', state: 'error', message: 'The live conversation event queue overflowed.' }
      ])
    } finally {
      stopLiveConversation(session)
    }
  }
)

test(
  'live conversation routes a tool call through the host and back',
  { skip: !testLiveConversationFinished },
  async (t) => {
    const session = openLiveConversation({
      ...requestWithMissingModels(),
      testWaitForStop: true,
      testToolCall: true
    })
    try {
      t.exception(
        () => respondLiveConversationTool(session, '1', 'x'.repeat(24 * 1024 + 1)),
        /limited to 24 KiB/
      )
      let call
      const deadline = Date.now() + 3000
      const notices = []
      while (notices.length === 0 && Date.now() < deadline) {
        for (const line of pollLiveConversation(session).events) {
          const event = JSON.parse(line)
          if (event.type === 'tool_call') {
            call = event
            t.is(respondLiveConversationTool(session, 'unknown', '{}'), false)
            t.is(respondLiveConversationTool(session, event.id, '{"weather":"sunny"}'), true)
            t.is(
              respondLiveConversationTool(session, event.id, '{}'),
              false,
              'a call is answered once'
            )
          } else if (event.type === 'notice') {
            notices.push(event.message)
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      t.alike(call && { name: call.name, arguments: JSON.parse(call.arguments) }, {
        name: 'test_tool',
        arguments: { city: 'Paris' }
      })
      t.alike(notices, ['result: {"weather":"sunny"}'])
    } finally {
      await stopAndWaitForDone(session)
    }
  }
)

test(
  'a tool call that ends before the host polls it is not delivered',
  { skip: !testLiveConversationPendingTools },
  async (t) => {
    const session = openLiveConversation({
      ...requestWithMissingModels(),
      testWaitForStop: true,
      testToolCall: true
    })
    try {
      const deadline = Date.now() + 3000
      while (testLiveConversationPendingTools(session) === 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      t.is(testLiveConversationPendingTools(session), 1, 'the call waits for the host')
      stopLiveConversation(session)
      t.is(respondLiveConversationTool(session, '1', '{}'), false, 'a reply after stop is refused')
      const events = await collectLiveEvents(session)
      t.absent(
        events.find((event) => event.type === 'tool_call'),
        'the ended call is not delivered'
      )
      t.ok(
        events.some(
          (event) =>
            event.type === 'notice' && event.message === 'failed: The tool call did not complete'
        )
      )
      t.is(events.at(-1).state, 'stopped')
    } finally {
      await stopAndWaitForDone(session)
    }
  }
)

test(
  'stopping a live conversation ends a pending tool call',
  { skip: !testLiveConversationFinished },
  async (t) => {
    const session = openLiveConversation({
      ...requestWithMissingModels(),
      testWaitForStop: true,
      testToolCall: true
    })
    let stopped = false
    const events = await collectLiveEvents(session, (event) => {
      if (event.type === 'tool_call' && !stopped) {
        stopped = true
        stopLiveConversation(session)
      }
    })
    t.ok(stopped, 'the tool call was published')
    t.ok(
      events.some((event) => event.type === 'notice' && /^failed: /.test(event.message)),
      'the pending call failed instead of waiting forever'
    )
    t.is(events.at(-1).state, 'stopped')
  }
)

test(
  'Bare exits with a retained idle live session',
  { skip: !testLiveConversationFinished },
  async (t) => {
    const result = await runBare(
      [path.join(__dirname, 'fixtures', 'conversation-shutdown-probe.js')],
      { timeout: 5000 }
    )
    t.is(result.status, 0, result.stderr || 'Bare exited')
    t.ok(result.stdout.includes('Retaining the idle session while exiting'))
  }
)

test(
  'dropping a live session during model loading leaves JS timers responsive',
  { skip: !testLiveConversationInterruption },
  async (t) => {
    const result = await runBare(
      ['--expose-gc', path.join(__dirname, 'fixtures', 'conversation-finalizer-probe.js')],
      { timeout: 10_000 }
    )
    t.is(result.status, 0, result.stderr || 'timer remained responsive after collection')
  }
)

test(
  'live conversation stops interrupted playback and answers the next utterance',
  { skip: !testLiveConversationInterruption },
  (t) => {
    const events = testLiveConversationInterruption().trim().split('\n').map(JSON.parse)
    const turns = events.filter((event) => event.type === 'turn_end')
    t.alike(
      turns.map((event) => event.interrupted),
      [true, false]
    )
    t.alike(
      turns.map((event) => event.history_messages),
      [3, 5]
    )
    t.ok(
      events.some(
        (event) => event.type === 'assistant_text' && event.turn === 2 && /four/.test(event.text)
      )
    )
  }
)

test(
  'live conversation opens the microphone and stops on request',
  { ...fixtureOptions, skip: fixtureOptions.skip || env.QVAC_ASR_CONVERSATION_TEST_MIC !== '1' },
  async (t) => {
    const session = openLiveConversation(modelPaths)
    const events = await collectLiveEvents(
      session,
      (event) => {
        if (event.state === 'listening') stopLiveConversation(session)
      },
      60_000
    )
    t.absent(events.find((event) => event.state === 'error'))
    t.ok(events.find((event) => event.state === 'listening' && event.microphone_active))
    t.is(events.at(-1).state, 'stopped')
    t.is(events.at(-1).microphone_active, false)
  }
)

test('conversation returns text and reply PCM for a recorded turn', fixtureOptions, async (t) => {
  const bytes = fs.readFileSync(inputPath)
  const pcm = new Float32Array(bytes.length / Float32Array.BYTES_PER_ELEMENT)
  for (let i = 0; i < pcm.length; i++) {
    pcm[i] = bytes.readFloatLE(i * Float32Array.BYTES_PER_ELEMENT)
  }

  const result = await runConversationTurn({ ...modelPaths, pcm })
  t.ok(result.transcript.trim().length > 0, 'transcribed audio')
  t.ok(result.reply.trim().length > 0, 'generated a response')
  t.ok(result.sampleRate > 0, 'reported the reply sample rate')
  t.ok(result.pcm instanceof Float32Array, 'returned float PCM')
  t.ok(
    result.pcm.some((sample) => Math.abs(sample) > 0),
    'synthesized audible PCM'
  )

  const fast = await runConversationTurn({ ...modelPaths, pcm, ttsPace: 'fast' })
  t.is(fast.reply, result.reply, 'pace preserves reply text')
  t.is(fast.sampleRate, result.sampleRate, 'pace preserves the output sample rate')
  t.ok(fast.pcm.length > 0 && fast.pcm.length < result.pcm.length, 'fast pace shortens the audio')
})

test('conversation returns empty output for silence', fixtureOptions, async (t) => {
  const result = await runConversationTurn({ ...modelPaths, pcm: new Float32Array(sampleRate) })
  t.is(result.transcript, '')
  t.is(result.reply, '')
  t.is(result.sampleRate, 0)
  t.alike(result.pcm, new Float32Array(0))
})

const demoInput = env.QVAC_ASR_CONVERSATION_DEMO_WAV
const DEMO_TIMEOUT_MS = 90_000

function runBare(args, { timeout = DEMO_TIMEOUT_MS, cwd, childEnv = env, input } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd,
      env: childEnv,
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe']
    })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, timeout)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      stdout += chunk
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })
    if (input !== undefined) child.stdin.end(input)
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', (status) => {
      clearTimeout(timer)
      if (timedOut) reject(new Error('Bare child timed out and was terminated'))
      else resolve({ status, stdout, stderr })
    })
  })
}

test('desktop event script lists audio devices through the conversation addon', async (t) => {
  const result = await runBare(['examples/conversation-events.js', '--list-devices'])
  t.is(result.status, 0, result.stderr || 'listed devices')
  const devices = JSON.parse(result.stdout)
  t.is(devices.type, 'devices')
  t.ok(Array.isArray(devices.capture))
  t.ok(Array.isArray(devices.playback))
})

test(
  'desktop event script stops an idle addon session over stdin',
  { skip: !testLiveConversationFinished },
  async (t) => {
    const result = await runBare(
      [
        'examples/conversation-events.js',
        '--session',
        JSON.stringify({ ...requestWithMissingModels(), testWaitForStop: true })
      ],
      { input: 'stop\n', timeout: 5_000 }
    )
    t.is(result.status, 0, result.stderr || 'stopped the worker')
    const events = result.stdout
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line))
    t.is(events.at(-1).state, 'stopped')
  }
)

test('JavaScript conversation demo rejects a remote input URL', async (t) => {
  const result = await runBare([
    'examples/conversation-mic.js',
    '--file',
    'https://example.invalid/speech.wav'
  ])
  t.is(result.status, 1)
  t.ok(result.stderr.includes('--file requires a local audio file'))
})

test('JavaScript conversation demo sanitizes recorded text and errors', async (t) => {
  const result = await runBare([path.join(__dirname, 'fixtures', 'conversation-terminal-probe.js')])
  t.is(result.status, 1)
  t.is(result.stdout.replace(/\r\n/g, '\n'), 'You: Captured [2Jspeech\nBot: Model [31mreply\n')
  t.ok(result.stderr.includes('Playback failed [0m'))
  t.absent(/\p{Cc}/u.exec((result.stdout + result.stderr).replace(/\r?\n/g, '')))
})

test('JavaScript live demo prints one readiness message and one line per speaker', async (t) => {
  const result = await runBare([
    path.join(__dirname, 'fixtures', 'conversation-terminal-probe.js'),
    'live'
  ])
  t.is(result.status, 0)
  t.is(result.stderr, '')
  t.is(
    result.stdout.replace(/\r\n/g, '\n'),
    [
      'Ready. Listening now.',
      'You: First question',
      'Bot: First answer. Still on the same line.',
      'Please repeat in a shorter turn.',
      'You: Second question',
      'Bot: Second answer.',
      'Synthesis failed [0m.',
      ''
    ].join('\n')
  )
})

test('JavaScript live demo redraws partial transcripts and streams reply fragments in a terminal', async (t) => {
  const result = await runBare(
    [path.join(__dirname, 'fixtures', 'conversation-terminal-probe.js'), 'terminal'],
    { childEnv: { ...env, TERM: 'xterm' } }
  )
  t.is(result.status, 0)
  t.is(result.stderr, '')
  t.is(
    result.stdout,
    [
      'Ready. Listening now.\n',
      'You: A wrong guess',
      '\r\x1b[2KYou: First',
      '\r\x1b[2KYou: First question\n',
      'Bot: First answer.',
      ' Still on the same line.\n',
      'You: ...  a question',
      '\r\x1b[2KPlease repeat in a shorter turn.\n',
      'You: Second question\n',
      'Bot: Second answer.\n',
      'Synthesis failed [0m.\n'
    ].join('')
  )
})

test('conversation test child is terminated on timeout', async (t) => {
  await t.exception(
    runBare(['-e', 'setInterval(() => {}, 1000)'], { timeout: 250 }),
    /timed out and was terminated/
  )
})

const vulkanDll = env.QVAC_ASR_CONVERSATION_VULKAN_DLL
const gpuBackendsDir = env.QVAC_ASR_CONVERSATION_GPU_BACKENDS_DIR

test(
  'conversation offloads LLM layers when requested',
  { ...fixtureOptions, skip: fixtureOptions.skip || !gpuBackendsDir },
  async (t) => {
    const result = await runBare(
      [path.join(__dirname, 'fixtures', 'conversation-backend-probe.js'), 'gpu'],
      { childEnv: { ...env, QVAC_FABRIC_BACKENDS_DIR: gpuBackendsDir } }
    )
    t.is(result.status, 0, result.status === 0 ? 'completed the recorded turn' : result.stderr)
    t.ok(/offloaded [1-9]\d*\/\d+ layers to GPU/i.test(result.stderr), 'offloaded LLM layers')
  }
)

test(
  'conversation runs recognition, generation and synthesis in GPU mode',
  { ...fixtureOptions, skip: fixtureOptions.skip || !gpuBackendsDir },
  async (t) => {
    const result = await runBare(
      [path.join(__dirname, 'fixtures', 'conversation-backend-probe.js'), 'speech-gpu'],
      { childEnv: { ...env, QVAC_FABRIC_BACKENDS_DIR: gpuBackendsDir } }
    )
    t.is(result.status, 0, result.status === 0 ? 'generated a spoken reply' : result.stderr)
    t.ok(
      /parakeet: explicitly selected (?!CPU\b)\S+ backend/i.test(result.stderr),
      'selected a GPU for recognition'
    )
    t.ok(/offloaded [1-9]\d*\/\d+ layers to GPU/i.test(result.stderr), 'offloaded LLM layers')
  }
)

test(
  'Fabric CPU override beats Vulkan in the default search directory',
  {
    skip:
      process.platform !== 'win32' ||
      !vulkanDll ||
      !modelPaths.asrModelPath ||
      !env.QVAC_FABRIC_BACKENDS_DIR ||
      expectVulkan
  },
  async (t) => {
    const cwd = fs.mkdtempSync(path.join(process.cwd(), 'build', 'conversation-vulkan-'))
    const visibleDll = path.join(cwd, path.basename(vulkanDll))
    try {
      fs.copyFileSync(vulkanDll, visibleDll)
      for (const mode of ['recorded', 'live']) {
        const result = await runBare(
          [path.join(__dirname, 'fixtures', 'conversation-backend-probe.js'), mode],
          { cwd, childEnv: { ...env, QVAC_ASR_CONVERSATION_ADDON: path.resolve(addonPath) } }
        )
        t.is(result.status, 0, result.status === 0 ? mode : result.stderr)
      }
    } finally {
      if (fs.existsSync(visibleDll)) fs.unlinkSync(visibleDll)
      fs.rmdirSync(cwd)
    }
  }
)

test(
  'JavaScript conversation demo prints and plays a reply',
  { ...fixtureOptions, skip: fixtureOptions.skip || !demoInput },
  async (t) => {
    const args = ['examples/conversation-mic.js', '--file', demoInput]
    const result = await runBare(args, {
      childEnv: { ...env, SDL_AUDIODRIVER: 'dummy', QVAC_ASR_CONVERSATION_TTS_PACE: 'fast' }
    })
    t.is(result.status, 0)
    t.is(result.stderr, '')
    t.ok(/^You: \S[^\n]*\nBot: \S[^\n]*\n$/.test(result.stdout.replace(/\r\n/g, '\n')))

    const invalid = await runBare(args, {
      childEnv: { ...env, QVAC_ASR_CONVERSATION_TTS_PACE: 'invalid' }
    })
    t.is(invalid.status, 1)
    t.ok(invalid.stderr.includes('invalid pace'))
  }
)
