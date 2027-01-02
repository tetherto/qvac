/**
 * Splits a page into sections. Knows Markdown and nothing about the contract,
 * so other checks can use it.
 *
 * The anchors are made as Fumadocs makes them (`remarkHeading`): one slugger for
 * the page, over every heading in document order, and `[#id]` as an explicit id.
 */
import Slugger from 'github-slugger'
import remarkMath from 'remark-math'
import remarkMdx from 'remark-mdx'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { parse as parseYaml } from 'yaml'

export interface Section {
  /** The anchor of the published page, without the `#`. */
  anchor: string
  heading: string
  /** The level of the heading, from 2 to 4. */
  depth: number
  /** The line of the heading in the file. */
  line: number
  /** Words of its text, up to the next heading of level 2 to 4. */
  words: number
}

/** A component in the text, as `<Name field="value" />`. */
export interface Tag {
  name: string
  /** The attributes whose value is text. */
  attributes: Readonly<Record<string, string>>
  line: number
  /** Where it is in the file. */
  start: number
  end: number
  /** Whether it is alone in its lines, and not inside a sentence. */
  block: boolean
  /** The level of the heading above it, or 1. */
  depth: number
}

export interface Page {
  frontmatter: Readonly<Record<string, unknown>>
  sections: readonly Section[]
  tags: readonly Tag[]
}

interface Node {
  type: string
  value?: string
  depth?: number
  children?: Node[]
  name?: string | null
  attributes?: { type: string; name?: string; value?: unknown }[]
  position?: { start: { line: number; offset: number }; end: { offset: number } }
}

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?=\r?\n|$)/
const EXPLICIT_ID = /\s*\[#([^]+?)]\s*$/

/** Neither text nor its container: code, formulas, MDX comments and expressions, imports. */
const NOT_TEXT = new Set(['code', 'math', 'mdxFlowExpression', 'mdxTextExpression', 'mdxjsEsm', 'html', 'definition'])

/** Nodes that sit inside a line, so they do not separate words. */
const INLINE = new Set(['text', 'inlineCode', 'inlineMath', 'emphasis', 'strong', 'delete', 'link', 'linkReference', 'mdxJsxTextElement'])

/** The syntax that the website accepts (`source.config.ts`): a page that it builds is a page that this reads. */
const processor = unified().use(remarkParse).use(remarkMdx).use(remarkMath)

/** As Fumadocs reads the text of a heading. */
function headingText(node: Node): string {
  return node.children ? node.children.map(headingText).join('') : (node.value ?? '')
}

function countWords(text: string): number {
  return text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length
}

export function parsePage(source: string): Page {
  const match = FRONTMATTER.exec(source)
  const frontmatter: unknown = match ? parseYaml(match[1]) : {}
  if (frontmatter !== null && (typeof frontmatter !== 'object' || Array.isArray(frontmatter))) {
    throw new Error('the frontmatter is not a list of fields')
  }
  // Blank lines keep the numbers of the lines below.
  const blank = match ? match[0].replace(/[^\n]/g, '') : ''
  const body = blank + source.slice(match?.[0].length ?? 0)
  const moved = source.length - body.length

  const slugger = new Slugger()
  const sections: Section[] = []
  const tags: Tag[] = []
  let text = ''
  const close = () => {
    const current = sections.at(-1)
    if (current) current.words = countWords(text)
    text = ''
  }
  const walk = (node: Node): void => {
    if (NOT_TEXT.has(node.type)) return
    if (node.type === 'heading') {
      const raw = headingText(node)
      const last = node.children?.at(-1)
      const explicit = last?.type === 'text' ? EXPLICIT_ID.exec(last.value ?? '') : null
      const heading = explicit ? raw.slice(0, raw.length - explicit[0].length) : raw
      const anchor = explicit ? explicit[1] : slugger.slug(heading)
      const depth = node.depth ?? 1
      if (depth >= 2 && depth <= 4) {
        close()
        sections.push({ anchor, heading: heading.trim(), depth, line: node.position?.start.line ?? 1, words: 0 })
      }
      return
    }
    if (node.name && node.position && (node.type === 'mdxJsxFlowElement' || node.type === 'mdxJsxTextElement')) {
      const { start, end } = node.position
      tags.push({
        name: node.name,
        attributes: Object.fromEntries((node.attributes ?? []).flatMap(({ name, value }) => (name && typeof value === 'string' ? [[name, value]] : []))),
        line: start.line,
        start: start.offset + moved,
        end: end.offset + moved,
        block: node.type === 'mdxJsxFlowElement',
        depth: sections.at(-1)?.depth ?? 1,
      })
    }
    if (node.value !== undefined) text += node.value
    node.children?.forEach(walk)
    if (!INLINE.has(node.type)) text += ' '
  }
  walk(processor.parse(body) as Node)
  close()
  return { frontmatter: (frontmatter ?? {}) as Record<string, unknown>, sections, tags }
}
