// Relative imports only: this module is part of `source.config.ts`'s import
// graph, which the MDX config loader resolves outside the Next path aliases.
import * as path from 'node:path'
import { versionOfFile } from './content-line'

/**
 * Gives every relatively referenced image of a versioned page its stable URL
 * inside the page's own line.
 *
 * An image used only by a versioned page lives beside the page's source, in
 * the package's documentation folder, and is written `![Diagram](./diagram.png)`.
 * This plugin rewrites that reference to the absolute path the image takes in
 * the line — `/sdk/v0.25/guide/diagram.png` for a page at
 * `sdk/v0.25/guide/index.mdx` — and `scripts/copy-line-images.ts` puts the file
 * there before the build. The image is then served from inside the line's
 * object, versioned and immutable with it, and the page's Markdown twin and
 * every corpus carrying the page name a URL that resolves, since they are
 * generated from the same rewritten source.
 *
 * Runs before Fumadocs' `remarkImage`, which would otherwise turn the
 * relative path into a bundler import the Markdown cannot carry.
 */

interface Node {
  type: string
  url?: string
  name?: string
  children?: Node[]
  attributes?: Array<{ type: string; name?: string; value?: unknown }>
}

const CONTENT_SEGMENT = '/content/docs/'

/** True for a reference the plugin leaves alone: absolute, external, data or anchor. */
function isRelative(url: string): boolean {
  return !/^([a-z][a-z0-9+.-]*:|\/|#)/i.test(url)
}

/** The stable URL of an image referenced as `url` from the content file at `relativeFile`. */
export function lineImageUrl(relativeFile: string, url: string): string {
  return path.posix.normalize(path.posix.join('/', path.posix.dirname(relativeFile), url))
}

function walk(node: Node, relativeFile: string): void {
  if (node.type === 'image' && node.url && isRelative(node.url)) {
    node.url = lineImageUrl(relativeFile, node.url)
  }
  if ((node.type === 'mdxJsxFlowElement' || node.type === 'mdxJsxTextElement') && node.name === 'img') {
    for (const attribute of node.attributes ?? []) {
      if (attribute.name === 'src' && typeof attribute.value === 'string' && isRelative(attribute.value)) {
        attribute.value = lineImageUrl(relativeFile, attribute.value)
      }
    }
  }
  for (const child of node.children ?? []) walk(child, relativeFile)
}

export default function remarkLineImages() {
  return (tree: Node, file: { path?: string }) => {
    if (!file.path) return
    const normalized = file.path.replaceAll('\\', '/')
    const at = normalized.lastIndexOf(CONTENT_SEGMENT)
    if (at === -1 || !versionOfFile(file.path)) return
    walk(tree, normalized.slice(at + CONTENT_SEGMENT.length))
  }
}
