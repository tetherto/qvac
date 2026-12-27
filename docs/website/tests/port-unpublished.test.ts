import { describe, expect, it } from 'vitest'
import { movedAway, rewrittenDiff } from '../scripts/port-unpublished'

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
        '+++ b/packages/sdk-tools/docs/users/index.mdx',
        '+++ b/packages/rag/docs/users/index.mdx',
      ].join('\n'),
    )
  })

  it('leaves page content that mentions an old path as it is', () => {
    const diff = [
      'diff --git a/docs/website/content/_unpublished/sdk/next/a.mdx b/docs/website/content/_unpublished/sdk/next/a.mdx',
      '--- a/docs/website/content/_unpublished/sdk/next/a.mdx',
      '+++ b/docs/website/content/_unpublished/sdk/next/a.mdx',
      '@@ -1,2 +1,2 @@',
      ' See docs/website/content/_unpublished/sdk/next/b.mdx.',
      '-old docs/website/content/_unpublished/cli/next/',
      '+new docs/website/content/_unpublished/cli/next/',
      '--- a/docs/website/content/_unpublished/rag/next/looks-like-a-header',
      'diff --git a/docs/website/content/_unpublished/rag/next/c.mdx b/docs/website/content/_unpublished/rag/next/c.mdx',
      'rename from docs/website/content/_unpublished/rag/next/c.mdx',
    ].join('\n')
    expect(rewrittenDiff(diff).split('\n')).toEqual([
      'diff --git a/packages/sdk/docs/users/a.mdx b/packages/sdk/docs/users/a.mdx',
      '--- a/packages/sdk/docs/users/a.mdx',
      '+++ b/packages/sdk/docs/users/a.mdx',
      '@@ -1,2 +1,2 @@',
      ' See docs/website/content/_unpublished/sdk/next/b.mdx.',
      '-old docs/website/content/_unpublished/cli/next/',
      '+new docs/website/content/_unpublished/cli/next/',
      '--- a/docs/website/content/_unpublished/rag/next/looks-like-a-header',
      'diff --git a/packages/rag/docs/users/c.mdx b/packages/rag/docs/users/c.mdx',
      'rename from packages/rag/docs/users/c.mdx',
    ])
  })

  it('refuses a range that includes the move, whose diff would delete the migrated pages', () => {
    const beforeMove = new Set(['old', 'incoming'])
    const present = (commit: string) => beforeMove.has(commit)
    expect(movedAway(present, 'old', 'migrated')).toEqual([
      'docs/website/content/_unpublished/sdk/next/',
      'docs/website/content/_unpublished/cli/next/',
      'docs/website/content/_unpublished/rag/next/',
    ])
    expect(movedAway(present, 'old', 'incoming')).toEqual([])
  })
})
