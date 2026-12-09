import test from 'node:test'
import assert from 'node:assert/strict'

import {
  SDK_ARCHITECTURE_WINDOW,
  addedModels,
  annotation,
  checkAgainstBase,
  checkModel,
  formatReport,
  httpRangeReader,
  llamacppVersions,
  modelsFromConstants,
  modelsFromRegistry,
  parseGgufHeader,
  toolMarkup,
  uniqueByFile,
  withoutBaseWarnings,
} from '../lib/tool-dialects.mjs'

// A GGUF v3 header. A value is a string, { floats: n } (an f32 array that pushes
// later keys past an offset) or { strings: [...] } (like the tokenizer vocabulary).
function gguf(entries, { bigEndian = false } = {}) {
  const parts = []
  const u32 = (v) => {
    const b = Buffer.alloc(4)
    bigEndian ? b.writeUInt32BE(v) : b.writeUInt32LE(v)
    parts.push(b)
  }
  const u64 = (v) => {
    const b = Buffer.alloc(8)
    bigEndian ? b.writeBigUInt64BE(BigInt(v)) : b.writeBigUInt64LE(BigInt(v))
    parts.push(b)
  }
  const str = (s) => {
    const b = Buffer.from(s, 'utf8')
    u64(b.length)
    parts.push(b)
  }
  parts.push(Buffer.from('GGUF'))
  u32(3)
  u64(0)
  u64(entries.length)
  for (const [key, value] of entries) {
    str(key)
    if (typeof value === 'string') {
      u32(8)
      str(value)
    } else if (value.strings) {
      u32(9)
      u32(8)
      u64(value.strings.length)
      value.strings.forEach(str)
    } else {
      u32(9)
      u32(6)
      u64(value.floats)
      parts.push(Buffer.alloc(value.floats * 4))
    }
  }
  return new Uint8Array(Buffer.concat(parts))
}

const reader = (bytes, calls = []) => (start, end) => {
  calls.push([start, end])
  return Promise.resolve(bytes.subarray(start, end))
}
const readerFor = (files) => (url) => reader(files[url])

const TOOL_TEMPLATE = '{% if tools %}<|tool_call_start|>{{ tools }}<|tool_call_end|>{% endif %}'

test('parseGgufHeader reads the architecture and the chat template', async () => {
  const bytes = gguf([
    ['general.architecture', 'qwen3'],
    ['tokenizer.ggml.tokens', { strings: Array.from({ length: 50_000 }, (_, i) => `token-${i}`) }],
    ['tokenizer.ggml.scores', { floats: 50_000 }],
    ['tokenizer.chat_template', TOOL_TEMPLATE],
  ])
  const header = await parseGgufHeader(reader(bytes))
  assert.equal(header.architecture, 'qwen3')
  assert.equal(header.chatTemplate, TOOL_TEMPLATE)
})

test('parseGgufHeader reads a header longer than several chunks', async () => {
  const bytes = gguf([
    ['general.architecture', 'qwen3'],
    ['tokenizer.ggml.scores', { floats: 3_000_000 }],
    ['tokenizer.chat_template', TOOL_TEMPLATE],
  ])
  const calls = []
  assert.equal((await parseGgufHeader(reader(bytes, calls))).chatTemplate, TOOL_TEMPLATE)
  assert.ok(calls.length >= 3, `${calls.length} reads`)
})

test('parseGgufHeader stops at the architecture when asked, and reads big-endian headers', async () => {
  const calls = []
  const bytes = gguf([['general.architecture', 'lfm2'], ['tokenizer.chat_template', 'x']], { bigEndian: true })
  const header = await parseGgufHeader(reader(bytes, calls), { untilArchitecture: true })
  assert.equal(header.architecture, 'lfm2')
  assert.equal(header.chatTemplate, undefined)
  assert.equal(calls.length, 1)
})

test('parseGgufHeader rejects a file that is not GGUF or ends inside its header', async () => {
  await assert.rejects(parseGgufHeader(reader(new Uint8Array(Buffer.from('not a gguf file')))), /not a GGUF/)
  const bytes = gguf([['general.architecture', 'qwen3']])
  await assert.rejects(parseGgufHeader(reader(bytes.subarray(0, bytes.length - 2))), /ends inside the header/)
})

test('toolMarkup lists the tool-call tags of a template', () => {
  assert.deepEqual(toolMarkup(TOOL_TEMPLATE), ['<|tool_call_start|>', '<|tool_call_end|>'])
  assert.deepEqual(toolMarkup('<｜DSML｜invoke name="x"><｜User｜>'), [])
  assert.deepEqual(toolMarkup('<tool_call>{name}<arg_key>k</arg_key></tool_call><|im_end|>'), [
    '<tool_call>',
    '<arg_key>',
    '</arg_key>',
    '</tool_call>',
  ])
})

const hf = (file) => `https://huggingface.co/org/repo/resolve/abc/${file}`
const model = (file, name) => ({ key: file, name, path: file, url: hf(file), label: name ?? file })

test('checkModel: a known architecture or family name is ok', async () => {
  const files = {
    [hf('a.gguf')]: gguf([['general.architecture', 'inkling2_loop']]),
    [hf('b.gguf')]: gguf([['general.architecture', 'qwen3']]),
    [hf('gpt-oss-20b.gguf')]: gguf([['general.architecture', 'gpt-oss']]),
  }
  const results = await Promise.all(
    ['a.gguf', 'b.gguf', 'gpt-oss-20b.gguf'].map((f) => checkModel(model(f), readerFor(files))),
  )
  assert.deepEqual(
    results.map((r) => [r.level, r.match.dialect, r.match.source]),
    [
      ['ok', 'inkling', 'architecture'],
      ['ok', 'hermes', 'default'],
      ['ok', 'harmony', 'name'],
    ],
  )
})

test('checkModel: an unknown family with tool calling in its template is a warning that names the markup', async () => {
  const files = {
    [hf('m.gguf')]: gguf([['general.architecture', 'newfamily7'], ['tokenizer.chat_template', TOOL_TEMPLATE]]),
  }
  const result = await checkModel(model('m.gguf'), readerFor(files))
  assert.equal(result.level, 'warning')
  assert.match(result.reason, /newfamily7 is not known/)
  assert.match(result.reason, /<\|tool_call_start\|>/)
})

test('checkModel: an unknown family without tool calling is a notice', async () => {
  const files = { [hf('m.gguf')]: gguf([['general.architecture', 'ocrnet'], ['tokenizer.chat_template', '{{ messages }}']]) }
  const result = await checkModel(model('m.gguf'), readerFor(files))
  assert.equal(result.level, 'notice')
})

test('checkModel: a family known only by name is a warning', async () => {
  const files = { [hf('DeepSeek-V4.2-Flash.gguf')]: gguf([['general.architecture', 'deepseek42']]) }
  const result = await checkModel(model('DeepSeek-V4.2-Flash.gguf'), readerFor(files))
  assert.equal(result.level, 'warning')
  assert.equal(result.match.dialect, 'dsml')
  assert.match(result.reason, /only its name selects dsml/)
})

test('checkModel: a name and an architecture that disagree are a warning', async () => {
  const files = {
    [hf('gemma-4-tune.gguf')]: gguf([['general.architecture', 'qwen35']]),
    [hf('lfm2-on-qwen3.gguf')]: gguf([['general.architecture', 'qwen3']]),
  }
  const mapped = await checkModel(model('gemma-4-tune.gguf'), readerFor(files))
  assert.equal(mapped.level, 'warning')
  assert.match(mapped.reason, /name selects gemma4, but its architecture qwen35 selects qwen35/)
  const listed = await checkModel(model('lfm2-on-qwen3.gguf'), readerFor(files))
  assert.equal(listed.level, 'warning')
  assert.match(listed.reason, /name selects pythonic, but its architecture qwen3 selects hermes/)
})

test('checkModel: an architecture past the SDK read window is a warning', async () => {
  const files = {
    [hf('m.gguf')]: gguf([
      ['tokenizer.ggml.scores', { floats: SDK_ARCHITECTURE_WINDOW / 4 }],
      ['general.architecture', 'qwen35'],
    ]),
  }
  const result = await checkModel(model('m.gguf'), readerFor(files))
  assert.equal(result.level, 'warning')
  assert.match(result.reason, /past the first/)
})

test('checkModel: drafters and projectors are skipped, unreadable headers warn', async () => {
  const files = {
    [hf('d.gguf')]: gguf([['general.architecture', 'dflash']]),
    [hf('x.gguf')]: new Uint8Array(Buffer.from('<html>not found</html>')),
  }
  assert.equal((await checkModel(model('d.gguf'), readerFor(files))).level, 'skipped')
  const broken = await checkModel(model('x.gguf'), readerFor(files))
  assert.equal(broken.level, 'warning')
  assert.match(broken.reason, /cannot read the GGUF header/)
})

test('checkModel: a model not on Hugging Face is checked by name only', async () => {
  const s3 = (name) => ({ key: name, name, path: `${name}.gguf`, url: undefined, label: name })
  assert.equal((await checkModel(s3('GPT_OSS_120B'), () => assert.fail())).level, 'ok')
  assert.equal((await checkModel(s3('QWEN3_4B'), () => assert.fail())).level, 'notice')
  const added = await checkModel(s3('NEWFAMILY_7B'), () => assert.fail(), { added: true })
  assert.equal(added.level, 'warning', 'a model the pull request adds cannot pass unread')
})

test('checkModel uses the classify it is given', async () => {
  const files = { [hf('m.gguf')]: gguf([['general.architecture', 'inkling2_loop'], ['tokenizer.chat_template', TOOL_TEMPLATE]]) }
  const before = () => ({ dialect: 'hermes', source: 'unknown' })
  assert.equal((await checkModel(model('m.gguf'), readerFor(files))).level, 'ok')
  assert.equal((await checkModel(model('m.gguf'), readerFor(files), { classify: before })).level, 'warning')
})

test('checkAgainstBase reports a warning the base had as a notice, but not one a rename adds', async () => {
  const files = {
    [hf('qwen-tune.gguf')]: gguf([['general.architecture', 'qwen3']]),
    [hf('gone.gguf')]: new Uint8Array(0),
  }
  const unknown = () => ({ dialect: 'hermes', source: 'unknown' })
  const base = {
    models: new Map([
      ['qwen-tune.gguf', model('qwen-tune.gguf', 'QWEN3_TUNE')],
      ['gone.gguf', model('gone.gguf', 'GONE')],
    ]),
    classify: (...args) => (args[2] === undefined ? unknown() : { dialect: 'hermes', source: 'default' }),
  }
  const known = await checkAgainstBase(model('gone.gguf', 'GONE'), readerFor(files), { base })
  assert.equal(known.level, 'notice')
  assert.match(known.reason, /^already on the base branch/)

  const noTables = { models: base.models }
  const unreadable = await checkAgainstBase(model('gone.gguf', 'GONE'), readerFor(files), { base: noTables })
  assert.equal(unreadable.level, 'notice', 'a base without the tables file is checked with the current ones')

  const renamed = await checkAgainstBase({ ...model('qwen-tune.gguf', 'LFM2_TUNE'), key: 'qwen-tune.gguf' }, readerFor(files), { base })
  assert.equal(renamed.level, 'warning', 'the base name matched no family, so the mismatch is new')
})

test('withoutBaseWarnings keeps only warnings the base revision lacks', () => {
  const warning = { model: { label: 'M' }, level: 'warning', reason: 'HTTP 404' }
  assert.deepEqual(withoutBaseWarnings(warning, { level: 'warning' }), {
    ...warning,
    level: 'notice',
    reason: 'already on the base branch: HTTP 404',
  })
  assert.equal(withoutBaseWarnings(warning, { level: 'ok' }), warning)
  assert.equal(withoutBaseWarnings({ ...warning, level: 'ok' }, { level: 'warning' }).level, 'ok')
})

test('modelsFromRegistry keeps first shards of completion GGUFs under either engine name', () => {
  const entry = (source, engine = '@qvac/llm-llamacpp') => ({ source, engine })
  const models = modelsFromRegistry([
    entry('https://huggingface.co/o/r/blob/main/m-00001-of-00002.gguf'),
    entry('https://huggingface.co/o/r/resolve/abc/canonical.gguf', 'llamacpp-completion'),
    entry('https://huggingface.co/o/r/blob/main/m-00002-of-00002.gguf'),
    entry('https://huggingface.co/o/r/resolve/abc/mmproj-F16.gguf'),
    entry('https://huggingface.co/o/r/resolve/abc/w.gguf', '@qvac/embed-llamacpp'),
    entry('s3:///bucket/m.gguf'),
    entry('s3:///bucket/m.tensors.txt'),
  ])
  assert.deepEqual(
    models.map((m) => [m.path, m.url]),
    [
      ['m-00001-of-00002.gguf', 'https://huggingface.co/o/r/resolve/main/m-00001-of-00002.gguf'],
      ['canonical.gguf', 'https://huggingface.co/o/r/resolve/abc/canonical.gguf'],
      ['m.gguf', undefined],
    ],
  )
})

test('modelsFromConstants keeps completion models and names them by constant', () => {
  const constant = (name, registryPath, engine = 'llamacpp-completion', registrySource = 'hf') => ({
    name,
    registryPath,
    registrySource,
    engine,
  })
  const models = modelsFromConstants([
    constant('QWEN3_1_7B', 'o/r/resolve/abc/Qwen3-1.7B.gguf'),
    constant('MMPROJ_X', 'o/r/resolve/abc/mmproj-x.gguf'),
    constant('EMBED', 'o/r/resolve/abc/e.gguf', 'llamacpp-embedding'),
    constant('BITNET', 'qvac/bitnet.gguf', 'llamacpp-completion', 's3'),
  ])
  assert.deepEqual(
    models.map((m) => [m.name, m.url]),
    [
      ['QWEN3_1_7B', 'https://huggingface.co/o/r/resolve/abc/Qwen3-1.7B.gguf'],
      ['BITNET', undefined],
    ],
  )
})

test('uniqueByFile keeps the first entry for each file', () => {
  const constant = model('a.gguf', 'A')
  const registry = { ...model('a.gguf'), label: 'https://huggingface.co/...' }
  const s3 = { key: 's3:///m.gguf', name: 'M', url: undefined, label: 'M' }
  assert.deepEqual(uniqueByFile([constant, registry, s3, { ...s3 }]), [constant, s3])
})

test('addedModels returns new files and renamed constants', () => {
  const base = [model('a.gguf', 'A'), model('b.gguf', 'B')]
  const head = [model('a.gguf', 'A'), model('b.gguf', 'B2'), model('c.gguf', 'C')]
  assert.deepEqual(
    addedModels(head, base).map((m) => m.label),
    ['B2', 'C'],
  )
})

test('llamacppVersions changes only when an @qvac/llm-llamacpp range changes', () => {
  const a = { dependencies: { zod: '^4' }, peerDependencies: { '@qvac/llm-llamacpp': '^0.74.0' } }
  const b = { dependencies: { zod: '^5' }, peerDependencies: { '@qvac/llm-llamacpp': '^0.74.0' } }
  const c = { dependencies: { zod: '^5' }, peerDependencies: { '@qvac/llm-llamacpp': '^0.74.1' } }
  assert.equal(llamacppVersions(a), llamacppVersions(b))
  assert.notEqual(llamacppVersions(b), llamacppVersions(c))
  assert.equal(llamacppVersions(undefined), llamacppVersions({}))
})

function fakeFetch(replies) {
  const requests = []
  const fetchImpl = async (_url, init) => {
    requests.push(init.headers.Range)
    const reply = replies.shift()
    if (reply instanceof Error) throw reply
    return new Response(reply.body ?? null, { status: reply.status })
  }
  return { requests, read: httpRangeReader({ fetchImpl, retries: 2, retryDelayMs: 0 })('https://huggingface.co/x') }
}

test('httpRangeReader sends a Range header and retries network errors and 5xx', async () => {
  const { requests, read } = fakeFetch([
    new Error('socket hang up'),
    { status: 503 },
    { status: 206, body: new Uint8Array([2, 3, 4]) },
  ])
  assert.deepEqual([...(await read(2, 5))], [2, 3, 4])
  assert.deepEqual(requests, ['bytes=2-4', 'bytes=2-4', 'bytes=2-4'])
})

test('httpRangeReader retries a body cut off mid-read', async () => {
  const cut = new ReadableStream({ start: (controller) => controller.error(new Error('terminated')) })
  const { requests, read } = fakeFetch([
    { status: 206, body: cut },
    { status: 206, body: new Uint8Array([7]) },
  ])
  assert.deepEqual([...(await read(0, 1))], [7])
  assert.equal(requests.length, 2)
})

test('httpRangeReader fails at once on 4xx and on a reply that ignores Range', async () => {
  const missing = fakeFetch([{ status: 404 }])
  await assert.rejects(missing.read(0, 4), /HTTP 404/)
  assert.equal(missing.requests.length, 1)

  const whole = fakeFetch([{ status: 200, body: new Uint8Array(8) }])
  await assert.rejects(whole.read(0, 4), /ignored the Range header/)
})

test('httpRangeReader reads past the end of the file as empty', async () => {
  const { read } = fakeFetch([{ status: 416 }])
  assert.equal((await read(100, 200)).length, 0)
})

test('annotation escapes the message and skips ok results', () => {
  const result = { model: { label: 'M' }, level: 'warning', reason: '100% <x>\nnext' }
  assert.equal(annotation(result), '::warning title=Tool-call format::M: 100%25 <x>%0Anext')
  assert.equal(annotation({ ...result, level: 'ok' }), undefined)
})

test('formatReport puts warnings in a table and folds the rest', () => {
  const report = formatReport(
    [
      { model: { label: 'GOOD' }, level: 'ok', architecture: 'qwen3', match: { dialect: 'hermes', source: 'default' } },
      { model: { label: 'BAD\n::error::x' }, level: 'warning', architecture: 'x|y', reason: 'a | b \\ <tools>' },
    ],
    'Models this pull request adds',
  )
  assert.match(report, /2 model file\(s\), 1 warning\(s\), 0 notice\(s\)/)
  assert.ok(report.indexOf('`BAD ::error::x`') < report.indexOf('<details>'))
  assert.ok(!report.split('\n').some((line) => line.startsWith('::')), 'no line starts a workflow command')
  assert.ok(report.indexOf('`GOOD`') > report.indexOf('<details>'))
  assert.ok(report.includes('a \\| b \\\\ &lt;tools>'), 'pipes, backslashes and tags are escaped')
})
