#!/usr/bin/env bun
/**
 * Uploads a packaged object to a bucket of the object store.
 *
 * Usage:
 *   bun run scripts/upload-object.ts <dist-objects/<id>> --bucket nonprod|prod
 *
 * The bucket's coordinates come from the environment, never from the command
 * line or the repository, so no command and no log carries them:
 *
 *   DOCS_BUCKET_<NONPROD|PROD>_ACCESS_KEY_ID
 *   DOCS_BUCKET_<NONPROD|PROD>_SECRET_ACCESS_KEY
 *   DOCS_BUCKET_<NONPROD|PROD>_ENDPOINT     the S3-compatible API endpoint
 *   DOCS_BUCKET_<NONPROD|PROD>_NAME
 *
 * Every file is stored under `<collection>/<version>/<id>/` with an explicit
 * `Content-Type` and `Cache-Control`; a page is stored under its keys
 * (`scripts/lib/objects.ts`). A manifest naming a file outside the line's own
 * paths, or one that resolves outside the object's directory, is refused
 * before anything is written: the manifest comes from a build of release
 * content, and this job holds the bucket keys. `object.json` is written last and
 * marks the object complete: an object already carrying it is skipped, so a
 * re-run after success writes nothing, and a re-run after a failure finishes
 * the upload.
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { S3Client } from 'bun';
import { MANIFEST_FILE, uploadPlan, type ObjectManifest } from './lib/objects';

const BUCKETS = { nonprod: 'NONPROD', prod: 'PROD' } as const;
type Bucket = keyof typeof BUCKETS;

function client(bucket: Bucket): S3Client {
  const prefix = `DOCS_BUCKET_${BUCKETS[bucket]}_`;
  const read = (name: string) => {
    const value = process.env[`${prefix}${name}`]?.trim();
    if (!value) throw new Error(`${prefix}${name} is not set`);
    return value;
  };
  return new S3Client({
    accessKeyId: read('ACCESS_KEY_ID'),
    secretAccessKey: read('SECRET_ACCESS_KEY'),
    endpoint: read('ENDPOINT'),
    bucket: read('NAME'),
    region: process.env[`${prefix}REGION`]?.trim() || 'auto',
  });
}

async function inBatches<T>(items: T[], size: number, run: (item: T) => Promise<void>): Promise<void> {
  for (let index = 0; index < items.length; index += size) {
    await Promise.all(items.slice(index, index + size).map(run));
  }
}

/** Refuses any planned file that resolves, through a link or otherwise, outside `dir`. */
async function assertInside(dir: string, files: string[]): Promise<void> {
  const root = await fs.realpath(dir);
  for (const file of new Set(files)) {
    const resolved = await fs.realpath(path.join(root, file));
    if (!resolved.startsWith(`${root}${path.sep}`)) throw new Error(`refusing ${file}: it resolves outside the object`);
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const dir = args.find((arg) => !arg.startsWith('--') && args[args.indexOf(arg) - 1] !== '--bucket');
  const bucket = args[args.indexOf('--bucket') + 1] as Bucket | undefined;
  if (!dir || !bucket || !(bucket in BUCKETS)) {
    throw new Error('usage: upload-object.ts <dist-objects/<id>> --bucket nonprod|prod');
  }

  const manifest: ObjectManifest = JSON.parse(await fs.readFile(path.join(dir, MANIFEST_FILE), 'utf-8'));
  const plan = uploadPlan(manifest);
  await assertInside(dir, plan.map(({ file }) => file));
  const s3 = client(bucket);
  const marker = plan[plan.length - 1].key;

  if (await s3.exists(marker)) {
    console.log(`${manifest.path}@${manifest.version} object ${manifest.id} is already in the ${bucket} bucket; nothing to do`);
    return;
  }

  const writes = plan.slice(0, -1);
  await inBatches(writes, 16, async ({ file, key, type, cacheControl }) => {
    await s3.write(key, Bun.file(path.join(dir, file)), { type, cacheControl } as never);
  });
  await s3.write(marker, Bun.file(path.join(dir, MANIFEST_FILE)), { type: 'application/json' });

  console.log(
    `Uploaded ${manifest.path}@${manifest.version} object ${manifest.id} to the ${bucket} bucket: ` +
      `${manifest.files.length} files under ${writes.length} keys`,
  );
}

if (import.meta.main) {
  main().catch((error: Error) => {
    console.error(error.message);
    process.exit(1);
  });
}
