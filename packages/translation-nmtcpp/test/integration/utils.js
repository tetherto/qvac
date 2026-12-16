'use strict'

const fs = require('bare-fs')
const path = require('bare-path')
const os = require('bare-os')
const process = require('bare-process')

// ============================================================================
// Platform Detection
// ============================================================================

/** Current platform (darwin, linux, win32, ios, android) */
const platform = process.platform

/** Whether running on mobile device (iOS or Android) */
const isMobile = platform === 'ios' || platform === 'android'

// ============================================================================
// Singleton Performance Reporter
// ============================================================================

// Dynamic require via path.join prevents bare-pack from statically resolving
// the path during mobile bundling (the script lives outside the addon package).
let createPerformanceReporter, evaluateTranslationQuality, findTranslationGroundTruth
const _scriptBase = path.join('..', '..', '..', '..', 'scripts', 'test-utils')
try {
  const perfReporterMod = require(path.join(_scriptBase, 'performance-reporter'))
  perfReporterMod.configure({ fs, path, process, os })
  createPerformanceReporter = perfReporterMod.createPerformanceReporter
} catch (_) {
  // Mobile bundle — inline lightweight reporter that records metrics and
  // emits [PERF_REPORT_START]...[PERF_REPORT_END] markers to console so the
  // NMT mobile workflow (or a manual `grep` on Device Farm logs) can pull
  // the numbers out. Mirrors the OCR pattern from PR #1625.
  createPerformanceReporter = function (opts) {
    const _results = []
    const _startedAt = new Date().toISOString()
    const _addon = (opts && opts.addon) || 'unknown'
    const _addonType = (opts && opts.addonType) || 'generic'
    const _platform = (process && process.platform) || ''
    const _device = {
      name: _platform,
      platform: _platform,
      os_version: '',
      arch: os && os.arch ? os.arch() : '',
      runner: 'device-farm'
    }

    return {
      record(testName, metrics, extra) {
        const entry = {
          test: testName,
          execution_provider: (extra && extra.execution_provider) || null,
          metrics: Object.assign(
            {
              total_time_ms: null,
              decode_time_ms: null,
              generated_tokens: null,
              tps: null,
              chrfpp: null
            },
            metrics || {}
          ),
          input: (extra && extra.input) || null,
          output: (extra && extra.output) || null,
          reference: (extra && extra.reference) || null
        }
        // Store quality separately so aggregate.js's Quality Summary
        // section can render chrF++ in the mobile HTML / MD report.
        if (extra && extra.quality) entry.quality = extra.quality
        _results.push(entry)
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
      writeReport(destPath) {
        const json = JSON.stringify(this.toJSON())
        // Write JSON to best-effort device paths so Device Farm artifact
        // collection can grab it. Mirrors OCR's inline reporter.
        //
        // On iOS, `global.testDir` (set by qvac-test-addon-mobile) maps
        // to the app's Documents directory, which Appium's `pullFile`
        // can reach as `@<bundle>:documents/perf-report.json`. We also
        // try `os.tmpdir()` (the app's tmp container) which is reachable
        // as `@<bundle>:tmp/perf-report.json`.
        const dirs = []
        if (typeof global !== 'undefined' && global.testDir) dirs.push(global.testDir)
        if (_platform === 'android') {
          dirs.push('/sdcard/Android/data/io.tether.test.qvac/files')
          dirs.push('/storage/emulated/0/Android/data/io.tether.test.qvac/files')
          dirs.push('/data/local/tmp')
        }
        try {
          if (os && typeof os.tmpdir === 'function') dirs.push(os.tmpdir())
        } catch (_) {}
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
        // Also write to the explicit destPath the desktop reporter uses,
        // when it is writable (e.g. when running integration tests on a
        // simulator host with shared filesystem).
        if (destPath) {
          try {
            try {
              fs.mkdirSync(path.dirname(destPath), { recursive: true })
            } catch (_) {}
            fs.writeFileSync(destPath, json)
          } catch (_) {}
        }
      },
      writeStepSummary() {
        /* no step summary on mobile */
      },
      writeToConsole() {
        try {
          const json = JSON.stringify(this.toJSON())
          // Chunk large payloads so Android logcat per-entry size limits
          // don't truncate the report.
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
        } catch (err) {
          console.log('[perf-reporter] mobile console write failed: ' + err.message)
        }
      },
      get length() {
        return _results.length
      }
    }
  }
}

try {
  const translationQualityMod = require(path.join(_scriptBase, 'translation-quality'))
  translationQualityMod.configure({ fs, path })
  evaluateTranslationQuality = translationQualityMod.evaluateTranslationQuality
  findTranslationGroundTruth = translationQualityMod.findTranslationGroundTruth
} catch (_) {
  // Mobile bundle fallback — inline chrF++ + fixture data so quality
  // scoring works on device without file I/O for fixture JSONs.
  //
  // The inline fixtures are a verbatim copy of the three
  // packages/translation-nmtcpp/test/integration/fixtures/*.quality.json
  // files. Keep them in sync if the on-disk fixtures change.
  const _inlineFixtures = {
    'bergamot.quality.json': [
      {
        source: 'Hello, how are you?',
        src_lang: 'en',
        dst_lang: 'it',
        reference: 'Ciao, come stai?',
        notes: 'validated 2026-04-23 (informal register)'
      }
    ],
    'indictrans.quality.json': [
      {
        source: 'Hello, how are you?',
        src_lang: 'eng_Latn',
        dst_lang: 'hin_Deva',
        reference: 'नमस्ते, आप कैसे हैं?',
        notes: 'validated 2026-04-23 (formal register, आप)'
      },
      {
        source: 'नमस्ते, आप कैसे हैं?',
        src_lang: 'hin_Deva',
        dst_lang: 'eng_Latn',
        reference: 'Hello, how are you?',
        notes: 'validated 2026-06-01 (reverse direction, QVAC-19836)'
      }
    ],
    'pivot-bergamot.quality.json': [
      {
        source: 'Buenos días, ¿cómo estás hoy?',
        src_lang: 'es',
        dst_lang: 'it',
        reference: 'Buongiorno, come stai oggi?',
        notes: 'validated 2026-04-23 (informal register)'
      },
      {
        source: "Bonjour, comment allez-vous aujourd'hui?",
        src_lang: 'fr',
        dst_lang: 'es',
        reference: 'Hola, ¿cómo está usted hoy?',
        notes: 'validated 2026-04-23 (formal register, usted)'
      }
    ]
  }

  function _cleanWhitespace(text) {
    return String(text)
      .replace(/\r\n/g, '\n')
      .replace(/[\t\v\f]/g, ' ')
      .replace(/ {2,}/g, ' ')
      .trim()
  }

  function _extractCharNgrams(text, n) {
    const stripped = text.replace(/\s+/g, '')
    const grams = new Map()
    if (stripped.length < n) return grams
    for (let i = 0; i <= stripped.length - n; i++) {
      const g = stripped.slice(i, i + n)
      grams.set(g, (grams.get(g) || 0) + 1)
    }
    return grams
  }

  function _extractWordNgrams(text, n) {
    const words = text.split(/\s+/).filter(Boolean)
    const grams = new Map()
    if (words.length < n) return grams
    for (let i = 0; i <= words.length - n; i++) {
      const g = words.slice(i, i + n).join(' ')
      grams.set(g, (grams.get(g) || 0) + 1)
    }
    return grams
  }

  function _computePR(hGrams, rGrams) {
    let hTotal = 0
    for (const c of hGrams.values()) hTotal += c
    let rTotal = 0
    for (const c of rGrams.values()) rTotal += c
    if (hTotal === 0 || rTotal === 0) return null
    let matches = 0
    for (const [g, hc] of hGrams) {
      const rc = rGrams.get(g)
      if (rc !== undefined) matches += Math.min(hc, rc)
    }
    return { p: matches / hTotal, r: matches / rTotal }
  }

  function _chrfpp(hypothesis, reference) {
    const h = _cleanWhitespace(hypothesis)
    const r = _cleanWhitespace(reference)
    if (h.length === 0 || r.length === 0) return 0
    let precSum = 0
    let recSum = 0
    let validOrders = 0
    for (let n = 1; n <= 6; n++) {
      const res = _computePR(_extractCharNgrams(h, n), _extractCharNgrams(r, n))
      if (res) {
        precSum += res.p
        recSum += res.r
        validOrders++
      }
    }
    for (let n = 1; n <= 2; n++) {
      const res = _computePR(_extractWordNgrams(h, n), _extractWordNgrams(r, n))
      if (res) {
        precSum += res.p
        recSum += res.r
        validOrders++
      }
    }
    if (validOrders === 0) return 0
    const avgP = precSum / validOrders
    const avgR = recSum / validOrders
    if (avgP === 0 && avgR === 0) return 0
    const b2 = 4 // beta=2 squared
    return ((1 + b2) * avgP * avgR) / (b2 * avgP + avgR)
  }

  function _round4(v) {
    return Math.round(v * 10000) / 10000
  }

  evaluateTranslationQuality = function (hypothesis, groundTruthEntry) {
    if (!groundTruthEntry || typeof groundTruthEntry !== 'object') return null
    const reference = groundTruthEntry.reference || ''
    return {
      source: groundTruthEntry.source || null,
      reference,
      src_lang: groundTruthEntry.src_lang || null,
      dst_lang: groundTruthEntry.dst_lang || null,
      chrfpp: _round4(_chrfpp(hypothesis, reference))
    }
  }

  findTranslationGroundTruth = function (fixturePath, source, srcLang, dstLang) {
    // Map fixture file basename → inline entries. Works on mobile where
    // the fixture JSON isn't bundled as a readable file.
    const key = String(fixturePath).split(/[\\/]/).pop()
    const entries = _inlineFixtures[key]
    if (!Array.isArray(entries)) return null
    for (const entry of entries) {
      if (entry.source === source && entry.src_lang === srcLang && entry.dst_lang === dstLang) {
        return entry
      }
    }
    return null
  }
}

const _perfReporter = createPerformanceReporter({
  addon: 'nmtcpp',
  addonType: 'translation'
})

const _reportPath = path.resolve(__dirname, '../../test/results/performance-report.json')
let _reportScheduled = false

function _scheduleReportWrite() {
  if (_reportScheduled) return
  _reportScheduled = true
  process.on('exit', () => {
    if (_perfReporter.length > 0) {
      _perfReporter.writeReport(_reportPath)
      _perfReporter.writeStepSummary()
      // On mobile, also emit the report to console so Device Farm log
      // collection captures it. No-op on desktop (writeToConsole is
      // only defined on the mobile inline reporter).
      if (isMobile && typeof _perfReporter.writeToConsole === 'function') {
        _perfReporter.writeToConsole()
      }
    }
  })
}

// ============================================================================
// Test Timeouts
// ============================================================================

/** Mobile timeout: 10 minutes (model downloads can be slow) */
const MOBILE_TIMEOUT = 600 * 1000

/**
 * Desktop timeout: 5 minutes. Models are pre-downloaded, but under the
 * GGML_BACKEND_DL fabric the CPU backend is a runtime-dispatched microarch
 * variant (GGML_NATIVE=OFF) rather than a -march=native build, so CPU-path
 * translations (esp. IndicTrans beam decode + the CPU-vs-GPU parity test) run
 * slower than the old static build — ~80-130s on loaded runners, right at the
 * old 120s ceiling, making it a coin-flip. The tests themselves pass (asserts
 * green); this is timeout headroom for the slower-but-correct DL CPU path, not
 * a relaxed assertion.
 */
const DESKTOP_TIMEOUT = 300 * 1000

/** Appropriate timeout based on platform */
const TEST_TIMEOUT = isMobile ? MOBILE_TIMEOUT : DESKTOP_TIMEOUT

// ============================================================================
// Download Helpers
// ============================================================================

/**
 * Downloads a file from URL to destination path with redirect support
 * Handles HTTP 301/302/307/308 redirects up to maxRedirects times
 *
 * @param {string} url - Source URL to download from
 * @param {string} destPath - Local file path to save to
 * @param {number} [maxRedirects=5] - Maximum number of redirects to follow
 * @returns {Promise<void>}
 * @throws {Error} If download fails or redirects exceed limit
 */
async function downloadFile(url, destPath, maxRedirects = 5, maxRetries = 3) {
  const fetch = require('bare-fetch')

  // Retry loop for transient network errors (CONNECTION_LOST, socket hang up).
  // Without this an unhandled rejection from bare-fetch on Device Farm's
  // flaky mobile network can abort the whole Bare process — which surfaced
  // on Samsung Galaxy S25 Ultra as a SIGABRT inside libbare-kit.so::
  // js_callback_s::on_call during the second IndicTrans re-download.
  let lastErr = null
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    if (attempt > 0) {
      const backoffMs = 500 * 2 ** (attempt - 1)
      console.log(
        `   Retry ${attempt}/${maxRetries - 1} after ${backoffMs}ms (last error: ${lastErr && lastErr.message})`
      )
      await new Promise((resolve) => setTimeout(resolve, backoffMs))
    }
    try {
      console.log(`Downloading: ${url.substring(0, 60)}...`)
      const response = await fetch(url, { redirect: 'follow', follow: maxRedirects })

      if ([301, 302, 307, 308].includes(response.status)) {
        const location = response.headers.get('location')
        if (location && maxRedirects > 0) {
          console.log(`   Following redirect to: ${location.substring(0, 60)}...`)
          return downloadFile(location, destPath, maxRedirects - 1, maxRetries)
        }
        throw new Error(
          `HTTP ${response.status}: Redirect not followed (no location header or max redirects exceeded)`
        )
      }

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`)
      }

      const buffer = await response.arrayBuffer()
      fs.writeFileSync(destPath, Buffer.from(buffer))
      console.log(
        `Downloaded: ${path.basename(destPath)} (${(buffer.byteLength / 1024 / 1024).toFixed(1)}MB)`
      )
      return
    } catch (err) {
      lastErr = err
      // Only retry on network errors; HTTP status errors are deterministic.
      if (err && /HTTP \d{3}/.test(err.message || '')) throw err
    }
  }
  throw new Error(`downloadFile failed after ${maxRetries} attempts: ${lastErr && lastErr.message}`)
}

// ============================================================================
// Asset Configuration Loading
// ============================================================================

/**
 * Loads JSON configuration from testAssets directory
 * Searches multiple candidate paths to support both mobile and desktop environments
 *
 * Mobile: Uses global.assetPaths provided by test framework
 * Desktop: Uses filesystem paths relative to test directory
 *
 * @param {string} filename - Configuration filename (e.g., 'bergamot-urls.json')
 * @returns {Object|null} Parsed JSON configuration or null if not found
 */
function loadConfigFromAssets(filename) {
  let urlConfig = null

  // Mobile: Check global.assetPaths (set by test framework)
  if (global.assetPaths) {
    const candidates = [
      `../../testAssets/${filename}`,
      `../mobile/testAssets/${filename}`,
      `testAssets/${filename}`,
      `../testAssets/${filename}`
    ]

    for (const candidate of candidates) {
      if (global.assetPaths[candidate]) {
        try {
          const configData = fs.readFileSync(
            global.assetPaths[candidate].replace('file://', ''),
            'utf8'
          )
          urlConfig = JSON.parse(configData)
          console.log(`   Loaded config from asset: ${candidate}`)
          return urlConfig
        } catch (e) {
          console.log(`   Failed to load asset ${candidate}: ${e.message}`)
        }
      }
    }
  }

  // Desktop: Check filesystem paths
  const fallbackPaths = [
    path.resolve(__dirname, `../mobile/testAssets/${filename}`),
    path.resolve(__dirname, `../../test/mobile/testAssets/${filename}`)
  ]

  for (const fallbackPath of fallbackPaths) {
    if (fs.existsSync(fallbackPath)) {
      try {
        urlConfig = JSON.parse(fs.readFileSync(fallbackPath, 'utf8'))
        console.log(`   Loaded config from file: ${fallbackPath}`)
        return urlConfig
      } catch (e) {
        console.log(`   Failed to parse ${fallbackPath}: ${e.message}`)
      }
    }
  }

  return null
}

// ============================================================================
// Model Availability Helpers
// ============================================================================

// The Device Farm pre_test phase pushes models here; we copy from here instead
// of downloading over the flaky network. Android uses adb into /data/local/tmp
// (app-scoped dirs reject adb writes on Android 11+). iOS uses
// pymobiledevice3 apps push into the app's Documents dir, exposed as
// global.testDir. Host side: scripts/generate-prestage-block.js.
const PRESTAGED_MODEL_DIR = '/data/local/tmp/prestaged-models'

function iosPrestagedModelDir() {
  const dir = global.testDir
  return typeof dir === 'string' && dir.length > 0 ? dir : null
}

function prestagedModelDir() {
  if (platform === 'android') return PRESTAGED_MODEL_DIR
  if (platform === 'ios') return iosPrestagedModelDir()
  return null
}

function readPrestagedModel(modelName) {
  const stagedDir = prestagedModelDir()
  if (!stagedDir) return null
  try {
    const src = path.join(stagedDir, modelName)
    const sizePath = `${src}.size`
    if (!fs.existsSync(src) || !fs.existsSync(sizePath)) return null
    const expectedSize = Number(fs.readFileSync(sizePath, 'utf8').trim())
    if (!Number.isSafeInteger(expectedSize) || expectedSize <= 0) return null
    if (fs.statSync(src).size !== expectedSize) return null
    return { src, expectedSize }
  } catch (_) {}
  return null
}

function prestagedModelPath(modelName) {
  const staged = readPrestagedModel(modelName)
  return staged ? staged.src : null
}

// iOS kills an app that dirties more than 4 GiB in 24h, and there the staged
// file already sits in the app's own writable Documents dir — so copying it
// into the model dir spends that whole budget for nothing. Hardlink instead:
// same inode, zero bytes. On Android the staging dir is a different filesystem,
// so link() fails EXDEV and we fall back to the copy that has always run there.
// `link`/`copy` are injectable so that fallback is unit-testable.
function linkOrCopySync({ src, dest, link = fs.linkSync, copy = fs.copyFileSync }) {
  // Same path in and out — the staged file IS the destination (a caller whose
  // model dir is testDir itself). Deleting first would destroy the staged model
  // and leave both link() and copy() failing ENOENT; the copy this replaced was
  // a harmless no-op here.
  if (path.resolve(src) === path.resolve(dest)) return 'link'

  try {
    fs.unlinkSync(dest)
  } catch (_) {}

  try {
    link(src, dest)
    return 'link'
  } catch (err) {
    console.log(
      `[prestage] hardlink failed on ${platform} (${err.message}); falling back to a byte copy`
    )
  }

  copy(src, dest)
  return 'copy'
}

// Require the exact host-recorded byte count on both sides of the staging step
// so truncated staged files fall through to the normal presigned-S3 download.
function copyPrestagedModel(modelName, destPath, minBytes) {
  const staged = readPrestagedModel(modelName)
  if (!staged || staged.expectedSize < minBytes) return false
  try {
    const dir = path.dirname(destPath)
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
    const how = linkOrCopySync({ src: staged.src, dest: destPath })
    const size = fs.statSync(destPath).size
    if (size === staged.expectedSize) {
      console.log(
        `[prestage] Using pre-staged model ${modelName} (${(size / 1024 / 1024).toFixed(1)}MB, ` +
          `${how === 'link' ? 'hardlinked' : 'copied'})`
      )
      return true
    }
    fs.unlinkSync(destPath)
  } catch (err) {
    console.log(`[prestage] staging of ${modelName} failed: ${err.message}`)
    try {
      fs.unlinkSync(destPath)
    } catch (_) {}
  }
  return false
}

/**
 * Ensures IndicTrans model is available
 * Desktop: Expects model at ../../model/indictrans/ggml-indictrans2-en-indic-dist-200M-q4_0.bin
 * Mobile: Downloads from presigned URL configured in indictrans-model-urls.json
 *
 * @returns {Promise<string>} Path to IndicTrans model file
 * @throws {Error} If model not found/available or corrupted (< 100MB)
 */
async function ensureIndicTransModel() {
  const modelFilename = 'ggml-indictrans2-en-indic-dist-200M-q4_0.bin'
  const relativeDir = '../../model/indictrans'
  const modelPath = path.resolve(__dirname, relativeDir, modelFilename)

  // Desktop: Check if model exists locally
  if (fs.existsSync(modelPath)) {
    const stats = fs.statSync(modelPath)
    const sizeMB = stats.size / (1024 * 1024)
    if (sizeMB < 100) {
      throw new Error(
        `IndicTrans model file seems corrupted (expected ~127MB, got ${sizeMB.toFixed(2)}MB)`
      )
    }
    return modelPath
  }

  // Desktop without model: Error (should be pre-downloaded)
  if (!isMobile) {
    throw new Error(`IndicTrans model not found at ${modelPath}. Please download it first.`)
  }

  // Mobile: resolve the writable cache path first, then prefer a cached or
  // pre-staged model before touching the (flaky) presigned-S3 network.
  const writableRoot = global.testDir || '/tmp'
  const modelsDir = path.join(writableRoot, 'translation-models', 'indictrans')
  fs.mkdirSync(modelsDir, { recursive: true })

  const destPath = path.join(modelsDir, modelFilename)

  // Cache hit: IndicTrans is 200MB+, so re-downloading for every test
  // variant (GPU/CPU) wastes bandwidth and exposes each run to transient
  // S3/Device-Farm network failures — the root cause of the Samsung
  // Galaxy S25 Ultra CONNECTION_LOST → SIGABRT seen in CI run 1212.
  if (fs.existsSync(destPath)) {
    const cachedStats = fs.statSync(destPath)
    const cachedMB = cachedStats.size / (1024 * 1024)
    if (cachedMB >= 100) {
      console.log(`Reusing cached IndicTrans model: ${destPath} (${cachedMB.toFixed(1)}MB)`)
      return destPath
    }
    console.log(`Cached IndicTrans model is undersized (${cachedMB.toFixed(2)}MB) — re-downloading`)
  }

  // The pre_test phase adb-pushes the model to /data/local/tmp; copy it into the
  // cache and skip the S3 download.
  if (copyPrestagedModel(modelFilename, destPath, 100 * 1024 * 1024)) {
    return destPath
  }

  // Mobile: Download from presigned URL
  const configFilename = 'indictrans-model-urls.json'
  const urlConfig = loadConfigFromAssets(configFilename)

  if (!urlConfig || !urlConfig.modelUrl) {
    throw new Error('IndicTrans model URLs config not found - cannot download model on mobile')
  }

  await downloadFile(urlConfig.modelUrl, destPath)

  // Validate downloaded model size
  const stats = fs.statSync(destPath)
  const sizeMB = stats.size / (1024 * 1024)
  if (sizeMB < 100) {
    throw new Error(
      `Downloaded IndicTrans model seems corrupted (expected ~127MB, got ${sizeMB.toFixed(2)}MB)`
    )
  }

  return destPath
}

/**
 * Ensures Bergamot model is available
 *
 * Download priority:
 *   1. Check local path (../../model/bergamot/enit/)
 *   2. Fallback: download directly from Firefox Remote Settings CDN
 *
 * @returns {Promise<string>} Path to Bergamot model directory
 * @throws {Error} If model files not found/available
 */
async function ensureBergamotModel() {
  const {
    ensureBergamotModelFiles
  } = require('@qvac/translation-nmtcpp/lib/bergamot-model-fetcher')

  // Check pre-existing local model first
  const relativeDir = '../../model/bergamot/enit'
  const modelDir = path.resolve(__dirname, relativeDir)

  if (fs.existsSync(modelDir)) {
    const files = fs.readdirSync(modelDir)
    const hasIntgemm = files.some((f) => f.includes('.intgemm'))
    const hasVocab = files.some((f) => f.includes('.spm'))

    if (hasIntgemm && hasVocab) {
      return modelDir
    }
  }

  // Not found locally — download from Firefox CDN
  const writableRoot = isMobile ? global.testDir || '/tmp' : path.resolve(__dirname, '../..')
  const destDir = path.join(writableRoot, 'model', 'bergamot', 'enit')

  return ensureBergamotModelFiles('en', 'it', destDir)
}

/**
 * Ensures a Firefox Translations Bergamot model for `srcLang`→`dstLang`.
 * Desktop: reuses ../../model/bergamot/<src><dst> when present.
 * Otherwise downloads it from the Firefox Remote Settings CDN.
 *
 * @returns {Promise<string>} Path to the model directory
 */
function ensureBergamotPairModel(srcLang, dstLang) {
  const {
    ensureBergamotModelFiles
  } = require('@qvac/translation-nmtcpp/lib/bergamot-model-fetcher')
  const writableRoot = isMobile ? global.testDir || '/tmp' : path.resolve(__dirname, '../..')
  const destDir = path.join(writableRoot, 'model', 'bergamot', `${srcLang}${dstLang}`)
  return ensureBergamotModelFiles(srcLang, dstLang, destDir)
}

// TranslatePsy-EuroNano en-xx, Tiny variant (~18 MB), pinned to a Hub revision
// so the test always decodes with the same weights. Size and SHA-256 are the
// Hub's LFS metadata for that revision; a cached or downloaded file must match
// both.
const TRANSLATEPSY_EURONANO_REVISION = '3a5e1e4e2f7001ff5cfd79785bef03cf19281b73'
const TRANSLATEPSY_EURONANO_FILES = [
  {
    name: 'model.intgemm.alphas.bin',
    size: 17141227,
    sha256: '646c87844fd9917e929feed627ec7f21b245f7bfded5442b61dc8b4b1b1e68dd'
  },
  {
    name: 'vocab.spm',
    size: 805231,
    sha256: 'f76ce75a335872f27c812c7d122051f923565b5111adc36f207a15be4cbc9a51'
  }
]

// SHA-256 round constants (FIPS 180-4).
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
])

/**
 * SHA-256 of `bytes` as lowercase hex. The package has no crypto dependency,
 * and Bare has no built-in hash, so the test helpers carry their own.
 *
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function sha256Hex(bytes) {
  const bitLength = bytes.length * 8
  const padded = new Uint8Array(((bytes.length + 9 + 63) >> 6) << 6)
  padded.set(bytes)
  padded[bytes.length] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(padded.length - 8, Math.floor(bitLength / 0x100000000))
  view.setUint32(padded.length - 4, bitLength >>> 0)

  const hash = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
  ])
  const w = new Uint32Array(64)
  const rotr = (x, n) => (x >>> n) | (x << (32 - n))
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4)
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)
      w[i] = w[i - 16] + s0 + w[i - 7] + s1
    }
    let [a, b, c, d, e, f, g, h] = hash
    for (let i = 0; i < 64; i++) {
      const t1 =
        (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + SHA256_K[i] + w[i]) |
        0
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0
      h = g
      g = f
      f = e
      e = (d + t1) | 0
      d = c
      c = b
      b = a
      a = (t1 + t2) | 0
    }
    hash[0] += a
    hash[1] += b
    hash[2] += c
    hash[3] += d
    hash[4] += e
    hash[5] += f
    hash[6] += g
    hash[7] += h
  }
  return Array.from(hash, (word) => word.toString(16).padStart(8, '0')).join('')
}

/** Whether the file at `filePath` has the pinned size and SHA-256. */
function matchesPin(filePath, pin) {
  if (!fs.existsSync(filePath) || fs.statSync(filePath).size !== pin.size) return false
  return sha256Hex(fs.readFileSync(filePath)) === pin.sha256
}

/**
 * Ensures the TranslatePsy-EuroNano en-xx Tiny pack (intgemm model + vocab),
 * downloading it from Hugging Face when missing or when a cached file does not
 * match the pinned revision. A download lands in a temporary file and is
 * renamed into place only once it matches, so the native loader never sees a
 * partial or foreign file. The files keep the Hub's en-xx/Tiny/intgemm layout.
 *
 * @returns {Promise<{ model: string, vocab: string }>} Absolute file paths
 */
async function ensureTranslatePsyEuroNanoEnXx() {
  const writableRoot = isMobile ? global.testDir || '/tmp' : path.resolve(__dirname, '../..')
  const destDir = path.join(
    writableRoot,
    'model',
    'TranslatePsy-EuroNano',
    'en-xx',
    'Tiny',
    'intgemm'
  )
  if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true })

  for (const file of TRANSLATEPSY_EURONANO_FILES) {
    const dest = path.join(destDir, file.name)
    if (matchesPin(dest, file)) continue
    if (fs.existsSync(dest)) {
      console.log(
        `[translatepsy] ${file.name} does not match the pinned revision; downloading it again`
      )
    }

    const url =
      'https://huggingface.co/qvac/TranslatePsy-EuroNano/resolve/' +
      `${TRANSLATEPSY_EURONANO_REVISION}/en-xx/Tiny/intgemm/${file.name}`
    const partial = `${dest}.download`
    // Retries dropped connections; HTTP errors fail at once.
    await downloadFile(url, partial)
    if (!matchesPin(partial, file)) {
      fs.unlinkSync(partial)
      throw new Error(
        `${url} does not match the pinned ${file.size}-byte file with SHA-256 ${file.sha256}`
      )
    }
    fs.renameSync(partial, dest)
  }

  return {
    model: path.join(destDir, 'model.intgemm.alphas.bin'),
    vocab: path.join(destDir, 'vocab.spm')
  }
}

// ============================================================================
// Logger and Status Helpers
// ============================================================================

/**
 * Creates a logger for capturing C++ addon output
 * Routes all log levels to console with prefix for easy identification.
 * Exposes getLevel() so @qvac/logging uses level 'debug' and does not filter debug messages.
 *
 * @returns {Object} Logger object with error, warn, info, debug methods and getLevel
 */
function createLogger() {
  return {
    error: (msg) => console.log('[C++ ERROR]:', msg),
    warn: (msg) => console.log('[C++ WARN]:', msg),
    info: (msg) => console.log('[C++ INFO]:', msg),
    debug: (msg) => console.log('[C++ DEBUG]:', msg)
  }
}

// ============================================================================
// Performance Metrics Helpers
// ============================================================================

/**
 * Creates a performance collector for tracking translation metrics
 * Tracks timing, tokens, and output during streaming translation
 * Can be combined with native addon stats for complete metrics
 *
 * @returns {Object} Collector with tracking methods and metrics getters
 */
function createPerformanceCollector() {
  let startTime = null
  let firstTokenTime = null
  let generatedText = ''

  return {
    /**
     * Sets the start time for performance measurement
     */
    start() {
      startTime = Date.now()
      firstTokenTime = null
      generatedText = ''
    },

    /**
     * Called when new output is received (onUpdate handler)
     * @param {string} data - The output chunk received
     */
    onToken(data) {
      if (firstTokenTime === null && startTime) {
        firstTokenTime = Date.now()
      }
      generatedText += data
    },

    /**
     * Gets the collected metrics after translation completes
     * Fetches computed statistics from native addon
     *
     * @param {string} prompt - The input prompt text
     * @param {Object} [addonStats={}] - Native stats from response.stats (totalTime, totalTokens, decodeTime, TPS)
     * @returns {Object} Performance metrics
     */
    getMetrics(prompt, addonStats = {}) {
      // The pivot addon reports per-sub-model stats under prefixed keys
      // (e.g. "BERGAMOT : ->totalTokens", "BERGAMOT : ->TPS") rather than
      // flat keys, so a naive `addonStats.totalTokens` read returns 0 for
      // pivot rows even though the data is present.
      //
      // We read prefixed values for TOKENS and TPS (better than showing 0
      // or "-"), but NOT for time — when the addon only reports prefix
      // stats, those reflect a single sub-model, and wall-clock time is
      // a more faithful "pivot total time" for the composite operation.
      function _extractStat(key, { allowPrefix = true } = {}) {
        if (addonStats == null) return null
        if (typeof addonStats[key] === 'number') return addonStats[key]
        if (!allowPrefix) return null
        for (const k of Object.keys(addonStats)) {
          if (k === key) return addonStats[k]
          if (k.endsWith('->' + key) || k.endsWith(key)) {
            if (typeof addonStats[k] === 'number') return addonStats[k]
          }
        }
        return null
      }

      // Time columns: flat addon time only. Fall back to wall-clock when
      // the addon omits it (pivot case). For decode, when there is no
      // better signal we approximate decode ≈ total — prompt processing
      // is negligible for short NMT sentences, and the pivot addon fires
      // onUpdate once at the end rather than streaming, so firstTokenTime
      // ≈ completion time.
      const now = Date.now()
      const wallClockTotalMs = startTime ? now - startTime : 0

      const addonTotalSec = _extractStat('totalTime', { allowPrefix: false })
      const addonDecodeSec = _extractStat('decodeTime', { allowPrefix: false })

      const totalTimeMs =
        addonTotalSec && addonTotalSec > 0 ? addonTotalSec * 1000 : wallClockTotalMs
      const decodeTimeMs =
        addonDecodeSec && addonDecodeSec > 0 ? addonDecodeSec * 1000 : totalTimeMs

      // Token count and TPS: accept prefixed values too (pivot). If TPS
      // is missing but tokens + decode are available, compute it so the
      // column is never "0" when data is in fact inferrable.
      const generatedTokens = _extractStat('totalTokens') || 0
      let tps = _extractStat('TPS') || 0
      if (!tps && generatedTokens > 0 && decodeTimeMs > 0) {
        tps = (generatedTokens / decodeTimeMs) * 1000
      }

      return {
        totalTime: totalTimeMs,
        generatedTokens,
        prompt,
        tps,
        fullOutput: generatedText,
        decodeTime: decodeTimeMs
      }
    }
  }
}

/**
 * Formats performance metrics for test output
 * Outputs in a structured format for easy parsing by log analyzers
 *
 * @param {string} label - Test label prefix (e.g., '[Bergamot]')
 * @param {Object} metrics - Metrics object from createPerformanceCollector().getMetrics()
 * @param {Object} [opts] - Optional reporter extras
 * @param {string} [opts.fixturePath] - Path to the ground-truth fixture JSON (enables chrF++ scoring)
 * @param {string} [opts.srcLang]     - Source language code (matches fixture entry)
 * @param {string} [opts.dstLang]     - Destination language code (matches fixture entry)
 * @param {string} [opts.execution_provider] - Runtime backend tag (e.g. 'Vulkan0', 'OpenCL', 'Metal').
 *                                             If omitted, falls back to regex-parsing the label for
 *                                             '[GPU]' / '[CPU]' so call sites that don't know the
 *                                             actual runtime backend still tag records sensibly.
 * @returns {string} Formatted performance metrics string
 */
function formatPerformanceMetrics(label, metrics, opts = {}) {
  const { totalTime, generatedTokens, prompt, tps, fullOutput, decodeTime } = metrics

  const totalTimeMs = typeof totalTime === 'number' ? totalTime : 0
  const totalSeconds = (totalTimeMs / 1000).toFixed(2)
  const tpsValue = typeof tps === 'number' ? tps.toFixed(2) : '0.00'
  const decodeTimeMs = typeof decodeTime === 'number' ? decodeTime : 0

  let quality = null
  if (opts && opts.fixturePath && prompt && opts.srcLang && opts.dstLang) {
    try {
      const gt = findTranslationGroundTruth(opts.fixturePath, prompt, opts.srcLang, opts.dstLang)
      if (gt) {
        quality = evaluateTranslationQuality(fullOutput || '', gt)
      }
    } catch (err) {
      console.log(`[translation-quality] evaluation failed: ${err.message}`)
    }
  }

  // Prefer a caller-supplied execution_provider (the true runtime backend
  // name, e.g. 'Vulkan0' / 'OpenCL') so perf-baselines keyed by EP stay
  // accurate even when the test label says '[GPU]' but a silent CPU
  // fallback happened. Fall back to regex-parsing the label so call sites
  // that don't know the runtime backend still tag records sensibly.
  const ep =
    opts.execution_provider ||
    (/\[gpu\]/i.test(label) ? 'gpu' : /\[cpu\]/i.test(label) ? 'cpu' : null)

  _perfReporter.record(
    label,
    {
      total_time_ms: Math.round(totalTimeMs),
      decode_time_ms: Math.round(decodeTimeMs),
      generated_tokens: generatedTokens || null,
      tps: typeof tps === 'number' && tps > 0 ? parseFloat(tpsValue) : null,
      chrfpp: quality ? quality.chrfpp : null
    },
    {
      execution_provider: ep,
      input: prompt || null,
      output: fullOutput || null,
      // `quality` is duplicated from metrics.chrfpp so that aggregate.js's
      // Quality Summary section (which reads `result.quality.*`) renders a
      // chrF++ column in the HTML/MD mobile + desktop perf-reports. The
      // Step Summary table keeps reading metrics.chrfpp — no behaviour
      // change there.
      quality: quality ? { chrfpp: quality.chrfpp, reference: quality.reference } : null,
      reference: quality ? quality.reference : null
    }
  )
  _scheduleReportWrite()

  // On mobile, the Bare process is hosted inside the native app and
  // typically does not exit between test runs, so `process.on('exit')`
  // never fires. Flush the perf report after every record() so that
  // WDIO's after: hook finds a ready-to-pull perf-report.json in the
  // app's Documents/ (iOS) or /sdcard/.../files/ (Android) directory.
  // Also emit markers to stdout so Device Farm log collection can
  // recover the report via extract-from-log.js if pullFile fails.
  if (isMobile && typeof _perfReporter.writeReport === 'function') {
    try {
      _perfReporter.writeReport(_reportPath)
    } catch (_) {}
    if (typeof _perfReporter.writeToConsole === 'function') {
      try {
        _perfReporter.writeToConsole()
      } catch (_) {}
    }
  }

  let out = `${label} Performance Metrics:
    - Total time: ${totalTimeMs.toFixed(0)}ms (${totalSeconds}s)
    - Decode time: ${decodeTimeMs.toFixed(2)}ms
    - Generated tokens: ${generatedTokens} tokens
    - Prompt: "${prompt}"
    - Tokens per second (TPS): ${tpsValue} t/s
    - Full output: "${fullOutput}"`

  if (quality && typeof quality.chrfpp === 'number') {
    out += `\n    - chrF++: ${quality.chrfpp.toFixed(4)}`
  }

  return out
}

// ============================================================================
// GPU Device Discovery
// ============================================================================

/**
 * Backend names that indicate the addon did NOT bind a real GPU device at the
 * requested index. Used both by `discoverGpuDevices()` to terminate probing
 * and by `resolveExecutionProvider()` to mark a synthetic GPU test as a
 * `cpu (fallback)` row when GGML couldn't load the requested backend.
 *
 * - `CPU` / `Unloaded` — addon-level sentinels emitted when no backend is
 *   bound (e.g. before activate(), or when GGML loader fix isn't available
 *   on the runner).
 * - `Bergamot-CPU` — Bergamot models are intgemm-only and never expose a GPU
 *   backend; this sentinel surfaces the architectural limitation.
 * - `BLAS` — GGML's CPU-side matmul helper on macOS. Reports as a "device"
 *   in enumeration but is conceptually CPU work, not a separate GPU.
 */
const CPU_SENTINEL_BACKENDS = new Set(['CPU', 'Unloaded', 'Bergamot-CPU', 'BLAS'])

/**
 * Normalise an addon `getActiveBackendName()` result into the
 * `execution_provider` tag recorded in perf-report.json.
 *
 * - Real GPU backend (e.g. `Metal`, `Vulkan0`, `OpenCL`) → lowercased,
 *   trailing-digit-stripped tag (`metal`, `vulkan`, `opencl`) so per-EP
 *   baselines stay stable across multi-GPU systems.
 * - `useGpu === false` + any sentinel → `cpu` (so a `[CPU]` label never
 *   reports `blas` in the EP column on macOS).
 * - `useGpu === true` + sentinel → `cpu (fallback)` to make it obvious in
 *   the Step Summary that the requested GPU backend wasn't available and
 *   the test ran on CPU. Once Ian's loader fix lands per platform
 *   (QVAC-17640 / QVAC-17880), the same row auto-flips to the real backend
 *   tag without further CI work.
 */
function resolveExecutionProvider(backendName, useGpu) {
  if (backendName && !CPU_SENTINEL_BACKENDS.has(backendName)) {
    return backendName.toLowerCase().replace(/\s+/g, '-').replace(/\d+$/, '')
  }
  if (!useGpu) return 'cpu'
  return 'cpu (fallback)'
}

/**
 * Maximum GPU device indices to probe.  Covers multi-GPU desktops (e.g.
 * Vulkan0 + Vulkan1) and mixed-backend mobile (Vulkan + OpenCL).  Probing
 * stops early when a device index falls back to CPU, so the actual cost is
 * O(N_real_devices + 1).
 */
const MAX_GPU_DEVICE_PROBES = 4

/** @type {Promise<{ index: number, name: string }[]> | null} */
let _gpuDevicePromise = null

/**
 * Discovers available GPU devices by probe-loading an IndicTrans model with
 * increasing gpu_device indices.  Returns an array of { index, name } for
 * each device that resolved to a non-CPU backend.
 *
 * Uses IndicTrans regardless of which test file calls it — ggml device
 * enumeration is device-dependent, not model-dependent, so a single probe
 * model suffices for all backends (Bergamot, pivot, etc.).
 *
 * Results are cached as a Promise so concurrent callers await the same probe
 * run (avoids the race where a second caller sees an in-progress empty array).
 *
 * @returns {Promise<{ index: number, name: string }[]>}
 */
function discoverGpuDevices() {
  if (_gpuDevicePromise !== null) return _gpuDevicePromise
  _gpuDevicePromise = _probeGpuDevices()
  return _gpuDevicePromise
}

/** @type {Promise<{ index: number, name: string, backend: string }[]> | null} */
let _gpuBackendPromise = null

/**
 * Discovers GPU devices including alternative backend types (Vulkan + OpenCL)
 * for the same physical GPU.  Unlike discoverGpuDevices() which deduplicates
 * by ordinal, this returns one entry per usable backend so that callers can
 * benchmark Vulkan vs OpenCL on the same hardware.
 *
 * Each entry has { index, name, backend } where backend is the gpu_backend
 * config value used to select it (e.g. 'vulkan', 'opencl').
 *
 * @returns {Promise<{ index: number, name: string, backend: string }[]>}
 */
function discoverGpuBackends() {
  if (_gpuBackendPromise !== null) return _gpuBackendPromise
  _gpuBackendPromise = _probeGpuBackends()
  return _gpuBackendPromise
}

const _logger = createLogger()

/**
 * Extracts a physical GPU ordinal from a ggml backend device name.
 *
 * ggml names follow the convention `<ApiType><Ordinal>` — e.g. "Vulkan0",
 * "OpenCL0", "CUDA1", "Metal".  Different API backends sharing the same
 * trailing ordinal refer to the same physical GPU (e.g. Vulkan0 and OpenCL0
 * on a single-SoC mobile device both address the same Adreno/Mali chip).
 *
 * @param {string} name - ggml backend device name
 * @returns {string|null} ordinal string used as deduplication key, or null if no trailing digit
 */
function _extractPhysicalGpuKey(name) {
  const match = name.match(/(\d+)$/)
  return match ? match[1] : null
}

async function _probeGpuDevices() {
  const devices = []
  const seenBackends = new Set()
  const modelPath = await ensureIndicTransModel()
  // Lazy require: utils.js is imported by test files that may not need the
  // native addon (e.g. fixture-only helpers).  Loading it at module scope
  // would force every consumer to load the addon unconditionally.
  const TranslationNmtcpp = require('@qvac/translation-nmtcpp') // eslint-disable-line

  for (let idx = 0; idx < MAX_GPU_DEVICE_PROBES; idx++) {
    let model
    try {
      const config = {
        modelType: TranslationNmtcpp.ModelTypes.IndicTrans,
        use_gpu: true,
        gpu_device: idx,
        beamsize: 1
      }
      if (platform === 'android') {
        const writableRoot = (typeof global !== 'undefined' && global.testDir) || '/tmp'
        config.openclCacheDir = path.join(writableRoot, 'opencl-cache-discover')
        try {
          fs.mkdirSync(config.openclCacheDir, { recursive: true })
        } catch (_) {}
      }
      model = new TranslationNmtcpp({
        files: { model: modelPath },
        params: { mode: 'full', srcLang: 'eng_Latn', dstLang: 'hin_Deva' },
        config,
        logger: createLogger()
      })
      await model.load()
      const name = model.getActiveBackendName()
      const description = model.getActiveBackendDescription()
      await model.unload()

      // CPU sentinels — the addon couldn't bind a real GPU backend at this
      // index. BLAS is GGML's CPU-side matmul accelerator on macOS and is
      // not a meaningful "GPU device" for our perf reports. Stop probing
      // here so callers don't get redundant rows.
      if (CPU_SENTINEL_BACKENDS.has(name)) {
        break
      }
      // Dedupe by backend name so a single physical GPU returned at multiple
      // indices (observed on Android where Vulkan0 came back four times)
      // doesn't pollute the table with identical rows.
      if (seenBackends.has(name)) {
        break
      }
      seenBackends.add(name)
      devices.push({ index: idx, name, description })
    } catch (err) {
      _logger.warn(
        '[discoverGpuDevices] probe at gpu_device=' +
          idx +
          ' failed: ' +
          (err && err.message ? err.message : String(err))
      )
      if (model) {
        try {
          await model.unload()
        } catch (__) {
          /* noop */
        }
      }
      break
    }
  }

  // Deduplicate backends that map to the same physical GPU.
  // ggml names like "Vulkan0" and "OpenCL0" are different API surfaces for
  // the same hardware — the trailing ordinal identifies the physical device.
  // Keep only the first backend discovered per ordinal so tests don't
  // redundantly initialise and run against the same chip twice.
  const seen = new Map()
  const unique = []
  for (const device of devices) {
    const physKey = _extractPhysicalGpuKey(device.name)
    if (physKey !== null && seen.has(physKey)) {
      _logger.info(
        '[discoverGpuDevices] Skipping ' +
          device.name +
          ' (gpu_device=' +
          device.index +
          ') — same physical GPU as ' +
          seen.get(physKey).name +
          ' (ordinal ' +
          physKey +
          ')'
      )
      continue
    }
    if (physKey !== null) seen.set(physKey, device)
    unique.push(device)
  }

  if (unique.length < devices.length) {
    _logger.info(
      '[discoverGpuDevices] Deduplicated ' +
        devices.length +
        ' backends → ' +
        unique.length +
        ' unique physical GPU(s)'
    )
  }

  if (unique.length > 0) {
    _logger.info(
      '[discoverGpuDevices] Discovered GPUs: ' +
        unique.map((d) => d.name + (d.description ? ' (' + d.description + ')' : '')).join(', ')
    )
  }

  return unique
}

/**
 * Backend types to probe when comparing Vulkan vs OpenCL on the same GPU.
 * Each entry is { name, gpuBackend } where gpuBackend is the config value.
 */
const BACKEND_TYPES_TO_PROBE = [
  { label: 'vulkan', gpuBackend: 'vulkan' },
  { label: 'opencl', gpuBackend: 'opencl' }
]

async function _probeGpuBackends() {
  const backends = []
  const modelPath = await ensureIndicTransModel()
  const TranslationNmtcpp = require('@qvac/translation-nmtcpp') // eslint-disable-line

  for (const backendType of BACKEND_TYPES_TO_PROBE) {
    let model
    try {
      const config = {
        modelType: TranslationNmtcpp.ModelTypes.IndicTrans,
        use_gpu: true,
        gpu_backend: backendType.gpuBackend,
        gpu_device: 0,
        beamsize: 1
      }
      if (platform === 'android') {
        const writableRoot = (typeof global !== 'undefined' && global.testDir) || '/tmp'
        config.openclCacheDir = path.join(
          writableRoot,
          'opencl-cache-discover-' + backendType.label
        )
        try {
          fs.mkdirSync(config.openclCacheDir, { recursive: true })
        } catch (_) {}
      }
      model = new TranslationNmtcpp({
        files: { model: modelPath },
        params: { mode: 'full', srcLang: 'eng_Latn', dstLang: 'hin_Deva' },
        config,
        logger: createLogger()
      })
      await model.load()
      const name = model.getActiveBackendName()
      const description = model.getActiveBackendDescription()
      await model.unload()

      if (name === 'CPU' || name === 'Unloaded' || name === 'Bergamot-CPU') {
        _logger.info(
          '[discoverGpuBackends] gpu_backend=' +
            backendType.gpuBackend +
            ' resolved to CPU — skipping'
        )
        continue
      }
      backends.push({ index: 0, name, description, backend: backendType.label })
      _logger.info(
        '[discoverGpuBackends] Found: ' +
          name +
          (description ? ' (' + description + ')' : '') +
          ' via gpu_backend=' +
          backendType.gpuBackend
      )
    } catch (err) {
      _logger.warn(
        '[discoverGpuBackends] gpu_backend=' +
          backendType.gpuBackend +
          ' failed: ' +
          (err && err.message ? err.message : String(err))
      )
      if (model) {
        try {
          await model.unload()
        } catch (__) {
          /* noop */
        }
      }
    }
  }

  return backends
}

// ============================================================================
// Module Exports
// ============================================================================

// ============================================================================
// Shared cancel test inputs
// ============================================================================

const CANCEL_LONG_TEXT_EN =
  'This is a deliberately long sentence intended to give the ' +
  'translation process enough work to still be running when we cancel it, ' +
  'so that the cancel path is exercised mid-inference rather than after ' +
  'the job has already completed on its own.'

const CANCEL_LONG_TEXT_ES =
  'Esta es una oración muy larga que debería tomar un poco de tiempo para traducir. ' +
  'Queremos asegurarnos de que la cancelación funcione correctamente durante la traducción pivote. ' +
  'El texto sigue y sigue para dar tiempo al proceso de ser cancelado antes de terminar.'

module.exports = {
  // Platform detection
  platform,
  isMobile,

  // Model helpers
  ensureIndicTransModel,
  ensureBergamotModel,
  ensureBergamotPairModel,
  ensureTranslatePsyEuroNanoEnXx,
  copyPrestagedModel,
  linkOrCopySync,
  prestagedModelPath,

  // Utilities
  createLogger,
  TEST_TIMEOUT,

  // Performance metrics
  createPerformanceCollector,
  formatPerformanceMetrics,

  // GPU discovery
  discoverGpuDevices,
  discoverGpuBackends,
  MAX_GPU_DEVICE_PROBES,
  CPU_SENTINEL_BACKENDS,
  resolveExecutionProvider,

  // Shared test inputs
  CANCEL_LONG_TEXT_EN,
  CANCEL_LONG_TEXT_ES
}
