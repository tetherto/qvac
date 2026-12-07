'use strict'

// Unit tests for scripts/check-cpp-skips.js.
//
//   node --test scripts/__tests__/check-cpp-skips.test.js

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { testCases, patternMatches, findSkipProblems } = require('../check-cpp-skips')

const packageRoot = path.resolve(__dirname, '../..')

// The shape gtest's --gtest_output=xml writes: a skip carries result="skipped"
// and a <skipped> child with the GTEST_SKIP() message.
function results(cases) {
  const body = cases
    .map(({ suite, name, skip }) =>
      skip === undefined
        ? `    <testcase name="${name}" status="run" result="completed" time="0.1" classname="${suite}" />`
        : `    <testcase name="${name}" status="run" result="skipped" time="0" classname="${suite}">\n` +
          `      <skipped message="${skip}"><![CDATA[${skip}]]></skipped>\n    </testcase>`
    )
    .join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites tests="${cases.length}">\n  <testsuite name="All">\n${body}\n  </testsuite>\n</testsuites>\n`
}

test('reads passed and skipped cases with the skip message', () => {
  const xml = results([
    { suite: 'ParlerRealGguf', name: 'ConstructLoadUnloadIfAvailable' },
    {
      suite: 'MossRealGguf',
      name: 'BatchSynthesisRoundTrip',
      skip: 'set QVAC_TEST_MOSS_BACKBONE_GGUF &amp; friends'
    }
  ])
  assert.deepEqual(testCases(xml), [
    { name: 'ParlerRealGguf.ConstructLoadUnloadIfAvailable', skipped: false, message: '' },
    {
      name: 'MossRealGguf.BatchSynthesisRoundTrip',
      skipped: true,
      message: 'set QVAC_TEST_MOSS_BACKBONE_GGUF & friends'
    }
  ])
})

test('a wildcard covers a suite and nothing past it', () => {
  assert.ok(patternMatches('MossRealGguf.*', 'MossRealGguf.BatchSynthesisRoundTrip'))
  assert.ok(!patternMatches('MossRealGguf.*', 'MossSpeechRealGguf.Answers'))
  assert.ok(!patternMatches('Audio8RealGguf.Vulkan', 'Audio8RealGguf.VulkanTextOnly'))
})

test('a skip of a staged fixture fails with its message', () => {
  const xml = results([
    { suite: 'MossRealGguf', name: 'BatchSynthesisRoundTrip', skip: 'no backbone' },
    {
      suite: 'ParlerRealGguf',
      name: 'ProcessRejectsWrongAnyInputType',
      skip: 'Set QVAC_TEST_PARLER_GGUF to enable.'
    }
  ])
  assert.deepEqual(findSkipProblems(xml, { 'MossRealGguf.*': 'too large for a PR lane' }), [
    'ParlerRealGguf.ProcessRejectsWrongAnyInputType skipped: Set QVAC_TEST_PARLER_GGUF to enable.'
  ])
})

test('an allowed skip needs a reason and a test that exists', () => {
  const xml = results([{ suite: 'ParlerRealGguf', name: 'ConstructLoadUnloadIfAvailable' }])
  assert.deepEqual(
    findSkipProblems(xml, { 'ParlerRealGguf.*': ' ', 'GoneRealGguf.*': 'removed' }),
    [
      'ParlerRealGguf.*: an allowed skip needs a reason',
      'GoneRealGguf.*: allowed to skip, but no test by that name ran'
    ]
  )
})

test('results without test cases fail', () => {
  assert.deepEqual(findSkipProblems('<testsuites tests="0"></testsuites>', {}), [
    'the results hold no test cases'
  ])
})

test('every allowed skip names a suite the C++ tests define', () => {
  const { allowed } = JSON.parse(
    fs.readFileSync(path.join(packageRoot, 'ci', 'cpp-allowed-skips.json'), 'utf8')
  )
  const testsDir = path.join(packageRoot, 'addon', 'tests')
  const sources = fs
    .readdirSync(testsDir)
    .filter((file) => file.endsWith('.cpp'))
    .map((file) => fs.readFileSync(path.join(testsDir, file), 'utf8'))
    .join('\n')
  const defined = Array.from(
    sources.matchAll(/\bTEST(?:_F)?\(\s*(\w+)\s*,\s*(\w+)\s*\)/g),
    (match) => `${match[1]}.${match[2]}`
  )
  for (const [pattern, reason] of Object.entries(allowed)) {
    assert.ok(reason.trim().length > 0, `${pattern} needs a reason`)
    assert.ok(
      defined.some((name) => patternMatches(pattern, name)),
      `${pattern} matches no TEST() in addon/tests`
    )
  }
})

test('ci/cpp-run.sh sets every fixture variable a gated C++ test reads', () => {
  const runScript = fs.readFileSync(path.join(packageRoot, 'ci', 'cpp-run.sh'), 'utf8')
  const exported = new Set(
    Array.from(runScript.matchAll(/^export (QVAC_TEST_\w+)=/gm), (m) => m[1])
  )
  // Variables only the allowed skips read (MOSS-TTS and MOSS-Speech models) or
  // that switch a test to a GPU path the CPU runner does not have.
  const unstaged = new Set([
    'QVAC_TEST_MOSS_BACKBONE_GGUF',
    'QVAC_TEST_MOSS_DECODER_GGUF',
    'QVAC_TEST_MOSS_SPEECH_GGUF',
    'QVAC_TEST_MOSS_SPEECH_CODEC_GGUF',
    'QVAC_TEST_MOSS_GPU',
    'QVAC_TEST_MOSS_SFX_GPU',
    'QVAC_TEST_MOSS_SPEECH_GPU',
    'QVAC_TEST_AUDIO8_VULKAN',
    'QVAC_TEST_AUDIO8_BACKENDS_DIR'
  ])
  const testsDir = path.join(packageRoot, 'addon', 'tests')
  const read = new Set()
  for (const file of fs.readdirSync(testsDir).filter((name) => name.endsWith('.cpp'))) {
    const source = fs.readFileSync(path.join(testsDir, file), 'utf8')
    for (const match of source.matchAll(/"(QVAC_TEST_\w+)"/g)) read.add(match[1])
  }
  const missing = [...read].filter((name) => !exported.has(name) && !unstaged.has(name)).sort()
  assert.deepEqual(missing, [])
})
