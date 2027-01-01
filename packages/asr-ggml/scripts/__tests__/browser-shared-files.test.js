'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const packageRoot = path.resolve(__dirname, '../..')
const llmBrowser = path.resolve(packageRoot, '../llm-llamacpp/browser')

// These browser helpers are the LLM addon's, copied with a one-line header.
for (const file of ['fatal-error.js', 'infer-base.js', 'model-files.js', 'retryable-module.js']) {
  test(`browser/${file} matches the LLM addon's copy`, () => {
    const lines = readFileSync(path.join(packageRoot, 'browser', file), 'utf8').split('\n')
    assert.equal(
      lines[0],
      `// Same as packages/llm-llamacpp/browser/${file}. Change both together.`
    )
    assert.equal(lines.slice(1).join('\n'), readFileSync(path.join(llmBrowser, file), 'utf8'))
  })
}
