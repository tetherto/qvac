import { readdirSync, readFileSync } from 'node:fs';
import { createMDX } from 'fumadocs-mdx/next';

const withMDX = createMDX();

/**
 * An object build serves its assets under its own line's path, so every
 * object carries its own `_next` and none collides with another's or the
 * shell's. `DOCS_OBJECT` is `<software>@<version>` (`sdk@v0.24`); the
 * build target module validates it when the content config loads.
 */
function objectAssetPrefix() {
  if (process.env.DOCS_BUILD_TARGET?.trim() !== 'object') return undefined;
  const [software, version] = (process.env.DOCS_OBJECT ?? '').trim().split('@');
  return software && version ? `/${software}/${version}` : undefined;
}

/**
 * What the client needs to tell a link into another build from one inside
 * this build (see `src/lib/build-scope.ts`): the build's own scope, and the
 * versioned collections' paths, read from the versions files.
 */
function linkScope() {
  const target = process.env.DOCS_BUILD_TARGET?.trim() || 'all';
  const scope = target === 'shell' ? 'shell' : (objectAssetPrefix() ?? '');
  const versionedPaths = readdirSync(new URL('./versions/', import.meta.url))
    .filter((name) => name.endsWith('.json'))
    .map((name) => JSON.parse(readFileSync(new URL(`./versions/${name}`, import.meta.url), 'utf-8')))
    .filter((file) => file.kind === 'product')
    .map((file) => file.path);
  return { DOCS_LINK_SCOPE: scope, DOCS_VERSIONED_PATHS: versionedPaths.join(',') };
}

/**
 * Routes that only some targets render carry a second extension, so a target
 * that does not render them never compiles them — `output: 'export'` refuses
 * a dynamic route that generates no path. `route.shell.ts` belongs to the
 * shell (collection resolvers, `versions.json`), `route.line.ts` to published
 * lines (a line's `llms.txt` and corpus), which a shell renders only for its
 * `preview` lines. A build of every line compiles both.
 */
function pageExtensions() {
  const base = ['tsx', 'ts', 'jsx', 'js'];
  const target = process.env.DOCS_BUILD_TARGET?.trim() || 'all';
  const preview = process.env.DOCS_INCLUDE_PREVIEW?.toLowerCase() === 'true';
  const kinds =
    target === 'shell' ? (preview ? ['shell', 'line'] : ['shell'])
    : target === 'object' ? ['line']
    : ['shell', 'line'];
  return [...base, ...kinds.flatMap((kind) => base.map((ext) => `${kind}.${ext}`))];
}

/**
 * Nothing here caps the build's parallelism. Left alone, Next runs one worker
 * per core and the static generation phase outgrows the deployment builder,
 * which is killed mid-phase. The worker count is set by an environment
 * variable on the builder instead — see `.env.example`.
 *
 * @type {import('next').NextConfig}
 */
const config = {
  reactStrictMode: true,
  output: 'export',
  trailingSlash: true,
  assetPrefix: objectAssetPrefix(),
  pageExtensions: pageExtensions(),
  env: linkScope(),
  images: {
    unoptimized: true,
  },
};

export default withMDX(config);
