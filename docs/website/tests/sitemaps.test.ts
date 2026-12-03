import { describe, expect, it } from 'vitest'
import { childSitemaps, SHELL_SITEMAP, sitemapIndex } from '@/lib/sitemap-index'
import { DOCS_SITE_ORIGIN } from '@/lib/docs-open-graph'
import { DOCUMENTED_SOFTWARE } from '@/lib/versions'

describe('the sitemap index', () => {
  it("names the shell's sitemap and one per published line, from the versions files", () => {
    const lines = DOCUMENTED_SOFTWARE.flatMap((software) => software.versions)
    expect(childSitemaps()).toHaveLength(lines.length + 1)
    expect(childSitemaps()[0]).toBe(SHELL_SITEMAP)
    for (const url of childSitemaps().slice(1)) expect(url).toMatch(/^\/[a-z0-9/-]+\/v\d+\.\d+\/sitemap-line\.xml$/)
  })

  it('lists every child under the production origin on an indexed site', () => {
    const xml = sitemapIndex(true)
    expect(xml).toContain('<sitemapindex')
    expect(xml).toContain(`<loc>${DOCS_SITE_ORIGIN}${SHELL_SITEMAP}</loc>`)
  })

  it('names no sitemap on a site that is not indexed', () => {
    expect(sitemapIndex(false)).not.toContain('<sitemap>')
  })
})
