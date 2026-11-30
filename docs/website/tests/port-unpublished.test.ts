import { describe, expect, it } from 'vitest'
import { rewrittenDiff } from '../scripts/port-unpublished'

describe('porting the former unpublished content', () => {
  it('moves each diff path to the documentation root that replaced its folder', () => {
    const diff = [
      'diff --git a/docs/website/content/_unpublished/sdk/next/index.mdx b/docs/website/content/_unpublished/sdk/next/index.mdx',
      '--- a/docs/website/content/_unpublished/sdk/next/index.mdx',
      '+++ b/docs/website/content/_unpublished/sdk/next/index.mdx',
      '+++ b/docs/website/content/_unpublished/cli/next/index.mdx',
      '+++ b/docs/website/content/_unpublished/rag/next/index.mdx',
    ].join('\n')
    expect(rewrittenDiff(diff)).toBe(
      [
        'diff --git a/packages/sdk/docs/users/index.mdx b/packages/sdk/docs/users/index.mdx',
        '--- a/packages/sdk/docs/users/index.mdx',
        '+++ b/packages/sdk/docs/users/index.mdx',
        '+++ b/packages/cli/docs/users/index.mdx',
        '+++ b/packages/rag/docs/users/index.mdx',
      ].join('\n'),
    )
  })
})
