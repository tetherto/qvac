import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  flattenContent,
  flattenMessages,
  makeThinkSplitter,
  OMITTED_IMAGE_NOTE,
  UNAVAILABLE_IMAGE_NOTE,
  transformSSEChunk,
  type SSEChunk
} from '../src/shim.ts'

test('flattenContent leaves strings and nullish untouched', () => {
  assert.equal(flattenContent('hello'), 'hello')
  assert.equal(flattenContent(null), null)
  assert.equal(flattenContent(undefined), undefined)
})

test('flattenContent concatenates text parts and drops other non-image parts', () => {
  const parts = [
    { type: 'text', text: 'Hello ' },
    { type: 'text', text: 'world' },
    { type: 'input_audio', input_audio: { data: '...' } }
  ]
  assert.equal(flattenContent(parts), 'Hello world')
})

const PNG = { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } }
const JPEG = { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,/9j/4A==' } }
const WEBP = { type: 'image_url', image_url: { url: 'data:image/webp;base64,AAAA' } }
const REMOTE = { type: 'image_url', image_url: 'https://example.com/cat.png' }
// A JPEG payload sent as PNG, which serve answers 400 for.
const MISLABELED = { type: 'image_url', image_url: { url: 'data:image/png;base64,/9j/4A==' } }

test('flattenContent drops images for a text-only model', () => {
  assert.equal(flattenContent([{ type: 'text', text: 'What is this?' }, PNG]), 'What is this?')
})

test('flattenContent keeps text and readable images as parts when asked to', () => {
  const text = { type: 'text', text: 'Compare these.' }
  const parts = [
    text,
    { type: 'file', file: { filename: 'spec.pdf', file_data: 'data:application/pdf;base64,AAAA' } },
    PNG,
    { type: 'input_audio', input_audio: { data: '...' } }
  ]
  assert.deepEqual(flattenContent(parts, 'keep'), [text, PNG])
})

test('flattenContent replaces an image serve cannot read with a note', () => {
  const text = { type: 'text', text: 'Look: ' }
  const note = { type: 'text', text: OMITTED_IMAGE_NOTE }
  assert.deepEqual(flattenContent([text, WEBP, PNG, REMOTE], 'keep'), [text, note, PNG, note])
  assert.equal(flattenContent([text, WEBP], 'keep'), `Look: ${OMITTED_IMAGE_NOTE}`)
})

test('flattenContent replaces an image whose bytes do not match its type with a note', () => {
  const note = { type: 'text', text: OMITTED_IMAGE_NOTE }
  const empty = { type: 'image_url', image_url: { url: 'data:image/png;base64,' } }
  assert.deepEqual(flattenContent([JPEG, MISLABELED, empty], 'keep'), [JPEG, note, note])
})

test('flattenMessages keeps images on user messages only', () => {
  const body = {
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'See ' }, PNG] },
      { role: 'tool', content: [{ type: 'text', text: 'shot ' }, PNG] }
    ]
  }
  const out = flattenMessages(body, { images: 'on' })
  assert.deepEqual(out.messages?.[0]?.content, [{ type: 'text', text: 'See ' }, PNG])
  assert.equal(out.messages?.[1]?.content, `shot ${OMITTED_IMAGE_NOTE}`)
})

test('flattenMessages says so when the model was loaded without image support', () => {
  const body = {
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'See ' }, PNG] },
      { role: 'tool', content: [PNG] }
    ]
  }
  const out = flattenMessages(body, { images: 'unavailable' })
  assert.equal(out.messages?.[0]?.content, `See ${UNAVAILABLE_IMAGE_NOTE}`)
  assert.equal(out.messages?.[1]?.content, UNAVAILABLE_IMAGE_NOTE)
})

test('flattenMessages flattens every message content in place', () => {
  const body = {
    model: 'qwen3.5-9b',
    messages: [
      { role: 'system', content: [{ type: 'text', text: 'sys' }] },
      { role: 'user', content: 'plain' }
    ]
  }
  const out = flattenMessages(body)
  assert.equal(out.messages?.[0]?.content, 'sys')
  assert.equal(out.messages?.[1]?.content, 'plain')
})

test('think splitter routes inner text to reasoning and strips tags', () => {
  const split = makeThinkSplitter()
  const out = split('<think>reasoning</think>answer')
  assert.equal(out.reasoning, 'reasoning')
  assert.equal(out.content, 'answer')
})

test('think splitter handles a tag split across chunk boundaries', () => {
  const split = makeThinkSplitter()
  const a = split('before <thi')
  assert.equal(a.content, 'before ')
  assert.equal(a.reasoning, '')
  const b = split('nk>secret')
  assert.equal(b.content, '')
  assert.equal(b.reasoning, 'secret')
  const c = split(' more</think>tail')
  assert.equal(c.reasoning, ' more')
  assert.equal(c.content, 'tail')
})

test('think splitter flushes a final partial tag as content', () => {
  const split = makeThinkSplitter()
  const out = split('answer <thi')
  assert.equal(out.content, 'answer ')
  assert.equal(out.reasoning, '')
  assert.deepEqual(split.flush(), { content: '<thi', reasoning: '' })
})

test('think splitter flushes unfinished reasoning at stream end', () => {
  const split = makeThinkSplitter()
  const out = split('<think>reasoning')
  assert.equal(out.content, '')
  assert.equal(out.reasoning, 'reasoning')
  assert.deepEqual(split.flush(), { content: '', reasoning: '' })
})

test('transformSSEChunk emits a reasoning chunk then a content chunk', () => {
  const split = makeThinkSplitter()
  const chunk: SSEChunk = {
    id: 'x',
    choices: [{ index: 0, delta: { content: '<think>why</think>hi' } }]
  }
  const out = transformSSEChunk(chunk, split)
  assert.equal(out.length, 2)
  assert.equal(
    (out[0]?.choices?.[0]?.delta as { reasoning_content?: string }).reasoning_content,
    'why'
  )
  assert.equal((out[1]?.choices?.[0]?.delta as { content?: string }).content, 'hi')
})

test('transformSSEChunk passes through chunks without a string content delta', () => {
  const split = makeThinkSplitter()
  const roleChunk: SSEChunk = { choices: [{ index: 0, delta: { role: 'assistant' } }] }
  assert.deepEqual(transformSSEChunk(roleChunk, split), [roleChunk])

  const finishChunk: SSEChunk = { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }
  assert.deepEqual(transformSSEChunk(finishChunk, split), [finishChunk])
})

test('transformSSEChunk preserves tool_calls deltas alongside emptied content', () => {
  const split = makeThinkSplitter()
  const chunk: SSEChunk = {
    choices: [{ index: 0, delta: { content: '', tool_calls: [{ index: 0, id: 't1' }] } }]
  }
  const out = transformSSEChunk(chunk, split)
  assert.equal(out.length, 1)
  assert.ok((out[0]?.choices?.[0]?.delta as { tool_calls?: unknown[] }).tool_calls)
})
