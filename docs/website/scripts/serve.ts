#!/usr/bin/env bun
/**
 * Serves `out/` on port 8080 the way Sevalla serves the site, `_redirects`
 * included.
 *
 * Usage (after a build): bun run scripts/serve.ts [--port <n>]
 *
 * A shell holds no published line: every line is an object in the store,
 * reached through the `200` proxy rules `scripts/write-line-redirects.ts`
 * writes into `out/_redirects` when the build knows the store's origin
 * (`DOCS_OBJECTS_ORIGIN`, which `bun` also reads from `.env.local`). This
 * server applies those rules, so a local shell shows the published lines, the
 * `latest` and version-less aliases, and Markdown negotiation as the site
 * does:
 *
 *   - a file in `out/` answers first, unless a forced rule (`!`) matches;
 *   - a bare path with no dot in it gains its trailing slash (Pretty URLs);
 *   - otherwise the first matching rule wins: a `200` to a full URL proxies
 *     that URL, a `200` to a path serves that file when it exists, a `3xx`
 *     redirects, a `404` serves `/404.html`. A rule carrying a
 *     `Header:Accept=` condition applies only to a request sending it.
 *
 * Rules are matched as `scripts/check-redirects.ts` models them. What this
 * cannot reproduce is the CDN itself — its cache, compression and headers —
 * which only a deployed site shows.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import * as path from 'node:path';
import { matchRule, parseRules, type Rule } from './check-redirects';

const WEBSITE_ROOT = path.resolve(import.meta.dirname, '..');
const OUT_DIR = path.join(WEBSITE_ROOT, 'out');

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json',
  '.xml': 'application/xml',
  '.js': 'application/javascript',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

export interface Route extends Rule {
  /** The value a request's `Accept` header must carry, for a conditional rule. */
  accept: string | null;
}

/** The rules of a `_redirects` file, with their `Header:Accept=` condition. */
export function routesOf(text: string): Route[] {
  const lines = text.split('\n');
  return parseRules(text).map((rule) => {
    const condition = lines[rule.line - 1]
      .trim()
      .split(/\s+/)
      .slice(3)
      .find((token) => token.startsWith('Header:Accept='));
    return { ...rule, accept: condition ? condition.slice('Header:Accept='.length) : null };
  });
}

function expand(target: string, params: Record<string, string>): string {
  return target.replace(/:([a-zA-Z]+)|\*/g, (token) =>
    token === '*' ? (params.splat ?? '') : (params[token.slice(1)] ?? token),
  );
}

/** The file Sevalla serves for a path before any rule, or null. */
function staticFile(root: string, pathname: string): string | null {
  const clean = decodeURIComponent(pathname);
  const direct = path.join(root, clean);
  if (!direct.startsWith(root)) return null;
  if (existsSync(direct) && statSync(direct).isFile()) return direct;
  if (!clean.endsWith('/')) return null;
  // A dotted last segment reads as a file request even with the slash.
  const last = clean.split('/').filter(Boolean).at(-1);
  if (last?.includes('.')) return null;
  const index = path.join(direct, 'index.html');
  return existsSync(index) ? index : null;
}

function fileResponse(file: string, status = 200): Response {
  return new Response(readFileSync(file), {
    status,
    headers: { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' },
  });
}

/** Answers one request as Sevalla would, from `root` and its routes. */
export async function handle(request: Request, root: string, routes: Route[]): Promise<Response> {
  const url = new URL(request.url);
  const pathname = url.pathname;
  const segments = pathname.split('/').filter(Boolean);

  if (!pathname.endsWith('/') && segments.length > 0 && !segments.some((segment) => segment.includes('.'))) {
    return new Response(null, { status: 301, headers: { location: `${pathname}/${url.search}` } });
  }

  const accepts = (request.headers.get('accept') ?? '').split(',').map((value) => value.trim());
  const applies = (route: Route) => route.accept === null || accepts.includes(route.accept);

  const forced = routes.some((route) => route.force && applies(route) && matchRule(route, pathname));
  const file = forced ? null : staticFile(root, pathname);
  if (file) return fileResponse(file);

  for (const route of routes) {
    if (!applies(route)) continue;
    const params = matchRule(route, pathname);
    if (!params) continue;
    const target = expand(route.to, params);
    if (route.status === 404) {
      const notFound = path.join(root, '404.html');
      return existsSync(notFound) ? fileResponse(notFound, 404) : new Response('Not found', { status: 404 });
    }
    if (route.status === 200) {
      if (/^https?:\/\//.test(target)) {
        const upstream = await fetch(`${target}${url.search}`, { method: request.method });
        const headers = new Headers();
        for (const name of ['content-type', 'cache-control', 'etag', 'last-modified']) {
          const value = upstream.headers.get(name);
          if (value) headers.set(name, value);
        }
        return new Response(upstream.body, { status: upstream.status, headers });
      }
      const rewritten = staticFile(root, target);
      if (rewritten) return fileResponse(rewritten);
      continue;
    }
    return new Response(null, { status: route.status, headers: { location: target } });
  }
  return new Response('Not found', { status: 404 });
}

if (import.meta.main) {
  const portIndex = process.argv.indexOf('--port');
  const port = portIndex === -1 ? 8080 : Number(process.argv[portIndex + 1]);
  const redirects = path.join(OUT_DIR, '_redirects');
  if (!existsSync(redirects)) {
    console.error(`No ${path.relative(WEBSITE_ROOT, redirects)}. Build first.`);
    process.exit(1);
  }
  const text = readFileSync(redirects, 'utf-8');
  const routes = routesOf(text);
  const proxied = routes.filter((route) => route.status === 200 && /^https?:\/\//.test(route.to)).length;
  Bun.serve({ port, fetch: (request) => handle(request, OUT_DIR, routes) });
  console.log(`Serving out/ at http://localhost:${port} with ${routes.length} rules from _redirects`);
  if (proxied === 0) {
    console.log(
      'No rule proxies to the object store, so published lines will not load. Set DOCS_OBJECTS_ORIGIN ' +
        "(the public URL of the non-production bucket, e.g. in .env.local) and build again.",
    );
  }
}
