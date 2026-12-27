'use strict'

/**
 * Runs WorldGround3D-Bench through the addon and writes one prediction file
 * per query for the official scorer (`python -m evalkit.worldground3d`).
 *
 * Usage:
 *   bare run.js --bench <export dir> --out <dir>
 *               --head <gguf> --text <gguf> --mmproj <gguf>
 *               [--intrinsics provided|predicted|both] [--backend <device>]
 *               [--threads <n>] [--limit <n>]
 *
 * <export dir> is the output of export_bench.py. Each intrinsics mode is
 * written to <out>/<mode>/queries/<id>.json, as the upstream evaluation
 * writes them. A run resumes: <out>/run.json records the dataset, the
 * checksums of the model files and of the addon, Fabric and backend
 * builds, the platform, the device and the inference settings, and a run
 * whose own differ stops instead of mixing its predictions with the
 * earlier ones.
 * Files that are already there are checked against their query, the
 * checksum of their image, and their intrinsics, and kept. Progress goes to
 * stderr as JSON lines; <out>/summary.json holds the counts and timings of
 * the last run.
 */

const fs = require('bare-fs')
const os = require('bare-os')
const path = require('bare-path')
const process = require('bare-process')
const url = require('bare-url')
const { WorldGround3D } = require('../../index')

// The upstream protocol: the query text as a referring phrase, every
// detection up to 100 by score, no threshold.
const TOP_K = 100
const SCORE_THRESHOLD = 0
const MODES = ['provided', 'predicted']
const PREDICTION_CONVENTION = 'local_xyz_lwh_v1'
const RUN_FORMAT = 'worldground3d-bench-run-v4'
// The scorer rejects rotations further than this from SO(3).
const ROTATION_TOLERANCE = 2e-4

const USAGE =
  'Usage: bare run.js --bench <export dir> --out <dir> --head <gguf> --text <gguf> --mmproj <gguf>\n' +
  '                   [--intrinsics provided|predicted|both] [--backend <device>] [--threads <n>] [--limit <n>]'

function parseArgs(argv) {
  const flags = {
    '--bench': 'bench',
    '--out': 'out',
    '--head': 'head',
    '--text': 'text',
    '--mmproj': 'mmproj',
    '--intrinsics': 'intrinsics',
    '--backend': 'backend',
    '--threads': 'threads',
    '--limit': 'limit'
  }
  const args = { intrinsics: 'both' }
  for (let i = 0; i < argv.length; i += 2) {
    const key = flags[argv[i]]
    if (!key || argv[i + 1] === undefined) {
      throw new Error(`unexpected argument ${argv[i]}\n${USAGE}`)
    }
    args[key] = argv[i + 1]
  }
  for (const key of ['bench', 'out', 'head', 'text', 'mmproj']) {
    if (!args[key]) throw new Error(`--${key} is required\n${USAGE}`)
    args[key] = path.resolve(args[key])
  }
  if (args.intrinsics !== 'both' && !MODES.includes(args.intrinsics)) {
    throw new Error(`--intrinsics must be provided, predicted or both\n${USAGE}`)
  }
  for (const key of ['threads', 'limit']) {
    if (args[key] === undefined) continue
    const value = Number(args[key])
    if (!Number.isInteger(value) || value < 1) {
      throw new Error(`--${key} must be a positive integer`)
    }
    args[key] = value
  }
  args.modes = args.intrinsics === 'both' ? MODES : [args.intrinsics]
  return args
}

function readManifest(bench, limit) {
  const text = fs.readFileSync(path.join(bench, 'manifest.jsonl'), 'utf-8')
  const queries = text
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line))
  return limit ? queries.slice(0, limit) : queries
}

function writeJson(file, value) {
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(value) + '\n')
  fs.renameSync(tmp, file)
}

function queryFile(out, mode, query) {
  return path.join(out, mode, 'queries', `${String(query.id).padStart(5, '0')}.json`)
}

// A content checksum: two 32-bit lanes (FNV-1a and a Murmur3 mix) over the
// 32-bit words of each CHUNK bytes, then its tail bytes, and the length. It
// tells changed bytes apart; it is not a cryptographic hash. About 2 GB/s.
// Files and buffers are hashed through one reused chunk, so the same bytes
// give the same checksum however they are read.
const CHUNK = 32 << 20
let chunk = null

function newChecksum() {
  if (chunk === null) chunk = new Uint8Array(CHUNK)
  return { a: 0x811c9dc5, b: 0x9747b28c, total: 0 }
}

// Hashes the first n bytes of the chunk.
function hashChunk(state, n) {
  const words = new Uint32Array(chunk.buffer, 0, n >>> 2)
  let { a, b } = state
  for (let i = 0; i < words.length; i++) {
    const w = words[i]
    a = Math.imul(a ^ w, 0x01000193)
    let k = Math.imul(w, 0xcc9e2d51)
    k = Math.imul((k << 15) | (k >>> 17), 0x1b873593)
    b ^= k
    b = (Math.imul((b << 13) | (b >>> 19), 5) + 0xe6546b64) | 0
  }
  for (let i = words.length << 2; i < n; i++) {
    a = Math.imul(a ^ chunk[i], 0x01000193)
    b = Math.imul(b ^ chunk[i], 0x85ebca6b)
  }
  state.a = a
  state.b = b
  state.total += n
}

function digest(state) {
  const hex = (value) => (value >>> 0).toString(16).padStart(8, '0')
  return `${hex(state.a)}${hex(state.b)}-${state.total}`
}

function checksumBytes(bytes) {
  const state = newChecksum()
  for (let offset = 0; offset < bytes.length; offset += CHUNK) {
    const part = bytes.subarray(offset, offset + CHUNK)
    chunk.set(part)
    hashChunk(state, part.length)
  }
  return digest(state)
}

function checksumFile(file) {
  const state = newChecksum()
  const fd = fs.openSync(file, 'r')
  try {
    for (;;) {
      // Fill the chunk, so the words do not depend on how reads split.
      let n = 0
      while (n < CHUNK) {
        const read = fs.readSync(fd, chunk, n, CHUNK - n, state.total + n)
        if (read === 0) break
        n += read
      }
      if (n > 0) hashChunk(state, n)
      if (n < CHUNK) break
    }
  } finally {
    fs.closeSync(fd)
  }
  return digest(state)
}

// Every file under `dir`, folders included, by its path from `dir`.
function filesUnder(dir, prefix) {
  return fs
    .readdirSync(dir)
    .sort()
    .flatMap((name) => {
      const file = path.join(dir, name)
      const label = `${prefix}/${name}`
      if (fs.statSync(file).isDirectory()) return filesUnder(file, label)
      return [{ name: label, checksum: checksumFile(file) }]
    })
}

// The native builds the predictions come from: this package's addon, the
// Fabric runtime it links and the backends that runtime loads, every file
// of their prebuilds for this host. The runtime is resolved from
// @qvac/fabric, which loads it: a workspace or nested install can give
// that package another copy than this one's. Its backends sit beside it,
// in a folder on Linux; Linux x64 also loads CUDA from its own package,
// and a non-empty QVAC_FABRIC_BACKENDS_DIR replaces both (see Fabric's
// README, Backend discovery).
function buildFiles() {
  const host = `${os.platform()}-${os.arch()}`
  const fabric = url.pathToFileURL(require.resolve('@qvac/fabric'))
  const runtime = require.addon.resolve(`@qvac/fabric-${host}`, fabric)
  const dirs = [
    ['addon', path.dirname(require.addon.resolve('../..'))],
    ['fabric', path.dirname(runtime)]
  ]
  const override = process.env.QVAC_FABRIC_BACKENDS_DIR
  if (override) {
    dirs.push(['backends', path.resolve(override)])
  } else if (host === 'linux-x64') {
    const cuda = require.addon.resolve('@qvac/fabric-linux-x64-cuda', url.pathToFileURL(runtime))
    dirs.push(['cuda', path.dirname(cuda)])
  }
  // A workspace build links the CUDA package to the runtime's own folder.
  const seen = new Set()
  return dirs
    .filter(([, dir]) => !seen.has(dir) && seen.add(dir))
    .flatMap(([prefix, dir]) => filesUnder(dir, prefix))
}

// What a run's predictions depend on: the dataset, the model files, the
// native builds, the platform, the device and the inference settings.
function runIdentity(args) {
  const exported = JSON.parse(fs.readFileSync(path.join(args.bench, 'export.json'), 'utf-8'))
  const file = (name) => ({ name: path.basename(name), checksum: checksumFile(name) })
  return {
    format: RUN_FORMAT,
    dataset: {
      benchmark: exported.benchmark,
      revision: exported.revision,
      prompt: exported.prompt
    },
    models: { head: file(args.head), text: file(args.text), mmproj: file(args.mmproj) },
    build: buildFiles(),
    platform: `${os.platform()}-${os.arch()}`,
    backend: args.backend || null,
    threads: args.threads || null,
    top_k: TOP_K,
    score_threshold: SCORE_THRESHOLD,
    prediction_convention: PREDICTION_CONVENTION
  }
}

// The first run in <out> records its identity in run.json; a later one
// must match it. run.json also keeps the backend the first call ran on
// (`backend_id`, see recordBackend), which an unset --backend leaves to the
// machine. Returns the recorded run.
function checkRun(out, identity) {
  const file = path.join(out, 'run.json')
  if (!fs.existsSync(file)) {
    if (MODES.some((mode) => fs.existsSync(path.join(out, mode)))) {
      throw new Error(`${out} holds predictions without run.json: use another --out`)
    }
    fs.mkdirSync(out, { recursive: true })
    const run = { ...identity, backend_id: null }
    writeJson(file, run)
    return run
  }
  const run = JSON.parse(fs.readFileSync(file, 'utf-8'))
  const { backend_id: backendId, ...recorded } = run
  if (JSON.stringify(recorded) !== JSON.stringify(identity)) {
    throw new Error(
      `${out} holds a run with other settings, so its predictions would mix: use another --out\n` +
        `recorded: ${JSON.stringify(recorded)}\nthis run: ${JSON.stringify(identity)}`
    )
  }
  return { ...identity, backend_id: backendId }
}

// After a call: the backend it ran on must be the one recorded, or becomes it.
function recordBackend(out, run, backendId) {
  if (run.backend_id === backendId) return
  if (run.backend_id !== null) {
    throw new Error(
      `${out} was run on backend ${run.backend_id}, this run uses ${backendId}: use another --out`
    )
  }
  run.backend_id = backendId
  writeJson(path.join(out, 'run.json'), run)
}

function sameValues(a, b) {
  return Array.isArray(a) && a.length === b.length && a.every((value, i) => value === b[i])
}

// A file from an earlier run counts as done only if it answers this query,
// on this image (by checksum), with these intrinsics.
function isDone(file, query, mode, imageChecksum) {
  if (!fs.existsSync(file)) return false
  const record = JSON.parse(fs.readFileSync(file, 'utf-8'))
  if (
    record.record_id !== query.record_id ||
    record.query !== query.query ||
    record.image !== query.image ||
    record.intrinsics_mode !== mode ||
    (mode === 'provided' && !sameValues(record.intrinsics_3x3, query.intrinsics_3x3)) ||
    !Array.isArray(record.predictions)
  ) {
    throw new Error(`${file} does not belong to query ${query.id} in ${mode} mode`)
  }
  if (record.image_checksum !== imageChecksum) {
    throw new Error(`${file} was predicted from other bytes of ${query.image}: use another --out`)
  }
  return true
}

function isRotation(r) {
  let error = 0
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      let dot = 0
      for (let k = 0; k < 3; k++) dot += r[k * 3 + i] * r[k * 3 + j]
      error = Math.max(error, Math.abs(dot - (i === j ? 1 : 0)))
    }
  }
  const det =
    r[0] * (r[4] * r[8] - r[5] * r[7]) -
    r[1] * (r[3] * r[8] - r[5] * r[6]) +
    r[2] * (r[3] * r[7] - r[4] * r[6])
  return error <= ROTATION_TOLERANCE && Math.abs(det - 1) <= ROTATION_TOLERANCE
}

// The scorer's local_xyz_lwh_v1 fields: centre in camera metres, length,
// width and height along the box's local x, y and z axes, and the row-major
// rotation from those axes to camera axes.
function toPrediction(detection, counts) {
  if (!detection.center) {
    counts.without_box += 1
    return null
  }
  const prediction = {
    score: detection.score,
    center_cam_xyz: Array.from(detection.center),
    dimensions_lwh_m: Array.from(detection.dimensions),
    rotation_cam_3x3: Array.from(detection.rotation)
  }
  const values = [
    ...prediction.center_cam_xyz,
    ...prediction.dimensions_lwh_m,
    ...prediction.rotation_cam_3x3
  ]
  if (
    !(detection.score >= 0 && detection.score <= 1) ||
    !values.every(Number.isFinite) ||
    !prediction.dimensions_lwh_m.every((value) => value > 0) ||
    !isRotation(prediction.rotation_cam_3x3)
  ) {
    counts.rejected_by_scorer += 1
  }
  return prediction
}

function percentile(sorted, p) {
  if (!sorted.length) return null
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]
}

function timing(values) {
  const sorted = values.slice().sort((a, b) => a - b)
  const sum = sorted.reduce((total, value) => total + value, 0)
  return {
    calls: sorted.length,
    mean_ms: sorted.length ? Math.round(sum / sorted.length) : null,
    p50_ms: percentile(sorted, 0.5),
    p90_ms: percentile(sorted, 0.9),
    max_ms: sorted.length ? sorted[sorted.length - 1] : null
  }
}

function progress(value) {
  process.stderr.write(JSON.stringify(value) + '\n')
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const queries = readManifest(args.bench, args.limit)
  const run = checkRun(args.out, runIdentity(args))
  for (const mode of args.modes) {
    fs.mkdirSync(path.join(args.out, mode, 'queries'), { recursive: true })
  }
  // Queries on the same image run back to back, so all but the first reuse
  // its encoding.
  const order = queries
    .slice()
    .sort((a, b) => (a.image < b.image ? -1 : a.image > b.image ? 1 : a.id - b.id))
  const counts = {
    queries: queries.length,
    written: 0,
    kept: 0,
    predictions: 0,
    without_box: 0,
    rejected_by_scorer: 0
  }
  const encodedMs = []
  const reusedMs = []

  const model = new WorldGround3D({
    modelPath: args.head,
    textModelPath: args.text,
    mmprojPath: args.mmproj,
    backend: args.backend,
    threads: args.threads
  })
  const started = Date.now()
  try {
    await model.load()
    const loadMs = Date.now() - started
    progress({ event: 'loaded', load_ms: loadMs, queries: queries.length })

    let imagePath = null
    let imageChecksum = null
    let image = null
    let done = 0
    for (const query of order) {
      if (query.image !== imagePath) {
        // One read per image: the checksum is of the bytes inferred from.
        imagePath = query.image
        image = fs.readFileSync(path.join(args.bench, query.image))
        imageChecksum = checksumBytes(image)
      }
      for (const mode of args.modes) {
        const file = queryFile(args.out, mode, query)
        if (isDone(file, query, mode, imageChecksum)) {
          counts.kept += 1
          continue
        }
        const options = { scoreThreshold: SCORE_THRESHOLD, topK: TOP_K }
        if (mode === 'provided') options.intrinsics = query.intrinsics_3x3
        const callStarted = Date.now()
        let result
        try {
          result = await model.infer(image, { kind: 'referring', text: query.query }, options)
        } catch (error) {
          throw new Error(`query ${query.id} (${mode}): ${error.message}`)
        }
        const callMs = Date.now() - callStarted
        if (result.width !== query.width || result.height !== query.height) {
          throw new Error(
            `query ${query.id}: image is ${result.width}x${result.height}, expected ${query.width}x${query.height}`
          )
        }
        const stats = model.getRuntimeStats()
        recordBackend(args.out, run, stats.backend_id)
        ;(stats.image_reused ? reusedMs : encodedMs).push(callMs)
        const predictions = result.detections
          .map((detection) => toPrediction(detection, counts))
          .filter(Boolean)
        const record = {
          id: query.id,
          record_id: query.record_id,
          query: query.query,
          image: query.image,
          image_checksum: imageChecksum,
          intrinsics_mode: mode,
          intrinsics_source: result.intrinsicsSource
        }
        if (mode === 'provided') record.intrinsics_3x3 = query.intrinsics_3x3
        writeJson(file, { ...record, predictions })
        counts.written += 1
        counts.predictions += predictions.length
      }
      done += 1
      if (done === 1 || done % 50 === 0 || done === order.length) {
        progress({
          event: 'progress',
          queries: done,
          of: order.length,
          seconds: Math.round((Date.now() - started) / 1000)
        })
      }
    }

    const summary = {
      modes: args.modes,
      backend: args.backend || null,
      // The backend the first call of this output ran on.
      backend_id: run.backend_id,
      threads: args.threads || null,
      models: {
        head: path.basename(args.head),
        text: path.basename(args.text),
        mmproj: path.basename(args.mmproj)
      },
      top_k: TOP_K,
      score_threshold: SCORE_THRESHOLD,
      ...counts,
      load_ms: loadMs,
      wall_s: Math.round((Date.now() - started) / 1000),
      image_encoded: timing(encodedMs),
      image_reused: timing(reusedMs)
    }
    writeJson(path.join(args.out, 'summary.json'), summary)
    progress({ event: 'done', ...summary })
    if (counts.rejected_by_scorer) {
      progress({
        event: 'warning',
        message: `${counts.rejected_by_scorer} predictions fail the scorer's box checks`
      })
    }
  } finally {
    await model.destroy()
  }
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
