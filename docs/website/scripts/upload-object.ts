#!/usr/bin/env bun
/**
 * Uploads a packaged object to a bucket of the object store (S3, read through
 * CloudFront).
 *
 * Usage:
 *   bun run scripts/upload-object.ts <dist-objects/<id>> --bucket nonprod|prod [--overwrite]
 *
 * The bucket name comes from `DOCS_BUCKET_<NONPROD|PROD>_NAME`. The credentials
 * come from the AWS SDK's default chain, never from the command line or the
 * repository: in CI, the short-lived credentials of the role the job assumed
 * through GitHub OIDC; locally, an AWS profile (`AWS_PROFILE`). The region is
 * `AWS_REGION`, else `eu-central-1`.
 *
 * Every file is stored under `<collection>/<version>/<id>/` with an explicit
 * `Content-Type` and `Cache-Control`; a page is stored under its keys
 * (`scripts/lib/objects.ts`). A manifest naming a file outside the line's own
 * paths, or one that resolves outside the object's directory, is refused
 * before anything is written: the manifest comes from a build of release
 * content, and this job holds the bucket credentials.
 *
 * A key is never overwritten: every write carries `If-None-Match: *`, which the
 * production bucket's policy requires of CI, and a key that already exists is
 * kept as it is. `object.json` is written last and marks the object complete:
 * an object already carrying it is skipped, so a re-run after success writes
 * nothing, and a re-run after a failure finishes the upload.
 *
 * `--overwrite`, for the non-production bucket only, rewrites every key of the
 * object instead: a test upload of a branch replaces the one before it.
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { MANIFEST_FILE, uploadPlan, type ObjectManifest } from './lib/objects';

const BUCKETS = { nonprod: 'NONPROD', prod: 'PROD' } as const;
type Bucket = keyof typeof BUCKETS;

const DEFAULT_REGION = 'eu-central-1';
const BATCH_SIZE = 16;

/** The subset of the S3 client the upload uses, so tests can stand in for it. */
export interface ObjectStore {
  send(command: HeadObjectCommand | PutObjectCommand): Promise<unknown>;
}

function statusOf(error: unknown): number | undefined {
  return (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
}

async function exists(store: ObjectStore, bucket: string, key: string): Promise<boolean> {
  try {
    await store.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    return true;
  } catch (error) {
    if (statusOf(error) === 404) return false;
    throw error;
  }
}

/** Writes one key; returns false when it already existed and was kept. */
async function put(
  store: ObjectStore,
  bucket: string,
  write: { key: string; type: string; cacheControl: string },
  body: Uint8Array,
  overwrite: boolean,
): Promise<boolean> {
  try {
    await store.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: write.key,
        Body: body,
        ContentType: write.type,
        CacheControl: write.cacheControl,
        ...(overwrite ? {} : { IfNoneMatch: '*' }),
      }),
    );
    return true;
  } catch (error) {
    if (!overwrite && statusOf(error) === 412) return false;
    throw error;
  }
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

/** Uploads the object in `dir` to `bucket`; returns what it wrote. */
export async function uploadObject(
  store: ObjectStore,
  bucket: string,
  dir: string,
  options: { overwrite?: boolean } = {},
): Promise<{ manifest: ObjectManifest; written: number; kept: number; skipped: boolean }> {
  const overwrite = options.overwrite ?? false;
  const manifest: ObjectManifest = JSON.parse(await fs.readFile(path.join(dir, MANIFEST_FILE), 'utf-8'));
  const plan = uploadPlan(manifest);
  await assertInside(dir, plan.map(({ file }) => file));
  const marker = plan[plan.length - 1];

  if (!overwrite && (await exists(store, bucket, marker.key))) {
    return { manifest, written: 0, kept: 0, skipped: true };
  }

  let written = 0;
  let kept = 0;
  const record = (wrote: boolean) => (wrote ? written++ : kept++);
  await inBatches(plan.slice(0, -1), BATCH_SIZE, async (write) => {
    record(await put(store, bucket, write, await fs.readFile(path.join(dir, write.file)), overwrite));
  });
  record(await put(store, bucket, marker, await fs.readFile(path.join(dir, MANIFEST_FILE)), overwrite));
  return { manifest, written, kept, skipped: false };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const dir = args.find((arg) => !arg.startsWith('--') && args[args.indexOf(arg) - 1] !== '--bucket');
  const bucket = args[args.indexOf('--bucket') + 1] as Bucket | undefined;
  const overwrite = args.includes('--overwrite');
  if (!dir || !bucket || !(bucket in BUCKETS)) {
    throw new Error('usage: upload-object.ts <dist-objects/<id>> --bucket nonprod|prod [--overwrite]');
  }
  if (overwrite && bucket !== 'nonprod') {
    throw new Error('--overwrite is for the nonprod bucket only: a production object is never rewritten');
  }
  const variable = `DOCS_BUCKET_${BUCKETS[bucket]}_NAME`;
  const name = process.env[variable]?.trim();
  if (!name) throw new Error(`${variable} is not set`);

  const store = new S3Client({ region: process.env.AWS_REGION?.trim() || DEFAULT_REGION });
  const { manifest, written, kept, skipped } = await uploadObject(store, name, dir, { overwrite });
  const line = `${manifest.path}@${manifest.version} object ${manifest.id}`;
  if (skipped) {
    console.log(`${line} is already in the ${bucket} bucket; nothing to do`);
    return;
  }
  console.log(
    `Uploaded ${line} to the ${bucket} bucket: ${manifest.files.length} files, ` +
      `${written} keys written` +
      (kept > 0 ? `, ${kept} already there and kept` : '') +
      (overwrite ? ' (overwrite)' : ''),
  );
}

if (import.meta.main) {
  main().catch((error: Error) => {
    console.error(error.message);
    process.exit(1);
  });
}
