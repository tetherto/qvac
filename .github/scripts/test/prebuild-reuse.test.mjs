import assert from 'node:assert/strict'
import test from 'node:test'

import { legKey, WEB } from '../prebuild-reuse.mjs'

const row = {
  slug: 'llm-llamacpp',
  config: 'linux-x64',
  dir: 'packages/llm-llamacpp',
  runner: 'linux-x64',
  providers: []
}

test('changing the executing workflow invalidates a prebuild for the same source checkout', () => {
  const tree = () => 'same PR source'
  assert.notEqual(legKey(row, tree), legKey(row, tree, 'trusted workflow'))
  assert.notEqual(
    legKey(row, tree, 'old trusted workflow'),
    legKey(row, tree, 'new trusted workflow')
  )
})

const webInputs = {
  'llm-llamacpp': [
    'packages/llm-llamacpp/scripts/build-web.mjs',
    'packages/llm-llamacpp/scripts/validate-web-prebuild.mjs',
    'packages/llm-llamacpp/scripts/npm-command.cjs',
    'packages/llm-llamacpp/web/source-lock.json',
    'packages/llm-llamacpp/web/CMakeLists.txt',
    'packages/llm-llamacpp/web/include/qvac-fabric.h',
    'packages/llm-llamacpp/addon/src/js-interface/web/binding.cpp'
  ],
  'asr-ggml': [
    'packages/asr-ggml/scripts/build-web.mjs',
    'packages/asr-ggml/scripts/validate-web-prebuild.mjs',
    'packages/asr-ggml/scripts/npm-cli.js',
    'packages/asr-ggml/web/source-lock.json',
    'packages/asr-ggml/web/CMakeLists.txt',
    'packages/asr-ggml/web/include/qvac-fabric.h',
    'packages/asr-ggml/addon/src/js-interface/web/binding.cpp'
  ]
}

function webTrees(addonRow, inputs, changed) {
  return (paths) => {
    if (paths.includes(addonRow.dir)) {
      return inputs.map((path) => `${path === changed ? 'changed' : 'base'}\t${path}`).join('\n')
    }
    return 'shared\tpnpm-lock.yaml'
  }
}

for (const [slug, inputs] of Object.entries(webInputs)) {
  const addonRow = { ...row, slug, dir: `packages/${slug}` }

  test(`${slug} browser engine inputs participate in its linux-x64 prebuild reuse key`, () => {
    for (const input of inputs) assert.match(input, WEB)
    const baseline = legKey(addonRow, webTrees(addonRow, inputs))
    for (const changed of inputs) {
      assert.notEqual(legKey(addonRow, webTrees(addonRow, inputs, changed)), baseline, changed)
    }
  })

  test(`${slug} browser engine inputs do not invalidate its native-only prebuilds`, () => {
    const nativeOnlyRow = { ...addonRow, config: 'darwin-arm64' }
    const baseline = legKey(nativeOnlyRow, webTrees(nativeOnlyRow, inputs))
    for (const changed of inputs) {
      assert.equal(legKey(nativeOnlyRow, webTrees(nativeOnlyRow, inputs, changed)), baseline, changed)
    }
  })
}

test("another addon's web CMake file remains a native prebuild input", () => {
  const otherRow = {
    ...row,
    slug: 'embed-llamacpp',
    dir: 'packages/embed-llamacpp'
  }
  const input = 'packages/embed-llamacpp/web/CMakeLists.txt'
  const tree = (paths) =>
    paths.includes(otherRow.dir) ? `base\t${input}` : 'shared\tpnpm-lock.yaml'
  const changedTree = (paths) =>
    paths.includes(otherRow.dir) ? `changed\t${input}` : 'shared\tpnpm-lock.yaml'

  assert.doesNotMatch(input, WEB)
  assert.notEqual(legKey(otherRow, changedTree), legKey(otherRow, tree))
})

test('ASR native changes invalidate TTS desktop prebuilds', () => {
  const desktop = { ...row, slug: 'tts-ggml', dir: 'packages/tts-ggml' }
  const mobile = { ...desktop, config: 'ios-arm64' }
  const asr = 'packages/asr-ggml'
  const tree = (id) => (paths) => (paths.includes(asr) ? `${id}\t${asr}/CMakeLists.txt` : '')

  assert.notEqual(legKey(desktop, tree('old')), legKey(desktop, tree('new')))
  assert.equal(legKey(mobile, tree('old')), legKey(mobile, tree('new')))
})

test('changing only the diffusion engine pin invalidates its prebuild', () => {
  const diffusion = { ...row, slug: 'diffusion-cpp', dir: 'packages/diffusion-cpp' }
  const manifest = `${diffusion.dir}/cmake/diffusion-source.json`
  const tree = (revision) => (paths) =>
    paths.includes(diffusion.dir) ? `${revision}\t${manifest}` : 'shared\tpnpm-lock.yaml'

  assert.notEqual(legKey(diffusion, tree('old')), legKey(diffusion, tree('new')))
  assert.equal(legKey(row, tree('old')), legKey(row, tree('new')))
})
