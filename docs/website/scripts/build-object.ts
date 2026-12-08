#!/usr/bin/env bun
/**
 * Packages an object build in `out/` as an object, in `dist-objects/<id>/`.
 *
 * Usage (after `bun run scripts/build.ts object <software>@<version>`):
 *   bun run scripts/build-object.ts
 *
 * 1. Moves `out/_next` under the line's path, where the build's
 *    `assetPrefix` already points every reference.
 * 2. Keeps only the object's paths: the line's own tree and its root's
 *    Markdown twin. Everything else in `out/` belongs to the shell.
 * 3. Writes the line's page inventory, `<line>/urls.json`, which the switcher
 *    and the link checks of other builds read.
 * 4. Computes the id from the line's source, the site's source and whether
 *    the line is the latest, and writes the object to `dist-objects/<id>/`
 *    with an `object.json` naming it.
 *
 * Prints the id on its last line, for the caller to record in the versions
 * file.
 */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import * as path from 'node:path';
import { readBuildTarget } from '../src/lib/build-target';
import { belongsToLine, MANIFEST_FILE, objectId, type ObjectManifest } from './lib/objects';
import { SNAPSHOT_MARKER, SNAPSHOT_ROOT } from './materialize-lines';

const WEBSITE_ROOT = path.resolve(import.meta.dirname, '..');
const MONOREPO_ROOT = path.resolve(WEBSITE_ROOT, '../..');
const OUT_DIR = path.join(WEBSITE_ROOT, 'out');
export const DIST_DIR = path.join(WEBSITE_ROOT, 'dist-objects');

function git(...args: string[]): string {
  return execFileSync('git', ['-C', MONOREPO_ROOT, ...args], { encoding: 'utf-8' }).trim();
}

/**
 * What the site's source is: the commit, and a digest of every uncommitted
 * change under the website, tracked or not, so a local build of edited code
 * never reuses the id of the committed code or of another edit.
 */
function siteSource(): string {
  const head = git('rev-parse', 'HEAD');
  const dirty = git('status', '--porcelain', '--', 'docs/website');
  if (!dirty) return head;
  const digest = createHash('sha256').update(git('diff', 'HEAD', '--binary', '--', 'docs/website'));
  for (const file of git('ls-files', '--others', '--exclude-standard', '--', 'docs/website').split('\n').filter(Boolean)) {
    digest.update(`\0${file}\0`).update(readFileSync(path.join(MONOREPO_ROOT, file)));
  }
  return `${head}+${digest.digest('hex')}`;
}

/**
 * What a line's source is: a digest of its materialized snapshot, the pages
 * and every other path its versions file declares, as the build read them.
 * It covers a line rendered from an `--override` checkout as well as a
 * pinned commit, so two builds of different content never share an id.
 */
async function lineSource(slug: string, version: string): Promise<string> {
  const snapshot = path.join(SNAPSHOT_ROOT, slug, version);
  if (!existsSync(snapshot)) throw new Error(`${slug}@${version} is not materialized: build the object first`);
  const digest = createHash('sha256');
  for (const file of await filesUnder(snapshot)) {
    if (file === SNAPSHOT_MARKER) continue;
    digest.update(`\0${file}\0`).update(await fs.readFile(path.join(snapshot, file)));
  }
  return digest.digest('hex');
}

async function filesUnder(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) found.push(path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'));
  }
  return found.sort();
}

async function main(): Promise<void> {
  const target = readBuildTarget();
  if (target.kind !== 'object') throw new Error('build-object packages an object build: set DOCS_BUILD_TARGET=object');
  const slug = target.software.path.slice(1);
  const linePath = `${target.software.path}/${target.line.version}`;
  const lineDir = path.join(OUT_DIR, slug, target.line.version);
  if (!existsSync(path.join(lineDir, 'index.html'))) {
    throw new Error(`No built line at ${path.relative(WEBSITE_ROOT, lineDir)}. Build the object first.`);
  }

  // 1. The assets, where `assetPrefix` points.
  const nextDir = path.join(OUT_DIR, '_next');
  if (existsSync(nextDir)) {
    await fs.rm(path.join(lineDir, '_next'), { recursive: true, force: true });
    await fs.rename(nextDir, path.join(lineDir, '_next'));
  }

  // 3. The page inventory: every page of the line, slash-less.
  const pages = (await filesUnder(lineDir))
    .filter((file) => file === 'index.html' || file.endsWith('/index.html'))
    .filter((file) => !file.startsWith('_next/'))
    .map((file) => `${linePath}/${file}`.replace(/\/?index\.html$/, ''));
  await fs.writeFile(path.join(lineDir, 'urls.json'), JSON.stringify(pages, null, 2) + '\n');

  // 2 and 4. Only the object's paths, under its id.
  const files = (await filesUnder(OUT_DIR)).filter((file) => belongsToLine(file, linePath));
  const id = objectId({
    lineSource: await lineSource(slug, target.line.version),
    siteSource: siteSource(),
    latest: target.line.current,
  });
  const objectDir = path.join(DIST_DIR, id);
  await fs.rm(objectDir, { recursive: true, force: true });
  for (const file of files) {
    await fs.mkdir(path.dirname(path.join(objectDir, file)), { recursive: true });
    await fs.copyFile(path.join(OUT_DIR, file), path.join(objectDir, file));
  }
  const manifest: ObjectManifest = {
    id,
    path: target.software.path,
    version: target.line.version,
    latest: target.line.current,
    files,
  };
  await fs.writeFile(path.join(objectDir, MANIFEST_FILE), JSON.stringify(manifest, null, 2) + '\n');

  console.log(`Packaged ${linePath} as dist-objects/${id}: ${files.length} files, ${pages.length} pages`);
  console.log(id);
}

if (import.meta.main) {
  main().catch((error: Error) => {
    console.error(error.message);
    process.exit(1);
  });
}
