import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  openaiToolsToSdk,
  extractResponseFormat,
  InvalidResponseFormatError,
  UnsupportedImageContentError,
  extractGenerationParams,
  extractStopSequences,
  extractToolChoice,
  withToolChoice,
  InvalidToolChoiceError,
  InvalidReasoningEffortError,
  hoistInstructions
} from '@/serve/extensions/openai/schemas/common'
import {
  openaiMessagesToHistory,
  writeChatImages,
  chatCompletionsBody,
  toSdkChatArgs,
  type OpenAIMessage
} from '@/serve/extensions/openai/schemas/chat'
import { removePrivateTempFile } from '@/serve/lib/temp-file'
import {
  parseExpiresAfter,
  parseMetadata,
  InvalidExpiresAfterError,
  InvalidMetadataError
} from '@/serve/extensions/openai/schemas/vector-stores'
import {
  vectorStoreToOpenAI,
  searchResultsToOpenAI
} from '@/serve/extensions/openai/adapters/vector-stores-shape'
import {
  sdkToolCallsToOpenai,
  sdkToolCallsToOpenaiDeltas
} from '@/serve/extensions/openai/adapters/tool-calls'
import {
  openaiResponsesInputToHistory,
  openaiResponsesToolsToSdk,
  extractResponsesResponseFormat,
  validateResponsesStatefulOptions,
  normalizeResponsesInputItemsForStorage,
  historyPrefixFromStoredResponse,
  InvalidResponsesConversationError,
  InvalidResponsesToolsError,
  InvalidResponsesBackgroundError,
  responsesBody,
  toSdkResponsesArgs
} from '@/serve/extensions/openai/schemas/responses'
import {
  parseLegacyPrompt,
  legacyPromptToHistory,
  InvalidPromptError
} from '@/serve/extensions/openai/schemas/completions'
import type { VectorStoreMeta } from '@/serve/core/stores/vector-stores'

describe('hoistInstructions', () => {
  it('leaves a history with one leading system turn as is', () => {
    const history = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'hi' }
    ]
    assert.equal(hoistInstructions(history), history)
  })

  it('merges developer and later system turns into one leading system turn', () => {
    assert.deepEqual(
      hoistInstructions([
        { role: 'system', content: 'sys' },
        { role: 'developer', content: 'dev 1' },
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'hello' },
        { role: 'developer', content: 'dev 2' },
        { role: 'system', content: '' },
        { role: 'user', content: 'next' }
      ]),
      [
        { role: 'system', content: 'sys\n\ndev 1\n\ndev 2' },
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'hello' },
        { role: 'user', content: 'next' }
      ]
    )
  })

  it('turns a lone developer turn into the system turn', () => {
    assert.deepEqual(
      hoistInstructions([
        { role: 'user', content: 'hi' },
        { role: 'developer', content: 'dev' }
      ]),
      [
        { role: 'system', content: 'dev' },
        { role: 'user', content: 'hi' }
      ]
    )
  })
})

// 1x1 transparent PNG, and a JPEG header (enough for the magic-byte check).
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const JPEG_BASE64 = '/9j/4AAQSkZJRg=='
const PNG_DATA_URL = `data:image/png;base64,${PNG_BASE64}`
const JPEG_DATA_URL = `data:image/jpeg;base64,${JPEG_BASE64}`

function interleavedParts(): OpenAIMessage['content'] {
  return [
    { type: 'text', text: 'Image A: ' },
    { type: 'image_url', image_url: { url: PNG_DATA_URL } },
    { type: 'text', text: '\nImage B: ' },
    { type: 'image_url', image_url: { url: JPEG_DATA_URL } },
    { type: 'text', text: '\nWhich one is a photo?' }
  ]
}

describe('openaiMessagesToHistory', () => {
  it('sends developer messages as the leading system turn', () => {
    const messages: OpenAIMessage[] = [
      { role: 'developer', content: 'Use the tools.' },
      { role: 'user', content: 'hello' }
    ]
    assert.deepEqual(openaiMessagesToHistory(messages), [
      { role: 'system', content: 'Use the tools.' },
      { role: 'user', content: 'hello' }
    ])
  })

  it('converts simple user/assistant messages', () => {
    const messages: OpenAIMessage[] = [
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'hi there' }
    ]
    const history = openaiMessagesToHistory(messages)
    assert.deepEqual(history, [
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'hi there' }
    ])
  })

  it('passes reasoning_content on assistant turns through as reasoning', () => {
    const messages: OpenAIMessage[] = [
      { role: 'user', content: 'Capital of France?', reasoning_content: 'ignored' },
      { role: 'assistant', content: 'Paris.', reasoning_content: 'France, capital.' },
      { role: 'assistant', content: 'Berlin.', reasoning_content: null },
      { role: 'assistant', content: 'Rome.', reasoning_content: '' }
    ]
    assert.deepEqual(openaiMessagesToHistory(messages), [
      { role: 'user', content: 'Capital of France?' },
      { role: 'assistant', content: 'Paris.', reasoning: 'France, capital.' },
      { role: 'assistant', content: 'Berlin.' },
      { role: 'assistant', content: 'Rome.' }
    ])
  })

  it('handles null content gracefully', () => {
    const messages: OpenAIMessage[] = [{ role: 'assistant', content: null }]
    const history = openaiMessagesToHistory(messages)
    assert.equal(history[0]!.content, '')
  })

  it('handles undefined content gracefully', () => {
    const messages: OpenAIMessage[] = [{ role: 'assistant', content: undefined }]
    const history = openaiMessagesToHistory(messages)
    assert.equal(history[0]!.content, '')
  })

  // Past tool calls stay structured, so the model's chat template renders them
  // in its own format instead of a hand-written dialect.
  it('maps assistant tool_calls to structured toolCalls', () => {
    const messages: OpenAIMessage[] = [
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          { id: 'call_1', type: 'function', function: { name: 'fn_a', arguments: '{}' } },
          { id: 'call_2', type: 'function', function: { name: 'fn_b', arguments: '{"x":1}' } }
        ]
      }
    ]
    assert.deepEqual(openaiMessagesToHistory(messages), [
      {
        role: 'assistant',
        content: '',
        toolCalls: [
          { id: 'call_1', name: 'fn_a', arguments: {} },
          { id: 'call_2', name: 'fn_b', arguments: { x: 1 } }
        ]
      }
    ])
  })

  it('keeps assistant text alongside its tool calls', () => {
    const messages: OpenAIMessage[] = [
      {
        role: 'assistant',
        content: 'Checking.',
        tool_calls: [
          { id: 'call_1', type: 'function', function: { name: 'f', arguments: '{"a":"b"}' } }
        ]
      }
    ]
    const history = openaiMessagesToHistory(messages)
    assert.equal(history[0]!.content, 'Checking.')
    assert.deepEqual(history[0]!.toolCalls, [{ id: 'call_1', name: 'f', arguments: { a: 'b' } }])
  })

  it('sends arguments that are not a JSON object as {}', () => {
    const messages: OpenAIMessage[] = [
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          { id: 'call_1', type: 'function', function: { name: 'broken', arguments: '{not json' } },
          { id: 'call_2', type: 'function', function: { name: 'list', arguments: '[1,2]' } }
        ]
      }
    ]
    const calls = openaiMessagesToHistory(messages)[0]!.toolCalls!
    assert.deepEqual(
      calls.map((call) => call.arguments),
      [{}, {}]
    )
  })

  it('maps a tool result to toolCallId and the name of the call it answers', () => {
    const messages: OpenAIMessage[] = [
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          { id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '{}' } }
        ]
      },
      { role: 'tool', content: '{"result": 42}', tool_call_id: 'call_1' }
    ]
    assert.deepEqual(openaiMessagesToHistory(messages)[1], {
      role: 'tool',
      content: '{"result": 42}',
      toolCallId: 'call_1',
      toolName: 'get_weather'
    })
  })

  it('keeps a tool result whose call is not in the history', () => {
    const messages: OpenAIMessage[] = [{ role: 'tool', content: 'ok', tool_call_id: 'call_9' }]
    assert.deepEqual(openaiMessagesToHistory(messages)[0], {
      role: 'tool',
      content: 'ok',
      toolCallId: 'call_9'
    })
  })

  it('concatenates text content parts into a string', () => {
    const messages: OpenAIMessage[] = [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'hello ' },
          { type: 'text', text: 'world' }
        ]
      }
    ]
    const history = openaiMessagesToHistory(messages)
    assert.deepEqual(history[0], { role: 'user', content: 'hello world' })
  })

  it('decodes image_url data URLs into ordered media parts', () => {
    const messages: OpenAIMessage[] = [{ role: 'user', content: interleavedParts() }]
    assert.deepEqual(openaiMessagesToHistory(messages), [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Image A: ' },
          { type: 'media', image: { ext: 'png', bytes: Buffer.from(PNG_BASE64, 'base64') } },
          { type: 'text', text: '\nImage B: ' },
          { type: 'media', image: { ext: 'jpg', bytes: Buffer.from(JPEG_BASE64, 'base64') } },
          { type: 'text', text: '\nWhich one is a photo?' }
        ]
      }
    ])
  })

  it('accepts a string (data URL) image_url', () => {
    const messages: OpenAIMessage[] = [
      { role: 'user', content: [{ type: 'image_url', image_url: JPEG_DATA_URL }] }
    ]
    const history = openaiMessagesToHistory(messages)
    assert.deepEqual(history[0]!.content, [
      { type: 'media', image: { ext: 'jpg', bytes: Buffer.from(JPEG_BASE64, 'base64') } }
    ])
  })

  it('joins the text parts of a non-user turn', () => {
    const messages: OpenAIMessage[] = [
      {
        role: 'system',
        content: [
          { type: 'text', text: 'Be ' },
          { type: 'text', text: 'brief.' }
        ]
      },
      { role: 'user', content: 'hello' }
    ]
    assert.deepEqual(openaiMessagesToHistory(messages), [
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: 'hello' }
    ])
  })

  // The model reads images on user turns only.
  for (const role of ['system', 'developer', 'assistant']) {
    it(`throws on an image in a turn with role ${role}`, () => {
      const messages: OpenAIMessage[] = [
        { role, content: interleavedParts() },
        { role: 'user', content: 'hello' }
      ]
      assert.throws(() => openaiMessagesToHistory(messages), UnsupportedImageContentError)
    })
  }

  // Reviewer ask: an image the server cannot materialize must fail loudly (→ 400) instead of
  // silently dropping to a text-only completion the user never asked for.
  it('throws on a remote (non-data) image_url', () => {
    const messages: OpenAIMessage[] = [
      { role: 'user', content: [{ type: 'image_url', image_url: 'https://example.com/x.png' }] }
    ]
    assert.throws(() => openaiMessagesToHistory(messages), UnsupportedImageContentError)
  })

  it('throws on an unsupported image format (e.g. webp)', () => {
    const webp = 'data:image/webp;base64,UklGRhIAAABXRUJQVlA4TAYAAAAvAAAAAAfQ//73v/+BiOh/AAA='
    const messages: OpenAIMessage[] = [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'see this' },
          { type: 'image_url', image_url: { url: webp } }
        ]
      }
    ]
    assert.throws(() => openaiMessagesToHistory(messages), UnsupportedImageContentError)
  })

  it('throws on a payload that is not valid base64 image data', () => {
    const messages: OpenAIMessage[] = [
      {
        role: 'user',
        content: [
          { type: 'image_url', image_url: { url: 'data:image/png;base64,not*real*base64*data' } }
        ]
      }
    ]
    assert.throws(() => openaiMessagesToHistory(messages), UnsupportedImageContentError)
  })

  it('writeChatImages writes each media part to a temp file at its own position', async () => {
    const messages: OpenAIMessage[] = [{ role: 'user', content: interleavedParts() }]
    const { history, tmpPaths } = await writeChatImages(openaiMessagesToHistory(messages))
    try {
      assert.equal(tmpPaths.length, 2)
      assert.deepEqual(history, [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Image A: ' },
            { type: 'media', path: tmpPaths[0] },
            { type: 'text', text: '\nImage B: ' },
            { type: 'media', path: tmpPaths[1] },
            { type: 'text', text: '\nWhich one is a photo?' }
          ]
        }
      ])
      assert.ok(tmpPaths[0]!.endsWith('.png'))
      assert.ok(tmpPaths[1]!.endsWith('.jpg'))
      assert.deepEqual(await readFile(tmpPaths[0]!), Buffer.from(PNG_BASE64, 'base64'))
      assert.deepEqual(await readFile(tmpPaths[1]!), Buffer.from(JPEG_BASE64, 'base64'))
    } finally {
      await Promise.all(tmpPaths.map(removePrivateTempFile))
    }
  })

  it('writeChatImages removes the files it wrote when a later write fails', async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'qvac-chat-images-'))
    // os.tmpdir() reads TMPDIR on POSIX and TEMP/TMP on Windows.
    const tmpVars = ['TMPDIR', 'TEMP', 'TMP'] as const
    const previous = tmpVars.map((name) => process.env[name])
    for (const name of tmpVars) process.env[name] = dir
    t.after(async () => {
      tmpVars.forEach((name, index) => {
        if (previous[index] === undefined) delete process.env[name]
        else process.env[name] = previous[index]
      })
      await rm(dir, { recursive: true, force: true })
    })

    const history = openaiMessagesToHistory([{ role: 'user', content: interleavedParts() }])
    // A path inside a directory that does not exist makes the second write fail.
    const second = (history[0]!.content as Array<{ type: string; image?: { ext: string } }>)[3]!
    second.image!.ext = 'jpg/missing'

    await assert.rejects(writeChatImages(history), { code: 'ENOENT' })
    assert.deepEqual(await readdir(dir), [])
  })
})

describe('openaiToolsToSdk', () => {
  it('returns undefined for undefined input', () => {
    assert.equal(openaiToolsToSdk(undefined), undefined)
  })

  it('returns undefined for empty array', () => {
    assert.equal(openaiToolsToSdk([]), undefined)
  })

  it('converts a single function tool', () => {
    const tools = [
      {
        type: 'function',
        function: {
          name: 'get_weather',
          description: 'Get weather for a location',
          parameters: {
            type: 'object',
            properties: { location: { type: 'string' } },
            required: ['location']
          }
        }
      }
    ]
    const result = openaiToolsToSdk(tools)
    assert.ok(result)
    assert.equal(result.length, 1)
    assert.equal(result[0]!.type, 'function')
    assert.equal(result[0]!.name, 'get_weather')
    assert.equal(result[0]!.description, 'Get weather for a location')
    assert.deepEqual(result[0]!.parameters, tools[0]!.function!.parameters)
  })

  it('handles tools with no description or parameters', () => {
    const tools = [{ type: 'function', function: { name: 'noop' } }]
    const result = openaiToolsToSdk(tools)
    assert.ok(result)
    assert.equal(result[0]!.description, '')
    assert.deepEqual(result[0]!.parameters, { type: 'object', properties: {} })
  })

  it('filters out non-function tools', () => {
    const tools = [{ type: 'retrieval' }, { type: 'function', function: { name: 'valid_fn' } }]
    const result = openaiToolsToSdk(tools as Parameters<typeof openaiToolsToSdk>[0])
    assert.ok(result)
    assert.equal(result.length, 1)
    assert.equal(result[0]!.name, 'valid_fn')
  })

  it('converts multiple tools', () => {
    const tools = [
      { type: 'function', function: { name: 'fn_a', description: 'A' } },
      { type: 'function', function: { name: 'fn_b', description: 'B' } }
    ]
    const result = openaiToolsToSdk(tools)
    assert.ok(result)
    assert.equal(result.length, 2)
    assert.equal(result[0]!.name, 'fn_a')
    assert.equal(result[1]!.name, 'fn_b')
  })

  it('keeps nullable type arrays like ["string", "null"]', () => {
    const tools = [
      {
        type: 'function',
        function: {
          name: 'read_file',
          description: 'Read a file',
          parameters: {
            type: 'object',
            properties: {
              path: { type: ['string', 'null'], description: 'File path' },
              glob: { type: ['string', 'null'], description: 'Glob pattern' }
            },
            required: ['path']
          }
        }
      }
    ]
    const result = openaiToolsToSdk(tools)
    assert.ok(result)
    const props = result[0]!.parameters as { properties: Record<string, { type: unknown }> }
    assert.deepEqual(props.properties['path']!.type, ['string', 'null'])
    assert.deepEqual(props.properties['glob']!.type, ['string', 'null'])
  })

  it('drops unrecognized members of a type array', () => {
    const tools = [
      {
        type: 'function',
        function: {
          name: 'fetch',
          description: 'Fetch data',
          parameters: {
            type: 'object',
            properties: {
              limit: { type: ['integer', 'date', 'null'] }
            }
          }
        }
      }
    ]
    const result = openaiToolsToSdk(tools)
    assert.ok(result)
    const props = result[0]!.parameters as { properties: Record<string, { type: unknown }> }
    assert.deepEqual(props.properties['limit']!.type, ['integer', 'null'])
  })

  it('leaves anyOf properties and nested keywords as declared', () => {
    const when = { anyOf: [{ type: 'string' }, { type: 'null' }] }
    const stops = {
      type: 'array',
      items: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] }
    }
    const tools = [
      {
        type: 'function',
        function: {
          name: 'plan',
          description: 'Plan',
          parameters: { type: 'object', properties: { when, stops } }
        }
      }
    ]
    const result = openaiToolsToSdk(tools)
    assert.ok(result)
    const props = result[0]!.parameters as { properties: Record<string, unknown> }
    assert.deepEqual(props.properties['when'], when)
    assert.deepEqual(props.properties['stops'], stops)
  })

  it('falls back to "string" for unrecognized types', () => {
    const tools = [
      {
        type: 'function',
        function: {
          name: 'test',
          description: 'Test',
          parameters: {
            type: 'object',
            properties: {
              field: { type: 'unknown_type' }
            }
          }
        }
      }
    ]
    const result = openaiToolsToSdk(tools)
    assert.ok(result)
    const props = result[0]!.parameters as { properties: Record<string, { type: string }> }
    assert.equal(props.properties['field']!.type, 'string')
  })

  it('preserves valid simple types unchanged', () => {
    const tools = [
      {
        type: 'function',
        function: {
          name: 'test',
          description: 'Test',
          parameters: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              count: { type: 'number' },
              enabled: { type: 'boolean' },
              items: { type: 'array' },
              config: { type: 'object' }
            }
          }
        }
      }
    ]
    const result = openaiToolsToSdk(tools)
    assert.ok(result)
    const props = result[0]!.parameters as { properties: Record<string, { type: string }> }
    assert.equal(props.properties['name']!.type, 'string')
    assert.equal(props.properties['count']!.type, 'number')
    assert.equal(props.properties['enabled']!.type, 'boolean')
    assert.equal(props.properties['items']!.type, 'array')
    assert.equal(props.properties['config']!.type, 'object')
  })
})

describe('sdkToolCallsToOpenai', () => {
  it('returns undefined for null', () => {
    assert.equal(sdkToolCallsToOpenai(null), undefined)
  })

  it('returns undefined for empty array', () => {
    assert.equal(sdkToolCallsToOpenai([]), undefined)
  })

  it('converts tool calls with object arguments to JSON string', () => {
    const calls = [{ id: 'call_1', name: 'fn_a', arguments: { x: 1 } }]
    const result = sdkToolCallsToOpenai(calls)
    assert.ok(result)
    assert.equal(result.length, 1)
    assert.equal(result[0]!.id, 'call_1')
    assert.equal(result[0]!.type, 'function')
    assert.equal(result[0]!.function.name, 'fn_a')
    assert.equal(result[0]!.function.arguments, '{"x":1}')
  })

  it('serializes nested object arguments', () => {
    const calls = [{ id: 'call_2', name: 'fn_b', arguments: { key: 'value' } }]
    const result = sdkToolCallsToOpenai(calls)
    assert.ok(result)
    assert.equal(result[0]!.function.arguments, '{"key":"value"}')
  })
})

describe('sdkToolCallsToOpenaiDeltas', () => {
  it('returns undefined for null', () => {
    assert.equal(sdkToolCallsToOpenaiDeltas(null), undefined)
  })

  it('includes index in delta output', () => {
    const calls = [
      { id: 'c1', name: 'fn_a', arguments: {} },
      { id: 'c2', name: 'fn_b', arguments: {} }
    ]
    const result = sdkToolCallsToOpenaiDeltas(calls)
    assert.ok(result)
    assert.equal(result[0]!.index, 0)
    assert.equal(result[1]!.index, 1)
  })
})

// Chat semantics: `max_completion_tokens` overrides `max_tokens`.
const extractChat = (body: Record<string, unknown>) =>
  extractGenerationParams(body, 'max_completion_tokens')

describe('extractGenerationParams (chat semantics)', () => {
  it('returns undefined for empty body', () => {
    assert.equal(extractChat({}), undefined)
  })

  it('extracts temperature', () => {
    const params = extractChat({ temperature: 0.7 })
    assert.ok(params)
    assert.equal(params.temperature, 0.7)
  })

  it('extracts top_p', () => {
    const params = extractChat({ top_p: 0.9 })
    assert.ok(params)
    assert.equal(params.topP, 0.9)
  })

  it('extracts seed', () => {
    const params = extractChat({ seed: 42 })
    assert.ok(params)
    assert.equal(params.seed, 42)
  })

  it('extracts frequency_penalty and presence_penalty', () => {
    const params = extractChat({ frequency_penalty: 0.5, presence_penalty: 0.3 })
    assert.ok(params)
    assert.equal(params.frequencyPenalty, 0.5)
    assert.equal(params.presencePenalty, 0.3)
  })

  it('maps max_tokens to predict', () => {
    const params = extractChat({ max_tokens: 100 })
    assert.ok(params)
    assert.equal(params.predict, 100)
  })

  it('maps max_completion_tokens to predict (takes precedence)', () => {
    const params = extractChat({ max_tokens: 50, max_completion_tokens: 200 })
    assert.ok(params)
    assert.equal(params.predict, 200)
  })

  it('extracts all params together', () => {
    const params = extractChat({
      temperature: 0.0,
      top_p: 0.95,
      seed: 123,
      max_tokens: 256,
      frequency_penalty: 0.2,
      presence_penalty: 0.1
    })
    assert.ok(params)
    assert.equal(params.temperature, 0.0)
    assert.equal(params.topP, 0.95)
    assert.equal(params.seed, 123)
    assert.equal(params.predict, 256)
    assert.equal(params.frequencyPenalty, 0.2)
    assert.equal(params.presencePenalty, 0.1)
  })

  it('extracts reasoning_budget true → SDK-native -1', () => {
    const params = extractChat({ reasoning_budget: true })
    assert.ok(params)
    assert.equal(params.reasoningBudget, -1)
  })

  it('extracts reasoning_budget false → SDK-native 0', () => {
    const params = extractChat({ reasoning_budget: false })
    assert.ok(params)
    assert.equal(params.reasoningBudget, 0)
  })

  it('extracts SDK-native numeric reasoning_budget', () => {
    assert.equal(extractChat({ reasoning_budget: -1 })!.reasoningBudget, -1)
    assert.equal(extractChat({ reasoning_budget: 0 })!.reasoningBudget, 0)
  })

  it('ignores unsupported numeric reasoning_budget values', () => {
    const params = extractChat({ reasoning_budget: 1 })
    assert.equal(params, undefined)
  })

  it('ignores non-number values', () => {
    const params = extractChat({ temperature: 'hot', max_tokens: '100' })
    assert.equal(params, undefined)
  })

  it('ignores unrelated params', () => {
    const params = extractGenerationParams({ model: 'test', messages: [], stream: true })
    assert.equal(params, undefined)
  })
})

describe('chat reasoning_effort', () => {
  const body = { model: 'llm', messages: [{ role: 'user', content: 'hi' }] }

  it('forwards each named level alongside other generation parameters', () => {
    for (const effort of ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']) {
      const request = chatCompletionsBody.parse({
        ...body,
        reasoning_effort: effort,
        temperature: 0
      })
      assert.deepEqual(toSdkChatArgs(request).generationParams, {
        reasoningEffort: effort,
        temperature: 0
      })
    }
  })

  it('leaves the model default in effect for omitted and null effort', () => {
    for (const request of [body, { ...body, reasoning_effort: null }]) {
      assert.equal(toSdkChatArgs(chatCompletionsBody.parse(request)).generationParams, undefined)
    }
  })

  it('turns reasoning off for none instead of passing a level', () => {
    for (const extra of [{}, { reasoning_budget: false }, { reasoning_budget: 0 }]) {
      const request = chatCompletionsBody.parse({ ...body, ...extra, reasoning_effort: 'none' })
      assert.deepEqual(toSdkChatArgs(request).generationParams, { reasoningBudget: 0 })
    }
  })

  it('rejects none with reasoning turned on', () => {
    for (const budget of [true, -1]) {
      const request = chatCompletionsBody.parse({
        ...body,
        reasoning_effort: 'none',
        reasoning_budget: budget
      })
      assert.throws(() => toSdkChatArgs(request), InvalidReasoningEffortError)
    }
  })

  it('rejects a level with reasoning turned off', () => {
    for (const budget of [false, 0]) {
      const request = chatCompletionsBody.parse({
        ...body,
        reasoning_effort: 'low',
        reasoning_budget: budget
      })
      assert.throws(() => toSdkChatArgs(request), InvalidReasoningEffortError)
    }
  })
})

describe('extractResponseFormat', () => {
  it('returns undefined when response_format is absent', () => {
    assert.equal(extractResponseFormat({}), undefined)
  })

  it('returns undefined when response_format is null', () => {
    assert.equal(extractResponseFormat({ response_format: null }), undefined)
  })

  it('parses { type: "text" }', () => {
    const result = extractResponseFormat({ response_format: { type: 'text' } })
    assert.deepEqual(result, { type: 'text' })
  })

  it('parses { type: "json_object" }', () => {
    const result = extractResponseFormat({ response_format: { type: 'json_object' } })
    assert.deepEqual(result, { type: 'json_object' })
  })

  it('parses a json_schema with required fields', () => {
    const result = extractResponseFormat({
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: 'Person',
          schema: { type: 'object', properties: { name: { type: 'string' } } }
        }
      }
    })
    assert.deepEqual(result, {
      type: 'json_schema',
      jsonSchema: {
        name: 'Person',
        schema: { type: 'object', properties: { name: { type: 'string' } } }
      }
    })
  })

  it('forwards optional description and strict on json_schema', () => {
    const result = extractResponseFormat({
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: 'P',
          description: 'a person',
          strict: true,
          schema: { type: 'object' }
        }
      }
    })
    assert.ok(result && result.type === 'json_schema')
    assert.equal(result.jsonSchema.description, 'a person')
    assert.equal(result.jsonSchema.strict, true)
  })

  it('throws on a non-object response_format', () => {
    assert.throws(
      () => extractResponseFormat({ response_format: 'json' }),
      InvalidResponseFormatError
    )
  })

  it('throws on an unknown type', () => {
    assert.throws(
      () => extractResponseFormat({ response_format: { type: 'yaml' } }),
      InvalidResponseFormatError
    )
  })

  it('throws when json_schema is missing', () => {
    assert.throws(
      () => extractResponseFormat({ response_format: { type: 'json_schema' } }),
      InvalidResponseFormatError
    )
  })

  it('throws when json_schema.name is missing or empty', () => {
    assert.throws(
      () =>
        extractResponseFormat({
          response_format: { type: 'json_schema', json_schema: { schema: { type: 'object' } } }
        }),
      InvalidResponseFormatError
    )
    assert.throws(
      () =>
        extractResponseFormat({
          response_format: {
            type: 'json_schema',
            json_schema: { name: '', schema: { type: 'object' } }
          }
        }),
      InvalidResponseFormatError
    )
  })

  it('throws when json_schema.schema is missing or not an object', () => {
    assert.throws(
      () =>
        extractResponseFormat({
          response_format: { type: 'json_schema', json_schema: { name: 'P' } }
        }),
      InvalidResponseFormatError
    )
    assert.throws(
      () =>
        extractResponseFormat({
          response_format: { type: 'json_schema', json_schema: { name: 'P', schema: 'oops' } }
        }),
      InvalidResponseFormatError
    )
  })
})

function fixtureMeta(overrides: Partial<VectorStoreMeta> = {}): VectorStoreMeta {
  return {
    id: 'vs_abc123',
    createdAt: 1_700_000_000_000,
    name: 'docs',
    metadata: { topic: 'rag' },
    expiresAfter: null,
    expiresAt: null,
    lastActiveAt: 1_700_000_000_000,
    embeddingAlias: null,
    chunking: null,
    ...overrides
  }
}

describe('vectorStoreToOpenAI', () => {
  it('produces the OpenAI vector_store shape with second-precision timestamps', () => {
    const out = vectorStoreToOpenAI(fixtureMeta())
    assert.equal(out.object, 'vector_store')
    assert.equal(out.id, 'vs_abc123')
    assert.equal(out.created_at, 1_700_000_000)
    assert.equal(out.name, 'docs')
    assert.equal(out.usage_bytes, 0)
    assert.deepEqual(out.file_counts, {
      in_progress: 0,
      completed: 0,
      failed: 0,
      cancelled: 0,
      total: 0
    })
    assert.equal(out.last_active_at, 1_700_000_000)
    assert.deepEqual(out.metadata, { topic: 'rag' })
  })

  it('reports status="in_progress" when the store holds no files yet', () => {
    const out = vectorStoreToOpenAI(fixtureMeta())
    assert.equal(out.status, 'in_progress')
  })

  it('reports status="completed" once the store holds files', () => {
    const out = vectorStoreToOpenAI(fixtureMeta(), { exists: true })
    assert.equal(out.status, 'completed')
  })

  it('preserves expires_after and converts expires_at to seconds', () => {
    const out = vectorStoreToOpenAI(
      fixtureMeta({
        expiresAfter: { anchor: 'last_active_at', days: 7 },
        expiresAt: 1_700_604_800_000
      })
    )
    assert.deepEqual(out.expires_after, { anchor: 'last_active_at', days: 7 })
    assert.equal(out.expires_at, 1_700_604_800)
  })

  it('keeps null name (no synthetic fallback)', () => {
    const out = vectorStoreToOpenAI(fixtureMeta({ name: null }))
    assert.equal(out.name, null)
  })

  it('clones metadata so mutations on the response do not leak', () => {
    const meta = fixtureMeta()
    const out = vectorStoreToOpenAI(meta)
    out.metadata['topic'] = 'mutated'
    assert.equal(meta.metadata['topic'], 'rag')
  })
})

describe('searchResultsToOpenAI', () => {
  it('returns an empty page on no results', () => {
    const page = searchResultsToOpenAI([], 'find me')
    assert.equal(page.object, 'vector_store.search_results.page')
    assert.equal(page.search_query, 'find me')
    assert.deepEqual(page.data, [])
    assert.equal(page.has_more, false)
    assert.equal(page.next_page, null)
  })

  it('maps hits to OpenAI search items with their file and score', () => {
    const page = searchResultsToOpenAI(
      [
        { fileId: 'file-abc', fileName: 'notes.txt', content: 'first chunk text', score: 0.92 },
        { fileId: 'file-def', fileName: 'plan.md', content: 'second chunk text', score: 0.81 }
      ],
      'embedding query'
    )
    assert.equal(page.data.length, 2)
    const first = page.data[0]
    assert.ok(first)
    assert.equal(first.file_id, 'file-abc')
    assert.equal(first.filename, 'notes.txt')
    assert.equal(first.score, 0.92)
    assert.deepEqual(first.attributes, {})
    assert.deepEqual(first.content, [{ type: 'text', text: 'first chunk text' }])
    assert.equal(page.data[1]?.file_id, 'file-def')
  })
})

describe('parseExpiresAfter', () => {
  it('returns undefined when missing, null when explicit null', () => {
    assert.equal(parseExpiresAfter(undefined), undefined)
    assert.equal(parseExpiresAfter(null), null)
  })

  it('parses a valid expires_after object', () => {
    assert.deepEqual(parseExpiresAfter({ anchor: 'last_active_at', days: 30 }), {
      anchor: 'last_active_at',
      days: 30
    })
  })

  it('throws on a wrong anchor or non-integer days', () => {
    assert.throws(
      () => parseExpiresAfter({ anchor: 'created_at', days: 7 }),
      InvalidExpiresAfterError
    )
    assert.throws(
      () => parseExpiresAfter({ anchor: 'last_active_at', days: 0 }),
      InvalidExpiresAfterError
    )
    assert.throws(
      () => parseExpiresAfter({ anchor: 'last_active_at', days: 1.5 }),
      InvalidExpiresAfterError
    )
  })

  it('throws on non-object inputs', () => {
    assert.throws(() => parseExpiresAfter('soon'), InvalidExpiresAfterError)
    assert.throws(() => parseExpiresAfter(['anchor', 'last_active_at']), InvalidExpiresAfterError)
  })
})

describe('parseMetadata', () => {
  it('round-trips a small string-valued object', () => {
    assert.deepEqual(parseMetadata({ a: '1', b: 'two' }), { a: '1', b: 'two' })
  })

  it('returns undefined when missing, null when explicit null', () => {
    assert.equal(parseMetadata(undefined), undefined)
    assert.equal(parseMetadata(null), null)
  })

  it('rejects non-string values', () => {
    assert.throws(() => parseMetadata({ count: 5 }), InvalidMetadataError)
  })

  it('rejects more than 16 keys', () => {
    const big: Record<string, string> = {}
    for (let i = 0; i < 17; i++) big[`k${i}`] = 'v'
    assert.throws(() => parseMetadata(big), InvalidMetadataError)
  })

  it('rejects oversized keys or values', () => {
    assert.throws(() => parseMetadata({ ['x'.repeat(65)]: 'v' }), InvalidMetadataError)
    assert.throws(() => parseMetadata({ k: 'v'.repeat(513) }), InvalidMetadataError)
  })
})

describe('openaiResponsesInputToHistory', () => {
  it('maps string input to user message', () => {
    const h = openaiResponsesInputToHistory('hello', undefined)
    assert.deepEqual(h, [{ role: 'user', content: 'hello' }])
  })

  it('prepends instructions as system', () => {
    const h = openaiResponsesInputToHistory('x', 'sys')
    assert.deepEqual(h, [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'x' }
    ])
  })

  it('merges instructions and developer items into the leading system turn', () => {
    const h = openaiResponsesInputToHistory(
      [
        { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'dev' }] },
        { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'a' }] },
        { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'later' }] }
      ],
      'sys'
    )
    assert.deepEqual(h, [
      { role: 'system', content: 'sys\n\ndev\n\nlater' },
      { role: 'user', content: 'a' }
    ])
  })

  it('maps message items', () => {
    const h = openaiResponsesInputToHistory(
      [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'a' }] }],
      undefined
    )
    assert.equal(h[0]!.role, 'user')
    assert.equal(h[0]!.content, 'a')
  })

  it('keeps the text of assistant messages sent back as output_text', () => {
    const h = openaiResponsesInputToHistory(
      [
        { role: 'user', content: 'Name my cat.' },
        {
          type: 'message',
          id: 'msg_1',
          status: 'completed',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'Mochi', annotations: [] }]
        },
        { role: 'user', content: 'Which name was it?' }
      ],
      undefined
    )
    assert.deepEqual(h, [
      { role: 'user', content: 'Name my cat.' },
      { role: 'assistant', content: 'Mochi' },
      { role: 'user', content: 'Which name was it?' }
    ])
  })

  it('maps function_call_output to tool role', () => {
    const h = openaiResponsesInputToHistory(
      [{ type: 'function_call_output', output: '{"ok":true}' }],
      undefined
    )
    assert.deepEqual(h[0], { role: 'tool', content: '{"ok":true}' })
  })

  it('maps function_call to a structured assistant tool call', () => {
    const h = openaiResponsesInputToHistory(
      [{ type: 'function_call', call_id: 'c1', name: 'x', arguments: '{"a":1}' }],
      undefined
    )
    assert.deepEqual(h, [
      { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'x', arguments: { a: 1 } }] }
    ])
  })

  it('joins calls to the assistant turn before them and names their results', () => {
    const h = openaiResponsesInputToHistory(
      [
        { type: 'message', role: 'assistant', content: 'Looking.' },
        { type: 'function_call', call_id: 'c1', name: 'a', arguments: '{}' },
        { type: 'function_call', call_id: 'c2', name: 'b', arguments: '{}' },
        { type: 'function_call_output', call_id: 'c2', output: 'B' },
        { type: 'function_call_output', call_id: 'c1', output: 'A' }
      ],
      undefined
    )
    assert.deepEqual(h, [
      {
        role: 'assistant',
        content: 'Looking.',
        toolCalls: [
          { id: 'c1', name: 'a', arguments: {} },
          { id: 'c2', name: 'b', arguments: {} }
        ]
      },
      { role: 'tool', content: 'B', toolCallId: 'c2', toolName: 'b' },
      { role: 'tool', content: 'A', toolCallId: 'c1', toolName: 'a' }
    ])
  })
})

describe('openaiResponsesToolsToSdk', () => {
  it('maps Responses-style function tools', () => {
    const t = openaiResponsesToolsToSdk([
      {
        type: 'function',
        name: 'fn',
        description: 'd',
        parameters: { type: 'object', properties: {} }
      }
    ])
    assert.equal(t.tools?.length, 1)
    assert.equal(t.tools[0]!.name, 'fn')
  })

  it('leaves out built-in tools and reports their types', () => {
    const t = openaiResponsesToolsToSdk([
      { type: 'web_search' },
      { type: 'function', name: 'fn' },
      { type: 'web_search' }
    ])
    assert.deepEqual(
      t.tools?.map((tool) => tool.name),
      ['fn']
    )
    assert.deepEqual(t.skippedTypes, ['web_search'])
    assert.equal(openaiResponsesToolsToSdk([{ type: 'web_search' }]).tools, undefined)
  })

  it('flattens namespace tools under qualified names', () => {
    const t = openaiResponsesToolsToSdk([
      {
        type: 'namespace',
        name: 'mcp__node_repl',
        tools: [{ type: 'function', name: 'js', description: 'Run JS' }]
      },
      {
        type: 'namespace',
        name: 'mcp__codex_apps__gmail',
        tools: [{ type: 'function', name: '_search_emails' }]
      },
      { type: 'namespace', name: 'mcp__cua_repl', tools: [{ type: 'function', name: 'js' }] }
    ])
    assert.deepEqual(
      t.tools?.map((tool) => tool.name),
      ['mcp__node_repl__js', 'mcp__codex_apps__gmail___search_emails', 'mcp__cua_repl__js']
    )
    assert.equal(t.tools![0]!.description, 'Run JS')
    assert.deepEqual(t.namespaces.get('mcp__codex_apps__gmail___search_emails'), {
      namespace: 'mcp__codex_apps__gmail',
      name: '_search_emails'
    })
  })
})

describe('openaiResponsesToolsToSdk: name collisions and bad shapes', () => {
  it('keeps tools whose names differ only by a leading underscore apart', () => {
    const t = openaiResponsesToolsToSdk([
      {
        type: 'namespace',
        name: 'files',
        tools: [
          { type: 'function', name: 'read' },
          { type: 'function', name: '_read' }
        ]
      }
    ])
    assert.deepEqual(
      t.tools?.map((tool) => tool.name),
      ['files__read', 'files___read']
    )
  })

  it('rejects a top-level tool spelled like a qualified name', () => {
    assert.throws(
      () =>
        openaiResponsesToolsToSdk([
          { type: 'function', name: 'files__read' },
          { type: 'namespace', name: 'files', tools: [{ type: 'function', name: 'read' }] }
        ]),
      InvalidResponsesToolsError
    )
  })

  for (const tool of [
    { type: 'namespace', name: 'files', tools: [null] },
    { type: 'namespace', name: 'files', tools: {} },
    { type: 'namespace', tools: [] }
  ]) {
    it(`rejects malformed namespace ${JSON.stringify(tool)}`, () => {
      assert.throws(
        () =>
          openaiResponsesToolsToSdk([
            tool as Parameters<typeof openaiResponsesToolsToSdk>[0] extends
              Array<infer T> | undefined
              ? T
              : never
          ]),
        InvalidResponsesToolsError
      )
    })
  }
})

describe('Responses review follow-ups', () => {
  it('keeps messages sent without type', () => {
    const items = [
      { role: 'developer', content: 'Use the tools.' },
      { role: 'user', content: 'hello' }
    ]
    const expected = [
      { role: 'system', content: 'Use the tools.' },
      { role: 'user', content: 'hello' }
    ]
    assert.deepEqual(openaiResponsesInputToHistory(items, undefined), expected)
    assert.deepEqual(
      historyPrefixFromStoredResponse({
        inputItems: items,
        responseObject: { output: [], output_text: '' }
      }),
      [
        { role: 'developer', content: 'Use the tools.' },
        { role: 'user', content: 'hello' }
      ]
    )
  })

  it('rejects two namespaced tools that would share a qualified name', () => {
    assert.throws(
      () =>
        openaiResponsesToolsToSdk([
          { type: 'namespace', name: 'a__b', tools: [{ type: 'function', name: 'c' }] },
          { type: 'namespace', name: 'a', tools: [{ type: 'function', name: 'b__c' }] }
        ]),
      InvalidResponsesToolsError
    )
  })

  it('keeps defer_loading on top-level and namespaced tools', () => {
    const t = openaiResponsesToolsToSdk([
      { type: 'function', name: 'top', defer_loading: true },
      {
        type: 'namespace',
        name: 'files',
        tools: [
          { type: 'function', name: 'read', defer_loading: true },
          { type: 'function', name: 'list' }
        ]
      },
      {
        type: 'namespace',
        name: 'mail',
        defer_loading: true,
        tools: [{ type: 'function', name: 'send' }]
      }
    ])
    assert.deepEqual(
      t.tools!.map((tool) => [tool.name, tool.deferLoading]),
      [
        ['top', true],
        ['files__read', true],
        ['files__list', undefined],
        ['mail__send', true]
      ]
    )
  })

  it('forces a namespaced tool by its qualified name', () => {
    const args = toSdkResponsesArgs(
      responsesBody.parse({
        model: 'm',
        input: 'hi',
        tools: [
          { type: 'function', name: 'read' },
          { type: 'namespace', name: 'files', tools: [{ type: 'function', name: 'read' }] }
        ],
        tool_choice: { type: 'function', namespace: 'files', name: 'read' }
      })
    )
    assert.equal(args.generationParams?.toolChoice, 'files__read')
  })
})

describe('openaiResponsesInputToHistory: namespaced calls', () => {
  it('replays a namespaced function_call under its qualified name', () => {
    const h = openaiResponsesInputToHistory(
      [
        {
          type: 'function_call',
          call_id: 'c1',
          namespace: 'mcp__node_repl',
          name: 'js',
          arguments: '{"code":"1+1"}'
        },
        { type: 'function_call_output', call_id: 'c1', output: '2' }
      ],
      undefined
    )
    assert.equal(h[0]!.toolCalls![0]!.name, 'mcp__node_repl__js')
    assert.equal(h[1]!.toolName, 'mcp__node_repl__js')
  })
})

describe('extractGenerationParams (responses semantics)', () => {
  it('maps max_output_tokens to predict', () => {
    const p = extractGenerationParams({ max_output_tokens: 64 }, 'max_output_tokens')
    assert.equal(p!.predict, 64)
  })
})

describe('extractResponsesResponseFormat', () => {
  it('reads nested text.format', () => {
    const f = extractResponsesResponseFormat({
      text: { format: { type: 'json_object' } }
    })
    assert.ok(f && f.type === 'json_object')
  })
})

describe('validateResponsesStatefulOptions', () => {
  it('returns previous id and store default true', () => {
    const r = validateResponsesStatefulOptions({ previous_response_id: 'resp_x', input: '' })
    assert.equal(r.previousResponseId, 'resp_x')
    assert.equal(r.storeEnabled, true)
  })

  it('store false opts out', () => {
    const r = validateResponsesStatefulOptions({ store: false, input: '' })
    assert.equal(r.storeEnabled, false)
  })

  it('throws on conversation', () => {
    assert.throws(
      () => validateResponsesStatefulOptions({ conversation: 'c1' }),
      InvalidResponsesConversationError
    )
  })

  it('throws on background true', () => {
    assert.throws(
      () => validateResponsesStatefulOptions({ background: true }),
      InvalidResponsesBackgroundError
    )
  })
})

describe('normalizeResponsesInputItemsForStorage', () => {
  it('wraps string input', () => {
    const items = normalizeResponsesInputItemsForStorage('hi')
    assert.equal(items.length, 1)
    assert.equal((items[0] as { type: string }).type, 'message')
  })
})

describe('historyPrefixFromStoredResponse', () => {
  it('uses output_text when output array is empty', () => {
    const prefix = historyPrefixFromStoredResponse({
      inputItems: [
        { type: 'message', id: '1', role: 'user', content: [{ type: 'input_text', text: 'u' }] }
      ],
      responseObject: { output_text: 'assistant reply', output: [] }
    })
    assert.deepEqual(prefix, [
      { role: 'user', content: 'u' },
      { role: 'assistant', content: 'assistant reply' }
    ])
  })

  it('keeps output_text messages from the stored input', () => {
    const prefix = historyPrefixFromStoredResponse({
      inputItems: [
        { role: 'user', content: 'Name my cat.' },
        { role: 'assistant', content: [{ type: 'output_text', text: 'Mochi' }] },
        { role: 'user', content: 'Which name was it?' }
      ],
      responseObject: { output: [], output_text: 'Mochi.' }
    })
    assert.deepEqual(prefix, [
      { role: 'user', content: 'Name my cat.' },
      { role: 'assistant', content: 'Mochi' },
      { role: 'user', content: 'Which name was it?' },
      { role: 'assistant', content: 'Mochi.' }
    ])
  })

  it('prefers non-empty output array so tool calls are included with assistant text', () => {
    const prefix = historyPrefixFromStoredResponse({
      inputItems: [],
      responseObject: {
        output_text: 'ignored when structured output present',
        output: [
          { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'hello' }] },
          { type: 'function_call', name: 'f', arguments: '{}', call_id: 'c1' }
        ]
      }
    })
    assert.deepEqual(prefix, [
      {
        role: 'assistant',
        content: 'hello',
        toolCalls: [{ id: 'c1', name: 'f', arguments: {} }]
      }
    ])
  })

  it('includes function_call_output from stored input items', () => {
    const prefix = historyPrefixFromStoredResponse({
      inputItems: [{ type: 'function_call_output', output: '{"r":1}' }],
      responseObject: { output: [], output_text: '' }
    })
    assert.deepEqual(prefix, [{ role: 'tool', content: '{"r":1}' }])
  })

  it('walks previous_response_id chain so depth-3 carries the grandparent turn', () => {
    const records: Record<
      string,
      { inputItems: unknown[]; responseObject: Record<string, unknown> }
    > = {
      resp_1: {
        inputItems: [
          { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'A' }] }
        ],
        responseObject: { output: [], output_text: 'X' }
      },
      resp_2: {
        inputItems: [
          { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'B' }] }
        ],
        responseObject: { output: [], output_text: 'Y', previous_response_id: 'resp_1' }
      },
      resp_3: {
        inputItems: [
          { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'C' }] }
        ],
        responseObject: { output: [], output_text: 'Z', previous_response_id: 'resp_2' }
      }
    }
    const prefix = historyPrefixFromStoredResponse(records['resp_3']!, (id) => records[id])
    assert.deepEqual(prefix, [
      { role: 'user', content: 'A' },
      { role: 'assistant', content: 'X' },
      { role: 'user', content: 'B' },
      { role: 'assistant', content: 'Y' },
      { role: 'user', content: 'C' },
      { role: 'assistant', content: 'Z' }
    ])
  })

  it('caps chain walk at maxDepth to bound work on pathological input', () => {
    const records: Record<
      string,
      { inputItems: unknown[]; responseObject: Record<string, unknown> }
    > = {
      a: {
        inputItems: [
          { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'aIn' }] }
        ],
        responseObject: { output: [], output_text: 'aOut' }
      },
      b: {
        inputItems: [
          { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'bIn' }] }
        ],
        responseObject: { output: [], output_text: 'bOut', previous_response_id: 'a' }
      },
      c: {
        inputItems: [
          { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'cIn' }] }
        ],
        responseObject: { output: [], output_text: 'cOut', previous_response_id: 'b' }
      }
    }
    const prefix = historyPrefixFromStoredResponse(records['c']!, (id) => records[id], 1)
    assert.deepEqual(prefix, [
      { role: 'user', content: 'bIn' },
      { role: 'assistant', content: 'bOut' },
      { role: 'user', content: 'cIn' },
      { role: 'assistant', content: 'cOut' }
    ])
  })
})

describe('parseLegacyPrompt', () => {
  it('returns a single prompt for a non-empty string', () => {
    assert.deepEqual(parseLegacyPrompt('hello'), { kind: 'single', value: 'hello' })
  })

  it('unwraps a single-element string array to a single prompt', () => {
    assert.deepEqual(parseLegacyPrompt(['hello']), { kind: 'single', value: 'hello' })
  })

  it('returns a multi prompt for arrays with two or more strings', () => {
    assert.deepEqual(parseLegacyPrompt(['a', 'b']), { kind: 'multi', values: ['a', 'b'] })
    assert.deepEqual(parseLegacyPrompt(['a', 'b', 'c']), { kind: 'multi', values: ['a', 'b', 'c'] })
  })

  it('throws on missing prompt', () => {
    assert.throws(() => parseLegacyPrompt(undefined), InvalidPromptError)
    assert.throws(() => parseLegacyPrompt(null), InvalidPromptError)
  })

  it('throws on empty string', () => {
    assert.throws(() => parseLegacyPrompt(''), InvalidPromptError)
  })

  it('throws on empty array', () => {
    assert.throws(() => parseLegacyPrompt([]), InvalidPromptError)
  })

  it('throws on array entries that are not strings (token IDs)', () => {
    assert.throws(() => parseLegacyPrompt([1, 2, 3]), InvalidPromptError)
    assert.throws(
      () =>
        parseLegacyPrompt([
          [1, 2],
          [3, 4]
        ]),
      InvalidPromptError
    )
    assert.throws(() => parseLegacyPrompt(['ok', 7]), InvalidPromptError)
  })

  it('throws on numeric prompt (single token id)', () => {
    assert.throws(() => parseLegacyPrompt(42), InvalidPromptError)
  })

  it('throws on array entry that is an empty string', () => {
    assert.throws(() => parseLegacyPrompt(['ok', '']), InvalidPromptError)
  })

  it('throws on non-string, non-array, non-numeric prompt', () => {
    assert.throws(() => parseLegacyPrompt({ text: 'oops' }), InvalidPromptError)
    assert.throws(() => parseLegacyPrompt(true), InvalidPromptError)
  })
})

describe('legacyPromptToHistory', () => {
  it('wraps a string in a single-turn user history', () => {
    assert.deepEqual(legacyPromptToHistory('hello'), [{ role: 'user', content: 'hello' }])
  })
})

describe('extractToolChoice', () => {
  const emptyParams = { type: 'object' as const, properties: {} }
  const tools = [
    { type: 'function' as const, name: 'get_weather', description: '', parameters: emptyParams },
    { type: 'function' as const, name: 'get_time', description: '', parameters: emptyParams }
  ]

  it('returns undefined when the request sets no tool_choice', () => {
    assert.equal(extractToolChoice({}, tools), undefined)
    assert.equal(extractToolChoice({ tool_choice: null }, tools), undefined)
  })

  it('passes auto and none through without needing tools', () => {
    assert.equal(extractToolChoice({ tool_choice: 'auto' }, undefined), 'auto')
    assert.equal(extractToolChoice({ tool_choice: 'none' }, undefined), 'none')
  })

  it('accepts required when tools are declared', () => {
    assert.equal(extractToolChoice({ tool_choice: 'required' }, tools), 'required')
  })

  it('flattens the chat object form to the bare tool name', () => {
    assert.equal(
      extractToolChoice(
        { tool_choice: { type: 'function', function: { name: 'get_weather' } } },
        tools
      ),
      'get_weather'
    )
  })

  it('flattens the responses object form to the bare tool name', () => {
    assert.equal(
      extractToolChoice({ tool_choice: { type: 'function', name: 'get_time' } }, tools),
      'get_time'
    )
  })

  it('rejects required with no tools', () => {
    assert.throws(
      () => extractToolChoice({ tool_choice: 'required' }, undefined),
      InvalidToolChoiceError
    )
    assert.throws(() => extractToolChoice({ tool_choice: 'required' }, []), InvalidToolChoiceError)
  })

  it('rejects a name that is not among the declared tools', () => {
    assert.throws(
      () => extractToolChoice({ tool_choice: { type: 'function', name: 'get_stock' } }, tools),
      InvalidToolChoiceError
    )
  })

  it('rejects a bare string that is neither a mode nor an object form', () => {
    assert.throws(
      () => extractToolChoice({ tool_choice: 'get_weather' }, tools),
      InvalidToolChoiceError
    )
    assert.throws(() => extractToolChoice({ tool_choice: 'atuo' }, tools), InvalidToolChoiceError)
  })

  it('rejects a non-function tool_choice type', () => {
    assert.throws(
      () => extractToolChoice({ tool_choice: { type: 'custom', name: 'x' } }, tools),
      InvalidToolChoiceError
    )
  })

  it('rejects an object form with no usable name', () => {
    assert.throws(
      () => extractToolChoice({ tool_choice: { type: 'function' } }, tools),
      InvalidToolChoiceError
    )
    assert.throws(
      () => extractToolChoice({ tool_choice: { type: 'function', function: { name: '' } } }, tools),
      InvalidToolChoiceError
    )
  })

  it('rejects an array', () => {
    assert.throws(() => extractToolChoice({ tool_choice: [] }, tools), InvalidToolChoiceError)
  })

  // Collapsing to the bare name would read back as the mode and invert the
  // request: targeting a tool called `none` would switch tool calling off.
  it('rejects targeting a tool whose name collides with a mode', () => {
    const reserved = ['auto', 'none', 'required']
    for (const name of reserved) {
      const declared = [
        { type: 'function' as const, name, description: '', parameters: emptyParams }
      ]
      assert.throws(
        () =>
          extractToolChoice({ tool_choice: { type: 'function', function: { name } } }, declared),
        InvalidToolChoiceError,
        `chat object form naming ${name}`
      )
      assert.throws(
        () => extractToolChoice({ tool_choice: { type: 'function', name } }, declared),
        InvalidToolChoiceError,
        `responses object form naming ${name}`
      )
    }
  })

  it('still reads the bare mode strings as modes', () => {
    const declared = [
      { type: 'function' as const, name: 'none', description: '', parameters: emptyParams }
    ]
    assert.equal(extractToolChoice({ tool_choice: 'none' }, declared), 'none')
    assert.equal(extractToolChoice({ tool_choice: 'required' }, declared), 'required')
  })
})

describe('withToolChoice', () => {
  it('leaves params untouched when there is no choice', () => {
    assert.equal(withToolChoice(undefined, undefined), undefined)
    assert.deepEqual(withToolChoice({ temperature: 0.2 }, undefined), { temperature: 0.2 })
  })

  it('creates params when the request set only a tool_choice', () => {
    assert.deepEqual(withToolChoice(undefined, 'required'), { toolChoice: 'required' })
  })

  it('merges the choice into existing params', () => {
    assert.deepEqual(withToolChoice({ temperature: 0.2 }, 'get_weather'), {
      temperature: 0.2,
      toolChoice: 'get_weather'
    })
  })
})

describe('chat tool_choice wiring', () => {
  const weatherTool = {
    type: 'function',
    function: {
      name: 'get_weather',
      description: 'Get weather',
      parameters: { type: 'object', properties: { city: { type: 'string' } } }
    }
  }

  function body(extra: Record<string, unknown>): Record<string, unknown> {
    return {
      model: 'my-llm',
      messages: [{ role: 'user', content: 'Weather in Lugano?' }],
      tools: [weatherTool],
      ...extra
    }
  }

  it('accepts both tool_choice forms through the request schema', () => {
    assert.equal(chatCompletionsBody.safeParse(body({ tool_choice: 'required' })).success, true)
    assert.equal(
      chatCompletionsBody.safeParse(
        body({ tool_choice: { type: 'function', function: { name: 'get_weather' } } })
      ).success,
      true
    )
  })

  it('threads a mode choice into generationParams', () => {
    const args = toSdkChatArgs(chatCompletionsBody.parse(body({ tool_choice: 'required' })))
    assert.equal(args.generationParams?.toolChoice, 'required')
  })

  it('threads the object form through as the bare tool name', () => {
    const args = toSdkChatArgs(
      chatCompletionsBody.parse(
        body({ tool_choice: { type: 'function', function: { name: 'get_weather' } } })
      )
    )
    assert.equal(args.generationParams?.toolChoice, 'get_weather')
  })

  it('keeps tool_choice alongside the other generation params', () => {
    const args = toSdkChatArgs(
      chatCompletionsBody.parse(body({ tool_choice: 'required', temperature: 0.3 }))
    )
    assert.equal(args.generationParams?.toolChoice, 'required')
    assert.equal(args.generationParams?.temperature, 0.3)
  })

  it('leaves generationParams undefined when nothing was set', () => {
    const args = toSdkChatArgs(chatCompletionsBody.parse(body({ tools: undefined })))
    assert.equal(args.generationParams, undefined)
  })

  it('rejects a demanding tool_choice with no tools', () => {
    const parsed = chatCompletionsBody.parse({
      model: 'my-llm',
      messages: [{ role: 'user', content: 'hi' }],
      tool_choice: 'required'
    })
    assert.throws(() => toSdkChatArgs(parsed), InvalidToolChoiceError)
  })
})

describe('parallel_tool_calls wiring', () => {
  const tools = [
    {
      type: 'function',
      function: { name: 'get_weather', parameters: { type: 'object', properties: {} } }
    }
  ]
  const messages = [{ role: 'user', content: 'Weather in Lugano and Rome?' }]

  function chatParams(extra: Record<string, unknown>) {
    return toSdkChatArgs(chatCompletionsBody.parse({ model: 'm', messages, ...extra }))
      .generationParams
  }

  function responsesParams(extra: Record<string, unknown>) {
    return toSdkResponsesArgs(responsesBody.parse({ model: 'm', input: 'hi', ...extra }))
      .generationParams
  }

  it('leaves an unset chat value to the SDK default', () => {
    assert.equal(chatParams({ tools }), undefined)
  })

  it('forwards an explicit false on a chat request', () => {
    assert.deepEqual(chatParams({ tools, parallel_tool_calls: false }), {
      parallelToolCalls: false
    })
  })

  it('rides along with tool_choice', () => {
    assert.deepEqual(chatParams({ tools, tool_choice: 'required', parallel_tool_calls: true }), {
      toolChoice: 'required',
      parallelToolCalls: true
    })
  })

  it('forwards an explicit responses value, echoes true when unset', () => {
    const responsesTools = [
      { type: 'function', name: 'get_weather', parameters: { type: 'object' } }
    ]
    const unset = toSdkResponsesArgs(
      responsesBody.parse({ model: 'm', input: 'hi', tools: responsesTools })
    )
    assert.equal(unset.generationParams, undefined)
    assert.equal(unset.parallelToolCalls, true)
    assert.deepEqual(responsesParams({ tools: responsesTools, parallel_tool_calls: false }), {
      parallelToolCalls: false
    })
  })
})

describe('stop sequences', () => {
  const messages = [{ role: 'user', content: 'hi' }]

  it('normalizes a string or an array and drops empty strings', () => {
    assert.deepEqual(extractStopSequences('END'), ['END'])
    assert.deepEqual(extractStopSequences(['', 'a', 'b']), ['a', 'b'])
    assert.equal(extractStopSequences(['']), undefined)
    assert.equal(extractStopSequences(null), undefined)
    assert.equal(extractStopSequences(undefined), undefined)
  })

  it('carries chat stop strings to the SDK args', () => {
    const args = toSdkChatArgs(chatCompletionsBody.parse({ model: 'm', messages, stop: ['\t\t'] }))
    assert.deepEqual(args.stopSequences, ['\t\t'])
  })

  it('rejects more than 4 stop strings', () => {
    const stop = ['a', 'b', 'c', 'd']
    assert.equal(chatCompletionsBody.safeParse({ model: 'm', messages, stop }).success, true)
    const tooMany = [...stop, 'e']
    assert.equal(
      chatCompletionsBody.safeParse({ model: 'm', messages, stop: tooMany }).success,
      false
    )
  })

  it('rejects a stop value that is not a string or string array', () => {
    assert.equal(chatCompletionsBody.safeParse({ model: 'm', messages, stop: 3 }).success, false)
  })
})
