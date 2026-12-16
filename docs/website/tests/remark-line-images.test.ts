import { describe, expect, it } from 'vitest'
import remarkLineImages, { lineImageUrl } from '../src/lib/remark-line-images'

type Tree = { type: string; children: Array<Record<string, unknown>> }

const image = (url: string) => ({ type: 'image', url, alt: 'diagram' })
const run = (file: string, tree: Tree) => {
  remarkLineImages()(tree as never, { path: file })
  return tree
}

describe('an image of a versioned page', () => {
  it('takes its stable URL inside the line, in the source layout', () => {
    expect(lineImageUrl('sdk/v0.25/guide/index.mdx', './diagram.png')).toBe('/sdk/v0.25/guide/diagram.png')
    expect(lineImageUrl('sdk/v0.25/guide/index.mdx', '../img/a.svg')).toBe('/sdk/v0.25/img/a.svg')
  })

  it('is rewritten in a page of a line, Markdown and JSX alike', () => {
    const tree = run('/repo/docs/website/content/docs/sdk/v0.25/guide/index.mdx', {
      type: 'root',
      children: [
        image('./diagram.png'),
        { type: 'mdxJsxFlowElement', name: 'img', attributes: [{ type: 'mdxJsxAttribute', name: 'src', value: 'flow.svg' }] },
      ],
    })
    expect(tree.children[0].url).toBe('/sdk/v0.25/guide/diagram.png')
    expect((tree.children[1].attributes as Array<{ value: string }>)[0].value).toBe('/sdk/v0.25/guide/flow.svg')
  })

  it('leaves absolute, external and data references alone', () => {
    const urls = ['/screenshots/x.png', 'https://example.com/x.png', 'data:image/png;base64,AA']
    const tree = run('/repo/docs/website/content/docs/sdk/v0.25/index.mdx', { type: 'root', children: urls.map(image) })
    expect(tree.children.map((node) => node.url)).toEqual(urls)
  })

  it('leaves a page outside every line alone', () => {
    const tree = run('/repo/docs/website/content/docs/ecosystem/index.mdx', { type: 'root', children: [image('./x.png')] })
    expect(tree.children[0].url).toBe('./x.png')
  })
})
