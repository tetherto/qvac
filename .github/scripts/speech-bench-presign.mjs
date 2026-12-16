#!/usr/bin/env node
// speech-benchmark-mobile.yml's model URLs: the registry files a shard's families list in the bundle's families.json,
// each as a time-limited download URL the Device Farm host fetches. A file the bucket lacks gets a warning and no URL,
// so only the families that need it fail on the host. The job holds the AWS credentials.

import { readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const REGISTRY_PREFIX = 'qvac_models_compiled/ggml'
const KEY = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)+$/
const DEFAULT_REGION = 'eu-central-1'
const DEFAULT_EXPIRES_SECONDS = '7200'

export const awsCli = (args) =>
  execFileSync('aws', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

const names = (list) =>
  (list || '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean)

export function registryKeys(spec, families) {
  const unknown = families.filter((family) => !spec[family]?.provision)
  if (unknown.length) throw new Error(`families.json has no family named: ${unknown.join(', ')}`)
  const keys = families.flatMap((family) =>
    spec[family].provision.map((entry) => entry.registry).filter(Boolean)
  )
  const invalid = keys.filter((key) => !KEY.test(key) || key.split('/').includes('..'))
  if (invalid.length) throw new Error(`not a registry key: ${invalid.join(', ')}`)
  return [...new Set(keys)].sort()
}

function exists(aws, bucket, region, object) {
  try {
    aws(['s3api', 'head-object', '--region', region, '--bucket', bucket, '--key', object])
    return true
  } catch {
    return false
  }
}

export function presign({ keys, bucket, region, expires, aws }) {
  const objects = keys.map((key) => ({ key, object: `${REGISTRY_PREFIX}/${key}` }))
  const present = objects.filter(({ object }) => exists(aws, bucket, region, object))
  const urls = Object.fromEntries(
    present.map(({ key, object }) => [
      key,
      aws(['s3', 'presign', `s3://${bucket}/${object}`, '--region', region, '--expires-in', expires])
    ])
  )
  return { urls, missing: objects.filter((o) => !present.includes(o)).map(({ object }) => object) }
}

export function main(env, { aws = awsCli } = {}) {
  if (!env.BUCKET) throw new Error('BUCKET is not set')
  const expires = env.EXPIRES_SECONDS || DEFAULT_EXPIRES_SECONDS
  if (!/^\d+$/.test(expires)) throw new Error(`expires '${expires}' is not a number of seconds`)
  const keys = registryKeys(JSON.parse(readFileSync(env.FAMILIES_JSON, 'utf8')), names(env.FAMILIES))
  const { urls, missing } = presign({ keys, bucket: env.BUCKET, region: env.REGION || DEFAULT_REGION, expires, aws })
  writeFileSync(env.OUTPUT, `${JSON.stringify(urls)}\n`)
  for (const object of missing) console.log(`::warning::${object} is not in the model bucket`)
  console.log(`Presigned ${Object.keys(urls).length} of ${keys.length} registry file(s)`)
  return { urls, missing }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.env)
