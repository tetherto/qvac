import { readFileSync } from 'node:fs'
import * as path from 'node:path'
import { remarkHeading } from 'fumadocs-core/mdx-plugins'
import remarkMath from 'remark-math'
import remarkMdx from 'remark-mdx'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { VFile } from 'vfile'
import { describe, expect, it } from 'vitest'
import { readCollections } from '../scripts/contract/collections'
import { loadEntities } from '../scripts/contract/load'
import { parsePage } from '../scripts/contract/sections'

const MONOREPO = path.resolve(import.meta.dirname, '..', '..', '..')

describe('the sections of a page', () => {
  it('reads the frontmatter, and the line of each heading in the file', () => {
    const page = parsePage('---\ntitle: Demo\npageType: x\n---\n\nIntro.\n\n## One\n\nText.\n\n### Two\n')
    expect(page.frontmatter).toEqual({ title: 'Demo', pageType: 'x' })
    expect(page.sections).toEqual([
      { anchor: 'one', heading: 'One', depth: 2, line: 8, words: 1 },
      { anchor: 'two', heading: 'Two', depth: 3, line: 12, words: 0 },
    ])
  })

  it('accepts a page with no frontmatter, and rejects one that is not a list of fields', () => {
    expect(parsePage('## One\n').frontmatter).toEqual({})
    expect(() => parsePage('---\njust text\n---\n')).toThrow(/frontmatter/)
  })

  it('numbers the headings that repeat, as the website does', () => {
    const { sections } = parsePage('## A\n\n#### Chatterbox\n\n## B\n\n#### Chatterbox\n')
    expect(sections.map(({ anchor }) => anchor)).toEqual(['a', 'chatterbox', 'b', 'chatterbox-1'])
  })

  it('counts a heading of any level when it numbers them, and sections only from 2 to 4', () => {
    const { sections } = parsePage('# Demo\n\n##### Demo\n\nDeep text.\n\n## Demo\n\nOne.\n\n##### More\n\nTwo three.\n')
    expect(sections).toEqual([{ anchor: 'demo-2', heading: 'Demo', depth: 2, line: 7, words: 3 }])
  })

  it('reads code and an explicit id in a heading', () => {
    const { sections } = parsePage('## `run()` **now**\n\n## Custom [#own-id]\n')
    expect(sections.map(({ heading, anchor }) => [heading, anchor])).toEqual([
      ['run() now', 'run-now'],
      ['Custom', 'own-id'],
    ])
  })

  it('gives the text between a heading and a deeper one to the first', () => {
    const { sections } = parsePage('## One\n\na b c\n\n### Two\n\nd e\n')
    expect(sections.map(({ words }) => words)).toEqual([3, 2])
  })

  it.each([
    ['a code block', 'one two\n\n```ts\nconst a = 1\n## not a heading\n```\n', 2],
    ['an MDX comment', 'one\n\n{/* a comment with words */}\n\ntwo {/* inline */} three\n', 3],
    ['JSX tags and their attributes', '<Card title="not counted">\n\none two\n\n</Card>\n', 2],
    ['code inside JSX', '<Tab>\n\none\n\n```bash\nnpm install x\n```\n\n</Tab>\n', 1],
    ['the marks of a table', '| a | b |\n| --- | --- |\n| c d | `e` |\n', 5],
    ['formatting inside a word', 'foo**bar** [link text](https://example.com/a) — x\n', 4],
    ['a formula in a block, whose braces are not MDX', 'one $\\frac{\\alpha}{2}$ two\n\n$$\nx = \\{1, 2\\}\n$$\n', 3],
    ['list items', '- one\n- two\n  - three\n', 3],
  ])('counts words without %s', (_, text, words) => {
    expect(parsePage(`## One\n\n${text}`).sections).toMatchObject([{ words }])
  })

  it('makes the anchors that the website makes, in every page of every package', () => {
    const files = readCollections(loadEntities()).flatMap(({ pages }) => pages)
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) {
      const source = readFileSync(path.join(MONOREPO, file), 'utf-8')
      const body = source.replace(/^---\n[\s\S]*?\n---\n/, '')
      const vfile = new VFile(body)
      const processor = unified().use(remarkParse).use(remarkMdx).use(remarkMath).use(remarkHeading)
      processor.runSync(processor.parse(vfile), vfile)
      const toc = (vfile.data.toc as { url: string; depth: number }[]).filter(({ depth }) => depth >= 2 && depth <= 4)
      expect(parsePage(source).sections.map(({ anchor }) => `#${anchor}`), file).toEqual(toc.map(({ url }) => url))
    }
    // It parses every page twice, which is slow when the other tests run with it.
  }, 30_000)
})
