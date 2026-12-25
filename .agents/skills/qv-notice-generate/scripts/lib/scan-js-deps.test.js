'use strict'

const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const { collectInstalledProductionKeys, collectWorkspaceSiblings } = require('./scan-js-deps')

describe('collectWorkspaceSiblings', () => {
  const manifests = new Map([
    ['@qvac/inference', { manifest: { name: '@qvac/inference', dependencies: { '@qvac/error': '^0.1.0' } } }],
    ['@qvac/sdk', { manifest: { name: '@qvac/sdk', dependencies: { '@qvac/inference': '^0.28.0', '@qvac/llm-llamacpp': '0.82.0' } } }],
    ['@qvac/sdk-tools', { manifest: { name: '@qvac/sdk-tools', dependencies: { '@qvac/sdk': '^0.28.0' } } }],
    ['@qvac/cli', { manifest: { name: '@qvac/cli', dependencies: { '@qvac/sdk-tools': '^0.24.0' }, devDependencies: { '@qvac/ai-sdk-provider': '*' } } }],
    ['@qvac/ai-sdk-provider', { manifest: { name: '@qvac/ai-sdk-provider' } }],
    ['@qvac/error', { manifest: { name: '@qvac/error' } }],
    ['@qvac/llm-llamacpp', { manifest: { name: '@qvac/llm-llamacpp' } }]
  ])
  const releasedTogether = new Set(['@qvac/inference', '@qvac/sdk', '@qvac/sdk-tools', '@qvac/cli', '@qvac/ai-sdk-provider'])

  it('follows released-together siblings through their own manifests', () => {
    const siblings = collectWorkspaceSiblings(manifests.get('@qvac/cli').manifest, manifests, releasedTogether)
    assert.deepEqual([...siblings].sort(), ['@qvac/inference', '@qvac/sdk', '@qvac/sdk-tools'])
  })

  it('leaves packages released on their own to npm', () => {
    const siblings = collectWorkspaceSiblings(manifests.get('@qvac/sdk').manifest, manifests, releasedTogether)
    assert.deepEqual([...siblings], ['@qvac/inference'])
  })

  it('returns nothing for a package outside the release groups', () => {
    const addon = { name: '@qvac/llm-llamacpp', dependencies: { '@qvac/sdk': '*' } }
    assert.equal(collectWorkspaceSiblings(addon, manifests, releasedTogether).size, 0)
  })
})

describe('collectInstalledProductionKeys', () => {
  it('keeps production transitives and skips extraneous peer trees', () => {
    const tree = {
      name: '@qvac/sdk',
      version: '0.20.0',
      dependencies: {
        '@qvac/asr-ggml': {
          version: '0.5.3',
          dependencies: {
            '@qvac/asr-ggml-darwin-arm64': { version: '0.5.3' }
          }
        },
        'react-native': {
          version: '0.87.1',
          extraneous: true,
          dependencies: {
            '@babel/core': { version: '7.29.7', extraneous: true }
          }
        }
      }
    }

    const keys = collectInstalledProductionKeys(tree)
    assert.deepEqual(
      [...keys].sort(),
      [
        '@qvac/asr-ggml-darwin-arm64@0.5.3',
        '@qvac/asr-ggml@0.5.3',
        '@qvac/sdk@0.20.0'
      ]
    )
  })

  it('does not recurse into missing or invalid nodes', () => {
    const tree = {
      name: '@qvac/cli',
      version: '0.14.0',
      dependencies: {
        optional: { missing: true },
        broken: { version: '1.0.0', invalid: true, dependencies: { nested: { version: '2.0.0' } } }
      }
    }
    const keys = collectInstalledProductionKeys(tree)
    assert.deepEqual([...keys], ['@qvac/cli@0.14.0'])
  })
})
