'use strict'

const test = require('brittle')
const fs = require('bare-fs')
const path = require('bare-path')
const os = require('bare-os')
const process = require('bare-process')
const { VlaModel, preprocessImage, padState, ERR_CODES } = require('../..')

// ---------------------------------------------------------------------------
// Performance reporter wiring. Mirrors the OCR addon pattern:
//   - desktop / CI: load the shared reporter from scripts/test-utils/
//   - mobile (packed bundle): fall back to a minimal inline reporter that
//     emits the [PERF_REPORT_START]...[PERF_REPORT_END] markers so the
//     Device Farm log extractor can still pick up the metrics.
// ---------------------------------------------------------------------------

let createPerformanceReporter
const _scriptBase = path.join('..', '..', '..', '..', 'scripts', 'test-utils')
try {
  const perfReporterMod = require(path.join(_scriptBase, 'performance-reporter'))
  perfReporterMod.configure({ fs, path, process, os })
  createPerformanceReporter = perfReporterMod.createPerformanceReporter
} catch (_) {
  // Mobile bundle — minimal inline reporter.
  const _platform = os.platform()
  createPerformanceReporter = function (opts) {
    const _results = []
    const _startedAt = new Date().toISOString()
    const _addon = (opts && opts.addon) || 'unknown'
    const _addonType = (opts && opts.addonType) || 'generic'
    const _device = {
      name: _platform,
      platform: _platform,
      os_version: '',
      arch: os.arch ? os.arch() : '',
      runner: 'device-farm'
    }
    return {
      record(testName, metrics, extra) {
        _results.push({
          test: testName,
          execution_provider: (extra && extra.execution_provider) || null,
          metrics: Object.assign(
            {
              total_time_ms: null,
              vision_time_ms: null,
              smollm2_compute_time_ms: null,
              smollm2_total_time_ms: null,
              ode_time_ms: null
            },
            metrics
          ),
          quality: (extra && extra.quality) || undefined,
          input: (extra && extra.input) || null,
          output: (extra && extra.output) || null
        })
      },
      toJSON() {
        return {
          schema_version: '1.0',
          addon: _addon,
          addon_type: _addonType,
          timestamp: _startedAt,
          device: _device,
          results: _results
        }
      },
      writeReport() {
        const json = JSON.stringify(this.toJSON())
        const dirs = []
        if (global.testDir) dirs.push(global.testDir)
        if (_platform === 'android') {
          dirs.push('/sdcard/Android/data/io.tether.test.qvac/files')
          dirs.push('/storage/emulated/0/Android/data/io.tether.test.qvac/files')
          dirs.push('/data/local/tmp')
        }
        dirs.push('/tmp')
        for (const d of dirs) {
          try {
            try {
              fs.mkdirSync(d, { recursive: true })
            } catch (_) {}
            const p = path.join(d, 'perf-report.json')
            fs.writeFileSync(p, json)
            console.log('[PERF_REPORT_PATH]' + p)
          } catch (_) {}
        }
      },
      writeStepSummary() {},
      writeToConsole() {
        try {
          const json = JSON.stringify(this.toJSON())
          const CHUNK = 800
          if (json.length <= CHUNK) {
            console.log('[PERF_REPORT_START]' + json + '[PERF_REPORT_END]')
          } else {
            const id = Date.now().toString(36)
            const n = Math.ceil(json.length / CHUNK)
            for (let i = 0; i < n; i++) {
              console.log(
                '[PERF_CHUNK:' +
                  id +
                  ':' +
                  i +
                  ':' +
                  n +
                  ']' +
                  json.substring(i * CHUNK, (i + 1) * CHUNK)
              )
            }
          }
        } catch (_) {}
      },
      get length() {
        return _results.length
      }
    }
  }
}

const _perfReporter = createPerformanceReporter({ addon: 'vla', addonType: 'vla' })
const _platform = os.platform()
const _isMobile = _platform === 'ios' || _platform === 'android'
const _reportPath = path.resolve('.', 'test/results/performance-report.json')

// ---------------------------------------------------------------------------
// Mobile model download.
// On AWS Device Farm the addon runs inside the packed test-addon-mobile app
// so we can't bake a 1-4GB GGUF into the APK. Instead CI bundles a JSON file
// with a presigned S3 URL into testAssets/ and we download on first test run.
// Mirrors the pattern used by qvac-lib-infer-nmtcpp (loadConfigFromAssets +
// ensureIndicTransModel).
// ---------------------------------------------------------------------------

// Download + cache-verify helpers are shared across the VLA integration tests
// (see _vla-model-download.cjs — literal require so the mobile bundler includes
// it). Only the model-specific urls filename is bound here.
const _vlaDl = require('./_vla-model-download.cjs')
const _loadUrlsConfig = () => _vlaDl.loadUrlsConfig('smolvla-urls.json')
const _downloadFile = _vlaDl.downloadFile
const _verifyCachedModel = _vlaDl.verifyCachedModel
const _copyPrestagedModel = _vlaDl.copyPrestagedModel

async function _ensureMobileModel() {
  const modelFilename = 'smolvla-libero-vision-q8.gguf'
  const writableRoot = global.testDir || '/tmp'
  const modelsDir = path.join(writableRoot, 'vla-models')
  try {
    fs.mkdirSync(modelsDir, { recursive: true })
  } catch (_) {}
  const destPath = path.join(modelsDir, modelFilename)

  const urlConfig = _loadUrlsConfig()
  if (!urlConfig || !urlConfig.modelUrl) {
    throw new Error('smolvla-urls.json not found in testAssets — cannot download GGUF on mobile')
  }

  // Cache hit: SmolVLA is large (>800MB); re-downloading for every test
  // variant wastes bandwidth and flakes on Device Farm's mobile network.
  if (fs.existsSync(destPath)) {
    const verdict = await _verifyCachedModel(destPath, urlConfig)
    if (verdict.ok) {
      const mb = fs.statSync(destPath).size / (1024 * 1024)
      console.log(`[vla-model] reusing cached GGUF: ${destPath} (${mb.toFixed(1)}MB)`)
      return destPath
    }
    console.log(`[vla-model] cached GGUF rejected (${verdict.reason}) — re-downloading`)
    try {
      fs.unlinkSync(destPath)
    } catch (_) {}
  }

  // The pre_test phase adb-pushed this shard's GGUF to /data/local/tmp; copy +
  // verify it instead of the 1.9GB S3 download that flakes on mobile networks.
  if (_copyPrestagedModel(modelFilename, destPath)) {
    const staged = await _verifyCachedModel(destPath, urlConfig)
    if (staged.ok) {
      const mb = fs.statSync(destPath).size / (1024 * 1024)
      console.log(`[vla-model] using pre-staged GGUF: ${destPath} (${mb.toFixed(1)}MB)`)
      return destPath
    }
    console.log(`[vla-model] pre-staged GGUF rejected (${staged.reason}) — downloading`)
    try {
      fs.unlinkSync(destPath)
    } catch (_) {}
  }

  await _downloadFile(urlConfig.modelUrl, destPath)
  const verdict = await _verifyCachedModel(destPath, urlConfig)
  if (!verdict.ok) {
    throw new Error(`downloaded SmolVLA GGUF failed verification: ${verdict.reason}`)
  }
  return destPath
}

let _reportFlushed = false
function _flushPerfReport() {
  if (_reportFlushed) return
  _reportFlushed = true
  if (_perfReporter.length === 0) return
  try {
    if (_isMobile) {
      _perfReporter.writeReport()
      _perfReporter.writeToConsole()
    } else {
      _perfReporter.writeReport(_reportPath)
      _perfReporter.writeStepSummary()
      _perfReporter.writeToConsole()
    }
  } catch (err) {
    console.log('[perf-reporter] flush failed: ' + (err && err.message))
  }
}
process.on('exit', _flushPerfReport)

// ---------------------------------------------------------------------------
// Quality: tolerance-based comparison against a PyTorch reference.
// Two fixtures, produced by separate one-off scripts:
//   - 'fixed' fixture (scripts/generate_reference.py): synthetic gray pixels
//     + BOS-only tokens + zero state + zero noise. Tiny and self-contained;
//     catches numerical drift in the C++ port but barely exercises the
//     vision encoder or attention paths.
//   - 'real'  fixture (sim/dump_fixture.py): one frame from a LIBERO
//     MuJoCo reset (real instruction + non-zero state + deterministic
//     seeded noise + rendered RGB pixels). Exercises the full graph the
//     way real input does. The pixel buffers ship as committed raw uint8
//     .bin files alongside the JSON so no PNG decoder is needed on
//     Bare/mobile.
// ---------------------------------------------------------------------------

function _resolveAssetPath(relName) {
  const candidates = [
    path.resolve('.', `test/integration/assets/${relName}`),
    path.resolve(__dirname, `assets/${relName}`)
  ]
  if (global.assetPaths) {
    const p = global.assetPaths[`../../testAssets/${relName}`]
    if (p) candidates.unshift(p.replace('file://', ''))
  }
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p
    } catch (_) {}
  }
  return null
}

function _loadReference(name) {
  const p = _resolveAssetPath(`pt_actions_libero_${name}.json`)
  if (!p) return null
  try {
    return JSON.parse(fs.readFileSync(p, 'utf-8'))
  } catch (_) {
    return null
  }
}

function _loadRealPixels() {
  const left = _resolveAssetPath('libero_real_left.bin')
  const right = _resolveAssetPath('libero_real_right.bin')
  if (!left || !right) return null
  try {
    const buf = (p) => {
      const data = fs.readFileSync(p)
      // Bare-fs returns Buffer; ensure a Uint8Array view that doesn't
      // alias other parts of the read buffer (defensive copy).
      return new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength))
    }
    return { left: buf(left), right: buf(right) }
  } catch (_) {
    return null
  }
}

function _compareActions(actual, reference) {
  const expected = []
  for (const row of reference) for (const v of row) expected.push(v)
  const n = Math.min(actual.length, expected.length)
  let maxAbs = 0
  let sumAbs = 0
  let dot = 0
  let normA = 0
  let normE = 0
  for (let i = 0; i < n; i++) {
    const d = actual[i] - expected[i]
    const ad = Math.abs(d)
    if (ad > maxAbs) maxAbs = ad
    sumAbs += ad
    dot += actual[i] * expected[i]
    normA += actual[i] * actual[i]
    normE += expected[i] * expected[i]
  }
  const cos = normA > 0 && normE > 0 ? dot / (Math.sqrt(normA) * Math.sqrt(normE)) : 0
  return {
    action_max_abs_diff: maxAbs,
    action_mean_abs_diff: n > 0 ? sumAbs / n : 0,
    action_cos_sim: cos,
    compared: n
  }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('integration: module exports expected surface', (t) => {
  t.is(typeof VlaModel, 'function')
  t.is(typeof preprocessImage, 'function')
  t.is(typeof padState, 'function')
})

test('integration: VlaModel rejects missing/invalid files.model', (t) => {
  let err1 = null
  try {
    const m = new VlaModel({ files: { model: [] } })
    t.absent(m)
  } catch (e) {
    err1 = e
  }
  t.ok(err1 && /non-empty array/.test(err1.message))

  let err2 = null
  try {
    const m = new VlaModel()
    t.absent(m)
  } catch (e) {
    err2 = e
  }
  t.ok(err2 && /non-empty array/.test(err2.message))

  let err3 = null
  try {
    const m = new VlaModel({ files: { model: ['relative/path.gguf'] } })
    t.absent(m)
  } catch (e) {
    err3 = e
  }
  t.ok(err3 && /absolute path/.test(err3.message))
})

test('integration: VlaModel.load rejects missing GGUF file', async (t) => {
  const m = new VlaModel({ files: { model: ['/definitely/does/not/exist.gguf'] } })
  let err = null
  try {
    await m.load()
  } catch (e) {
    err = e
  }
  t.ok(err, 'expected an error for missing GGUF')
})

// End-to-end smoke test.
// Desktop: skipped unless QVAC_VLA_MODEL points at a real SmolVLA GGUF.
//   QVAC_VLA_MODEL=/path/to/smolvla-libero.gguf npm run test:integration
// Mobile (iOS/Android): MUST run — the CI workflow bundles the presigned S3
// URL in testAssets/smolvla-urls.json, so the model fetch + load + inference
// + quality comparison must all succeed. Any failure is a hard test failure;
// silent skips on mobile are forbidden because they produced false-positive
// PASS results in prior runs (see QVAC-VLA mobile CI history).
//
// The test runs each backend (`auto` then `cpu`) in the same process, sharing
// one model download and one addon-install pass per runner. On a CPU-only
// runner both rows naturally collapse onto the CPU backend; the duplicate is
// kept for matrix symmetry so the perf-report has a uniform shape across
// runners. On runners with a real GPU the two rows give an apples-to-apples
// CPU-vs-accelerator delta.
// Build the inputs for a fixture. Returns `null` if the fixture's assets
// aren't available (so callers can skip gracefully); throws if the fixture
// is malformed.
function _buildFixtureInputs(name, hp) {
  if (name === 'fixed') {
    const size = hp.visionImageSize
    const dummy = new Uint8Array(size * size * 3).fill(128)
    const img = preprocessImage(dummy, size, size, { size })
    const tokens = new Int32Array(hp.tokenizerMaxLength)
    const mask = new Uint8Array(hp.tokenizerMaxLength)
    tokens[0] = 1 // BOS-like token
    mask[0] = 1
    const state = padState([0, 0, 0, 0, 0, 0], hp.maxStateDim)
    const noise = new Float32Array(hp.chunkSize * hp.maxActionDim) // zeros
    return { images: [img, img], imgWidth: size, imgHeight: size, state, tokens, mask, noise }
  }

  if (name === 'real') {
    const ref = _loadReference('real')
    const pixels = _loadRealPixels()
    if (!ref || !pixels || !ref.inputs) return null

    const size = hp.visionImageSize
    if (ref.image_size !== size) {
      throw new Error(
        `real fixture image_size=${ref.image_size} but addon visionImageSize=${size}; ` +
          'regenerate test/integration/assets/pt_actions_libero_real.json with matching dims'
      )
    }
    const expectedBytes = size * size * 3
    if (pixels.left.length !== expectedBytes || pixels.right.length !== expectedBytes) {
      throw new Error(
        `real fixture pixel buffer size mismatch (left=${pixels.left.length}, right=${pixels.right.length}, expected=${expectedBytes}); ` +
          'regenerate libero_real_{left,right}.bin'
      )
    }

    const left = preprocessImage(pixels.left, size, size, { size })
    const right = preprocessImage(pixels.right, size, size, { size })

    if (ref.tokenizer_max_length !== hp.tokenizerMaxLength) {
      throw new Error(
        `real fixture tokenizer_max_length=${ref.tokenizer_max_length} but addon tokenizerMaxLength=${hp.tokenizerMaxLength}`
      )
    }
    const tokens = Int32Array.from(ref.inputs.tokens)
    const mask = Uint8Array.from(ref.inputs.token_mask, (v) => (v ? 1 : 0))
    if (tokens.length !== hp.tokenizerMaxLength || mask.length !== hp.tokenizerMaxLength) {
      throw new Error('real fixture tokens/mask length mismatch')
    }

    if (ref.inputs.state.length !== hp.maxStateDim) {
      throw new Error(
        `real fixture state.length=${ref.inputs.state.length} but addon maxStateDim=${hp.maxStateDim}`
      )
    }
    const state = Float32Array.from(ref.inputs.state)

    const noiseLen = hp.chunkSize * hp.maxActionDim
    if (ref.inputs.noise.length !== noiseLen) {
      throw new Error(
        `real fixture noise.length=${ref.inputs.noise.length} but expected ${noiseLen}`
      )
    }
    const noise = Float32Array.from(ref.inputs.noise)

    return { images: [left, right], imgWidth: size, imgHeight: size, state, tokens, mask, noise }
  }

  throw new Error(`unknown fixture name: ${name}`)
}

// The addon queues native log lines and drains them onto the JS thread through
// a uv_async handle, so they can land after the load promise settles. Waiting
// for the load's terminal line makes reading the log deterministic: the queue
// is FIFO, so once that line is present every earlier load line is too.
async function _waitForNativeLine(lines, needle, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (lines.some((line) => line.includes(needle))) return true
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  return false
}

async function _runEndToEnd(t, modelPath, backend, fixtureName) {
  // Each iteration owns its own VlaModel and explicitly `unload()`s before
  // returning so memory-constrained mobile devices don't hold two copies of
  // the weights at once. `t.teardown` would defer release to end-of-test,
  // which on Android/iOS pushes us past the device-farm OOM limit.
  //
  // The native load log is captured so the assertion below can check how the
  // weights were placed, not just that the load returned: the alloc+copy
  // fallback commits the whole model to anonymous memory, which iOS refuses
  // near its jetsam limit (QVAC-23327). Collection is bounded on purpose.
  const nativeLog = []
  const _collect = (...args) => {
    if (nativeLog.length < 4096) nativeLog.push(args.join(' '))
  }
  const model = new VlaModel({
    files: { model: [path.resolve(modelPath)] },
    logger: { error: _collect, warn: _collect, info: _collect, debug: _collect },
    opts: { stats: true }
  })
  // QVAC_LOG_LEVEL (and its EXPO_PUBLIC_ variant) outrank the logger passed
  // above, so a harness exporting `warn` would drop the INFO lines the load
  // assertion reads and fail it for the wrong reason. Pin the level instead.
  model.logger.setLevel('debug')

  const tag = `${fixtureName}/${backend}`

  try {
    await model.load({ backend })

    const expectedBackend = process.env.QVAC_VLA_EXPECTED_BACKEND
    if (backend === 'auto' && fixtureName === 'fixed' && expectedBackend) {
      const resolvedBackend = (model.backendName || '').toLowerCase()
      t.ok(resolvedBackend.includes(expectedBackend), `${expectedBackend} selected (${tag})`)
    }

    // Windows has no mmap path to take (smolvla.cpp guards it with
    // `#ifndef _WIN32`), and an accelerator backend legitimately copies into
    // device-local memory, so only a CPU load elsewhere is required to map.
    if (backend === 'cpu' && _platform !== 'win32') {
      const drained = await _waitForNativeLine(nativeLog, 'model loaded successfully')
      t.ok(drained, `native load log reached the test (${tag})`)
      if (drained) {
        const mapped = nativeLog.some((line) => line.includes('mmap+host_ptr buffer ready'))
        if (!mapped) {
          for (const line of nativeLog.filter((l) => l.includes('smolvla_load_model'))) {
            t.comment(line)
          }
        }
        t.ok(mapped, `CPU load mapped the weights instead of copying them (${tag})`)
      }
    }

    const hp = model.hparams
    t.is(hp.architecture, 'smolvla', 'architecture')
    t.ok(hp.chunkSize > 0)
    t.ok(hp.actionDim > 0)

    const inputs = _buildFixtureInputs(fixtureName, hp)
    if (!inputs) {
      t.comment(
        `[${tag}] skipping: real fixture assets not found ` +
          '(run scripts/generate_reference.py --fixture real)'
      )
      return
    }

    const response = await model.run(inputs)
    const { actions, stats } = await response.await()

    t.ok(actions instanceof Float32Array)
    t.is(actions.length, hp.chunkSize * hp.actionDim)

    // Per-component timings must be present and non-negative numbers.
    t.ok(stats && typeof stats === 'object')
    for (const key of [
      'vision_ms',
      'smollm2_compute_ms',
      'smollm2_total_ms',
      'ode_ms',
      'total_ms'
    ]) {
      t.is(typeof stats[key], 'number', `stats.${key} is a number`)
      t.ok(stats[key] >= 0, `stats.${key} >= 0`)
    }
    console.log(
      `[VLA TIMING ${tag}] vision=${stats.vision_ms.toFixed(0)}ms ` +
        `smollm2_compute=${stats.smollm2_compute_ms.toFixed(0)}ms ` +
        `smollm2_total=${stats.smollm2_total_ms.toFixed(0)}ms ` +
        `ode=${stats.ode_ms.toFixed(0)}ms ` +
        `total=${stats.total_ms.toFixed(0)}ms`
    )

    const ref = _loadReference(fixtureName)
    let quality
    if (ref && (ref.chunk_size !== hp.chunkSize || ref.action_dim !== hp.actionDim)) {
      t.fail(
        `[${tag}] reference shape mismatch (ref=${ref.chunk_size}x${ref.action_dim}, actual=${hp.chunkSize}x${hp.actionDim}); ` +
          `regenerate test/integration/assets/pt_actions_libero_${fixtureName}.json with matching dims`
      )
    } else if (ref) {
      const cmp = _compareActions(actions, ref.actions)
      quality = cmp
      console.log(
        `[VLA QUALITY ${tag}] vs ${ref.model}: max|Δ|=${cmp.action_max_abs_diff.toFixed(4)} ` +
          `mean|Δ|=${cmp.action_mean_abs_diff.toFixed(4)} cos=${cmp.action_cos_sim.toFixed(4)} ` +
          `(${cmp.compared} values)`
      )
      // Tolerances differ per fixture so the synthetic gripper-flip noise
      // doesn't drag the bound on the real-LIBERO fixture down with it:
      //
      //   real fixture (any backend / any platform):     <0.16 / >0.999
      //   fixed fixture / Vulkan (any platform):         <0.6  / >0.997
      //   fixed fixture / CPU / linux gcc:               ~1.13 / 0.989
      //   fixed fixture / CPU / windows MSVC:            ~1.82 / 0.939
      //   fixed fixture / CPU / darwin clang:            ~1.13 / 0.989
      //
      // The vision encoder is Q8_0-quantized on its linear weights, which
      // on the synthetic gray-image fixture occasionally flips the gripper
      // dim (action[6], near-binary in [-1, 1]) at decision boundaries.
      // Position / rotation dims stay tight (mean |Δ| ≈ 0.01). LIBERO
      // closed-loop eval shows equivalent task success vs the F32 GGUF and
      // the PyTorch reference within the n=30 statistical-noise band.
      //
      // Real fixture: tight bounds — any regression here is real.
      // Fixed fixture: bounds with headroom over the worst measured
      // platform (Windows MSVC), tight enough to catch gross regressions
      // without flaking on Q8 dequant variance.
      const isReal = fixtureName === 'real'
      const maxAbsBound = isReal ? 0.3 : 2.2
      const cosBound = isReal ? 0.995 : 0.92
      t.ok(
        cmp.action_max_abs_diff < maxAbsBound,
        `[${tag}] max |Δ| ${cmp.action_max_abs_diff.toFixed(4)} < ${maxAbsBound} vs PyTorch`
      )
      t.ok(
        cmp.action_cos_sim > cosBound,
        `[${tag}] cosine similarity ${cmp.action_cos_sim.toFixed(4)} > ${cosBound} vs PyTorch`
      )
    } else {
      t.comment(
        `[${tag}] skipping reference comparison: pt_actions_libero_${fixtureName}.json not found`
      )
    }

    const ep = model.backendName || null
    console.log(`[VLA BACKEND ${tag}] execution_provider=${ep ?? 'unknown'}`)
    _perfReporter.record(
      `end-to-end inference (${tag})`,
      {
        total_time_ms: stats.total_ms,
        vision_time_ms: stats.vision_ms,
        smollm2_compute_time_ms: stats.smollm2_compute_ms,
        smollm2_total_time_ms: stats.smollm2_total_ms,
        ode_time_ms: stats.ode_ms
      },
      {
        execution_provider: ep,
        ...(quality ? { quality } : {})
      }
    )

    // Mobile: flush after every record so the perf-report markers land in
    // logcat / iOS console *before* the BareKit process exits. The
    // `process.on('exit')` handler doesn't reliably fire on Device Farm
    // (the device tears the process down before flushing), so OCR's
    // canonical mobile path writes incrementally here. Desktop keeps the
    // exit-handler flush — `_flushPerfReport` is idempotent.
    if (_isMobile) {
      try {
        _perfReporter.writeReport()
        _perfReporter.writeToConsole()
      } catch (err) {
        console.log('[perf-reporter] mobile incremental flush failed: ' + (err && err.message))
      }
    }
  } finally {
    await model.unload().catch(() => {})
  }
}

// Reject mismatched img dims at the JS validation layer and confirm the
// model instance is reusable afterwards. The C++ side (smolvla.cpp) has the
// same guard as a last line of defense; this test exercises the JS check
// because it surfaces as a thrown QvacError before the worker is dispatched
// — and importantly, a successful run() right after a rejected run() proves
// `_hasActiveResponse` was cleared, addressing PR #1784 review threads
// gianni-cor:3197537469 (img-shape) and gianni-cor:3197537587 (wedge).
test(
  'integration: img-shape mismatch rejects cleanly and leaves model usable (needs GGUF)',
  { timeout: 600000 },
  async (t) => {
    const modelPath = process.env.QVAC_VLA_MODEL
    if (!modelPath || !fs.existsSync(modelPath)) {
      t.comment(`skipping: set QVAC_VLA_MODEL to a valid GGUF (got "${modelPath ?? ''}")`)
      t.pass()
      return
    }

    const model = new VlaModel({ files: { model: [path.resolve(modelPath)] } })
    try {
      await model.load({ backend: 'cpu' })
      const hp = model.hparams
      const size = hp.visionImageSize
      const wrongSize = size === 256 ? 512 : 256

      // Build inputs whose pixel buffers ARE consistent with the (wrong) imgWidth/Height
      // so we don't trip the earlier "pixel.length === 3*imgW*imgH" check.
      // The only thing wrong is imgWidth != hp.visionImageSize.
      const dummyPixels = new Float32Array(3 * wrongSize * wrongSize)
      const tokens = new Int32Array(hp.tokenizerMaxLength)
      const mask = new Uint8Array(hp.tokenizerMaxLength)
      tokens[0] = 1
      mask[0] = 1
      const badInput = {
        images: [dummyPixels, dummyPixels],
        imgWidth: wrongSize,
        imgHeight: wrongSize,
        state: padState([0, 0, 0, 0, 0, 0], hp.maxStateDim),
        tokens,
        mask
      }

      let rejectErr = null
      try {
        await model.run(badInput)
      } catch (e) {
        rejectErr = e
      }
      t.ok(rejectErr, 'expected run() to reject on img-shape mismatch')
      t.ok(
        rejectErr && /imgWidth.*imgHeight|visionImageSize/i.test(rejectErr.message || ''),
        `error mentions imgWidth/imgHeight/visionImageSize (got: ${rejectErr && rejectErr.message})`
      )

      // After the rejection, a fresh canonical-shape run() must succeed.
      // If `_hasActiveResponse` had been left set (the wedge bug), this would
      // throw JOB_ALREADY_RUNNING immediately.
      const goodInputs = _buildFixtureInputs('fixed', hp)
      const response = await model.run(goodInputs)
      const { actions } = await response.await()
      t.ok(actions instanceof Float32Array, 'follow-up run produced actions')
      t.is(
        actions.length,
        hp.chunkSize * hp.actionDim,
        'follow-up run actions length matches chunk_size*action_dim'
      )
    } finally {
      await model.unload().catch(() => {})
    }
  }
)

// An embodiment named on an architecture that has none must be an error, not a
// silently-ignored field: `embodiment` is GR00T-only, so a caller who passes it
// with a SmolVLA GGUF has almost certainly pointed `files` at the wrong model,
// and loading whatever the file happens to be hides that. The rejection is
// raised by the factory off the sniffed architecture, so it costs one metadata
// open — no weights are read.
test(
  'integration: config.embodiment on a non-GR00T GGUF is rejected (needs GGUF)',
  { timeout: 300000 },
  async (t) => {
    const modelPath = process.env.QVAC_VLA_MODEL
    if (!modelPath || !fs.existsSync(modelPath)) {
      t.comment(`skipping: set QVAC_VLA_MODEL to a valid GGUF (got "${modelPath ?? ''}")`)
      t.pass()
      return
    }

    for (const embodiment of ['oxe_droid_relative_eef_relative_joint', 24]) {
      const model = new VlaModel({
        files: { model: [path.resolve(modelPath)] },
        config: { embodiment }
      })
      let err = null
      try {
        await model.load({ backend: 'cpu' })
      } catch (e) {
        err = e
      } finally {
        await model.unload().catch(() => {})
      }
      t.ok(err, `embodiment ${JSON.stringify(embodiment)} rejected on a SmolVLA GGUF`)
      t.ok(
        err && /GR00T-only/.test(err.message || ''),
        `error names the architecture mismatch (got: ${err && err.message})`
      )
      t.is(err && err.code, ERR_CODES.INVALID_CONFIG, 'reported as INVALID_CONFIG')
    }
  }
)

// Same contract as `embodiment`: `centerCrop` is Diffusion Policy-only, so
// setting it on another architecture fails the load instead of doing nothing.
test(
  'integration: config.centerCrop on a non-Diffusion Policy GGUF is rejected (needs GGUF)',
  { timeout: 300000 },
  async (t) => {
    const modelPath = process.env.QVAC_VLA_MODEL
    if (!modelPath || !fs.existsSync(modelPath)) {
      t.comment(`skipping: set QVAC_VLA_MODEL to a valid GGUF (got "${modelPath ?? ''}")`)
      t.pass()
      return
    }

    for (const centerCrop of [true, false]) {
      const model = new VlaModel({
        files: { model: [path.resolve(modelPath)] },
        config: { centerCrop }
      })
      let err = null
      try {
        await model.load({ backend: 'cpu' })
      } catch (e) {
        err = e
      } finally {
        await model.unload().catch(() => {})
      }
      t.ok(err, `centerCrop ${centerCrop} rejected on a SmolVLA GGUF`)
      t.ok(
        err && /Diffusion Policy-only/.test(err.message || ''),
        `error names the architecture mismatch (got: ${err && err.message})`
      )
      t.is(err && err.code, ERR_CODES.INVALID_CONFIG, 'reported as INVALID_CONFIG')
    }
  }
)

test('integration: end-to-end inference runs (needs GGUF)', { timeout: 1800000 }, async (t) => {
  let modelPath = process.env.QVAC_VLA_MODEL
  if (_isMobile) {
    try {
      modelPath = await _ensureMobileModel()
    } catch (err) {
      t.fail(`mobile model fetch failed — ${err && err.message}`)
      return
    }
    t.ok(modelPath && typeof modelPath === 'string', 'mobile: _ensureMobileModel returned a path')
    t.ok(fs.existsSync(modelPath), `mobile: GGUF exists at ${modelPath}`)
    const sizeMB = fs.statSync(modelPath).size / (1024 * 1024)
    t.ok(sizeMB >= 100, `mobile: GGUF size ${sizeMB.toFixed(1)}MB >= 100MB`)
  } else if (!modelPath || !fs.existsSync(modelPath)) {
    t.comment(`skipping: set QVAC_VLA_MODEL to a valid GGUF (got "${modelPath ?? ''}")`)
    t.pass()
    return
  }

  // Two fixtures × two backends:
  //   - 'fixed': synthetic gray pixels + BOS-only tokens — fast smoke +
  //     numerical correctness. Always runs (assets are committed).
  //   - 'real':  real LIBERO frame + instruction + state + seeded noise —
  //     exercises the full vision/attention/ODE graph. Skipped with a
  //     comment if its assets aren't committed yet (run
  //     scripts/generate_reference.py --fixture real once to generate).
  for (const fixtureName of ['fixed', 'real']) {
    for (const backend of ['auto', 'cpu']) {
      await _runEndToEnd(t, modelPath, backend, fixtureName)
    }
  }
})
