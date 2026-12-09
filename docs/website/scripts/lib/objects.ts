/**
 * What an object is in the store: its id, its key layout, and the type each
 * key is served with. Shared by `build-object.ts`, `upload-object.ts` and
 * their tests, so the layout the shell's proxy rules assume is written once.
 *
 * An object is one documentation line, built once and never overwritten. It
 * keeps full URL paths: the page `/sdk/v0.24/quickstart/` is the file
 * `sdk/v0.24/quickstart/index.html` inside it, and the object is stored under
 * `<collection>/<version>/<id>/` (`objectPrefix` in `src/lib/line-redirects.ts`).
 */
import { createHash } from 'node:crypto';
import { objectPrefix } from '../../src/lib/line-redirects.js';

/** The id of an object: a digest of what it was built from. */
export function objectId(inputs: { lineSource: string; siteSource: string; latest: boolean }): string {
  return createHash('sha256')
    .update(`line:${inputs.lineSource}\nsite:${inputs.siteSource}\nlatest:${inputs.latest}`)
    .digest('hex')
    .slice(0, 16);
}

/**
 * True for a relative path written the one way a file has: forward slashes,
 * no leading slash, and no empty, `.` or `..` segment. A manifest is read by
 * the job holding the bucket keys, so a path that could step out of the
 * object's directory is never taken as one of its files.
 */
export function isCanonicalPath(relativePath: string): boolean {
  if (relativePath === '' || relativePath.includes('\\') || relativePath.includes('\0')) return false;
  return relativePath.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

/**
 * True for a path that belongs to a line's object: under the line's own path,
 * or the line root's Markdown twin, which sits beside it.
 */
export function belongsToLine(relativePath: string, linePath: string): boolean {
  if (!isCanonicalPath(relativePath)) return false;
  const line = linePath.replace(/^\//, '');
  return relativePath.startsWith(`${line}/`) || relativePath === `${line}.md`;
}

/**
 * The keys a file of the object is stored under, relative to the object's
 * prefix. A page is stored twice, as `X/index.html` and as the bare `X`: the
 * store has no index documents, and its public endpoint answers no key ending
 * in a slash (measured: such a key exists and still answers 404), so the
 * shell's proxy sends a page's trailing-slash URL to its bare key. Everything
 * else keeps its exact path.
 */
export function keysFor(relativePath: string): string[] {
  if (relativePath === 'index.html') return [relativePath];
  if (relativePath.endsWith('/index.html')) {
    return [relativePath, relativePath.slice(0, -'/index.html'.length)];
  }
  return [relativePath];
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.json': 'application/json',
  '.xml': 'application/xml',
  '.js': 'application/javascript',
  '.mjs': 'application/javascript',
  '.css': 'text/css; charset=utf-8',
  '.map': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
};

/**
 * The `Content-Type` a file is stored with. Never inferred by the store: a
 * page's bare key has no extension, or one made of a version's dot. Next's
 * route payloads are `.txt` files the router reads as RSC, unlike the
 * `llms.txt` an agent reads as text.
 */
export function contentTypeOf(relativePath: string): string {
  const name = relativePath.split('/').pop() ?? '';
  if (name === 'index.txt' || name.startsWith('__next.')) return 'text/x-component';
  const extension = name.includes('.') ? name.slice(name.lastIndexOf('.')).toLowerCase() : '';
  return TYPES[extension] ?? 'application/octet-stream';
}

/** What `build-object.ts` records beside an object, for `upload-object.ts`. */
export interface ObjectManifest {
  id: string;
  /** The software's path: `/sdk`. */
  path: string;
  version: string;
  latest: boolean;
  /** Every file of the object, relative to its root. */
  files: string[];
}

export const MANIFEST_FILE = 'object.json';

/** A file whose name carries its content hash: its URL never serves anything else. */
export const IMMUTABLE = 'public, max-age=31536000, immutable';

/**
 * Everything else is served at a URL that outlives the object: the shell
 * proxies `/sdk/v0.24/` to whichever object the line is pinned to, so a
 * client must revalidate it or keep a page, inventory or route payload of an
 * object the line no longer serves. Sevalla applies the same split through
 * `_headers`, since the store does not hand this header on.
 */
export const REVALIDATE = 'public, max-age=0, must-revalidate';

/** The `Cache-Control` a file of the object is stored with. */
export function cacheControlOf(relativePath: string): string {
  return relativePath.includes('/_next/static/') ? IMMUTABLE : REVALIDATE;
}

const OBJECT_ID = /^[0-9a-f]{16}$/;
// A collection (`/sdk`) or a platform package (`/ecosystem/packages/<name>`).
const SOFTWARE_PATH = /^(\/[a-z0-9-]+)+$/;
const LINE_VERSION = /^v\d+\.\d+$/;

/** Every write an object needs, in order, with the completion marker last. */
export function uploadPlan(
  manifest: ObjectManifest,
): Array<{ file: string; key: string; type: string; cacheControl: string }> {
  if (!OBJECT_ID.test(manifest.id) || !SOFTWARE_PATH.test(manifest.path) || !LINE_VERSION.test(manifest.version)) {
    throw new Error(`refusing a manifest that names no line object: ${manifest.path}@${manifest.version} ${manifest.id}`);
  }
  const linePath = `${manifest.path}/${manifest.version}`;
  const outside = manifest.files.filter((file) => !belongsToLine(file, linePath));
  if (outside.length > 0) {
    throw new Error(`refusing files outside ${linePath}: ${outside.slice(0, 5).join(', ')}`);
  }
  const prefix = objectPrefix(manifest.path, manifest.version, manifest.id);
  const writes = manifest.files.flatMap((file) =>
    keysFor(file).map((key) => ({
      file,
      key: `${prefix}/${key}`,
      type: contentTypeOf(file),
      cacheControl: cacheControlOf(file),
    })),
  );
  return [
    ...writes,
    { file: MANIFEST_FILE, key: `${prefix}/${MANIFEST_FILE}`, type: 'application/json', cacheControl: REVALIDATE },
  ];
}
