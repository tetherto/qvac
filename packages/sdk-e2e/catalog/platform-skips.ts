import type { SkipInfo, TestDefinition } from '@qvac/test-suite'

/**
 * Which platforms a definition does not apply to, as data.
 *
 * Two rules matching one definition merge into one `skip`, never a list: a reader that met a list
 * would read `skip.platforms` as undefined and silently stop skipping.
 */
type Rule = {
  /** Test ids this applies to: a prefix pattern or an explicit list. */
  match: RegExp | string[]
  skip: SkipInfo
  /**
   * The skip belongs to the client its labels name, not to the device, so the legs that share
   * that device (`SAME_DEVICE`) do not inherit it.
   */
  client?: true
}

const RULES: Rule[] = [
  {
    match: /^instance-segmentation-/,
    skip: {
      reason: 'The JS executor checks the typed boxes and packed masks returned by segmentImage.',
      platforms: ['desktop-python', 'desktop-kotlin', 'kotlin-android', 'swift-macos', 'swift-ios']
    },
    client: true
  },
  {
    match: ['instance-segmentation-default-backend'],
    skip: {
      reason: 'The desktop GPU runners check automatic selection with a second RTMDet load.',
      platforms: ['mobile', 'electron', 'snap']
    }
  },
  {
    match: /^image-embedding-/,
    skip: {
      reason:
        'MegaLoc inference uses a shared JS executor; Python and Kotlin runners do not implement it.',
      platforms: ['desktop-python', 'kotlin-android', 'desktop-kotlin']
    }
  },
  {
    match:
      /^translation-(indictrans|bergamot)-.+-(long-text|short-text|question|numbers|special-chars|empty-text|batch-multiple|batch-array|cache-reload)$/,
    skip: {
      reason:
        'Input variants exercise the NMT engine, not the client or its packaging: the Python, Kotlin desktop, Electron and Snap legs keep the basic, streaming, stats, batch and pivot cases, and the JS desktop legs run the rest.',
      platforms: ['desktop-python', 'desktop-kotlin', 'electron', 'snap']
    }
  },
  {
    match: /^tts-moss-/,
    skip: {
      reason:
        'MOSS-SoundEffect and MOSS-Speech require desktop GPU memory, and their 13.5 GiB model set is checked on the JS desktop legs; the Python client has no MOSS step bindings.',
      platforms: ['mobile', 'desktop-python', 'desktop-kotlin']
    }
  },
  {
    match: /^tts-qwen3-tts-/,
    skip: {
      reason:
        'Qwen3-TTS loads on a desktop GPU, and its 1.5 GiB talker and projector pair is checked on the JS desktop legs: the SDK wiring is the same for every client.',
      platforms: ['mobile', 'desktop-python', 'desktop-kotlin']
    }
  },
  // ── every leg but Snap ───────────────────────────────────────────────────
  {
    match: /^snap-storage-/,
    skip: {
      reason: 'Snap storage tests require the strict-confined Snap consumer',
      platforms: ['desktop', 'desktop-python', 'desktop-kotlin', 'electron', 'mobile']
    }
  },

  // ── the packaged Electron app, Snap included ─────────────────────────────
  {
    match: /^(diffusion-|session-diffusion-|addon-logging-diffusion$)/,
    skip: {
      reason:
        'The packaged Electron pass, Snap included, skips diffusion: image generation takes too long for it',
      platforms: ['electron', 'snap']
    }
  },
  {
    match: /^world-/,
    skip: {
      reason:
        'ABot-World needs a dedicated GPU and a 13.3 GB model set, beyond the packaged Electron pass and Snap',
      platforms: ['electron', 'snap']
    }
  },
  {
    match: /^audio-(gen|edit|understand)-/,
    skip: {
      reason:
        'AudioGen e2e is desktop-only: the ACE-Step stack is four GGUFs, too heavy for the packaged pass',
      platforms: ['electron', 'snap']
    }
  },
  {
    match: /^finetune-/,
    skip: {
      reason:
        'The packaged Electron pass, Snap included, skips finetune: training takes too long for it',
      platforms: ['electron', 'snap']
    }
  },
  {
    match: /^no-lingering-bare-/,
    skip: {
      reason:
        'Spawns standalone Bare workers outside the packaged app lifecycle, on Electron and Snap alike',
      platforms: ['electron', 'snap']
    }
  },
  {
    match: /^worker-restart-/,
    skip: {
      reason:
        'Asserts on Bare worker processes outside the packaged app lifecycle, on Electron and Snap alike',
      platforms: ['electron', 'snap']
    }
  },
  {
    match: [
      'kv-cache-seed-ignored-once-cached',
      'kv-cache-seed-without-named-key',
      'kv-cache-seed-missing-source',
      'kv-cache-seed-different-system-prompt'
    ],
    skip: {
      reason: 'Step-based with no hand-written body: the React Native runner has no step bindings',
      platforms: ['mobile-ios', 'mobile-android']
    },
    client: true
  },
  {
    match: /^vla-/,
    skip: {
      reason:
        'The packaged Electron pass, Snap included, skips VLA: model execution takes too long for it',
      platforms: ['electron', 'snap']
    }
  },
  {
    match: /^tts-moss-/,
    skip: {
      reason:
        'The packaged Electron pass, Snap included, skips MOSS: its 13.5 GiB model set is desktop-only',
      platforms: ['electron', 'snap']
    }
  },
  {
    match: /^tts-qwen3-tts-/,
    skip: {
      reason:
        'The packaged Electron pass, Snap included, skips Qwen3-TTS: it loads on a desktop GPU only',
      platforms: ['electron', 'snap']
    }
  },
  {
    match: ['tools-simple-function-gemma4'],
    skip: {
      reason:
        'The packaged Electron pass, Snap included, skips the Gemma4 tool dialect: its 3.22 GiB model is desktop-only',
      platforms: ['electron', 'snap']
    }
  },
  {
    match: ['tools-simple-function-pythonic'],
    skip: {
      reason:
        'The pythonic tool dialect is checked once per client (Linux JS, Python, Kotlin desktop): the parse does not depend on the OS or the packaging',
      platforms: ['electron', 'snap']
    }
  },

  // ── mobile, both OSes ────────────────────────────────────────────────────
  {
    match: /^http-(?:sharded|archive)-embed-/,
    skip: { reason: 'HTTP test disabled on mobile (OOM)', platforms: ['mobile'] }
  },
  {
    match: /^finetune-/,
    skip: { reason: 'Finetune tests disabled on mobile', platforms: ['mobile'] }
  },
  {
    match: /^world-/,
    skip: {
      reason:
        'ABot-World disabled on mobile: a walk session needs a dedicated GPU with GBs of free VRAM, and world operations have no delegated route',
      platforms: ['mobile']
    }
  },
  {
    match: /^deferred-tools-(?!prompt-cost$|load-then-call$)/,
    skip: {
      reason:
        'Deferred tools: only the smoke cases run on mobile (no tools-qwen35 resource, model reloads too slow)',
      platforms: ['mobile']
    }
  },
  {
    match: ['kv-cache-warm-tool-choice-required'],
    skip: {
      reason: 'The forced tool call reasons past the Device Farm test timeout',
      platforms: ['mobile']
    }
  },
  {
    match: /^seeding-/,
    skip: {
      reason:
        'Seeding runs on desktop and server runtimes only, and these are defined only as steps, which the JS mobile consumer does not run',
      platforms: ['mobile-ios', 'mobile-android']
    }
  },
  {
    match: /^seeding-/,
    skip: {
      reason:
        'The JS clients bind the seeding calls; the Python, Kotlin and Swift runners have no step bindings for them yet',
      platforms: ['desktop-python', 'desktop-kotlin', 'kotlin-android', 'swift-macos', 'swift-ios']
    },
    client: true
  },
  {
    match: /^checksum-/,
    skip: {
      reason:
        'Defined only as steps, which the JS mobile consumer does not run. The desktop and the other clients cover them',
      platforms: ['mobile-ios', 'mobile-android']
    },
    client: true
  },
  {
    match: ['kv-cache-shared-prefix-default-isolated', 'kv-cache-shared-prefix-opt-in'],
    skip: {
      reason:
        'Defined only as steps, which the JS mobile consumer does not run. The desktop and the other clients cover them',
      platforms: ['mobile-ios', 'mobile-android']
    },
    client: true
  },
  {
    match: /^tools-(?!simple-function$|no-function-match$)/,
    skip: { reason: 'Tools test disabled on mobile', platforms: ['mobile'] }
  },
  {
    match: /^shared-runtime-/,
    skip: {
      reason:
        'A runtime on iOS or Android refuses session tokens: only the app that owns it can reach it',
      platforms: ['mobile', 'kotlin-android']
    }
  },
  {
    match: /^(diffusion-|session-diffusion-|addon-logging-diffusion$)/,
    skip: {
      reason: 'Diffusion cold-load is too heavy for Device Farm devices (OOM, 3+GB)',
      platforms: ['mobile']
    }
  },
  {
    match: /^audio-(gen|edit|understand)-/,
    skip: {
      reason: 'ACE-Step AudioGen loads four large GGUFs and is covered by desktop e2e',
      platforms: ['mobile']
    }
  },
  {
    match: /^vla-pi05-/,
    skip: {
      reason:
        'π₀.₅ q_aggressive GGUF (3.9 GB) exceeds the iOS jetsam ~3 GB per-process limit (OOM) and is deferred on Android Device Farm until a CDN-fronted mirror exists; SmolVLA covers mobile VLA, desktop covers pi05',
      platforms: ['mobile']
    }
  },
  {
    match: /^translation-bergamot-.+-cache-reload$/,
    skip: {
      reason:
        'Server-side Bare code path, identical across platforms — desktop coverage is source of truth',
      platforms: ['mobile']
    }
  },
  {
    match: /^bci-/,
    skip: {
      reason: 'BCI addon tests are disabled on mobile until mobile support is enabled',
      platforms: ['mobile']
    }
  },
  {
    match: /^parakeet-indic-conformer-/,
    skip: {
      reason:
        'Indic Conformer e2e does not run on mobile: the parakeet-indic-conformer resource is not defined there',
      platforms: ['mobile']
    }
  },
  {
    match: /^vla-groot-/,
    skip: {
      reason: 'GR00T e2e is desktop-only; the vla-groot resource is not defined on mobile',
      platforms: ['mobile']
    }
  },
  {
    match: /^(ocr-doctr-|model-load-ocr-doctr$)/,
    skip: {
      reason:
        'DocTR OCR e2e does not run on mobile: the pipeline/detector auto-derivation under test (QVAC-22514) is server-side Bare code identical across platforms, and the doctr resource is not defined there',
      platforms: ['mobile']
    }
  },
  {
    match: [
      'tts-cosyvoice3-emotion-conditioning',
      'tts-cosyvoice3-streaming',
      'tts-cosyvoice3-native-streaming',
      'tts-cosyvoice3-sentence-streaming',
      'tts-cosyvoice3-duplex-streaming'
    ],
    skip: {
      reason:
        'Redundant CosyVoice3 e2e coverage overlapping other TTS tests, and slow on Device Farm; only tts-cosyvoice3-default and tts-cosyvoice3-invalid-emotion are kept on mobile',
      platforms: ['mobile']
    }
  },
  {
    match: [
      'tts-parler-emotion-conditioning',
      'tts-parler-default-description',
      'tts-parler-streaming',
      'tts-parler-sentence-streaming',
      'tts-parler-duplex-streaming'
    ],
    skip: {
      reason:
        'Parler Mini (English) is left off mobile; tts-parler-indic-multilingual covers Parler there',
      platforms: ['mobile', 'kotlin-android']
    }
  },

  // ── the RPC server ───────────────────────────────────────────────────────
  {
    match: /^rpc-server-(?!device-map)/,
    skip: {
      reason:
        'The strict-confined Snap has no libibverbs.so.1, so startRpcServer refuses before any of these reaches the SDK',
      platforms: ['snap']
    }
  },

  // ── the OCR GPU-selection check ──────────────────────────────────────────
  {
    match: /^ocr-main-gpu-/,
    skip: {
      reason:
        'The plugin strips main-gpu on single-GPU devices, and the ocr-main-gpu resource is desktop, Electron and Snap only',
      platforms: ['mobile', 'desktop-python', 'desktop-kotlin']
    }
  },

  // ── model fit ────────────────────────────────────────────────────────────
  // The assessment needs no load and runs everywhere; the probe reads a resident model.
  {
    match: /^model-fit-(?:probe-)?(?:audiogen|diffusion(?:-esrgan)?|upscaler)$/,
    skip: {
      reason:
        'Neither set runs in the packaged Electron pass or Snap -- both are far beyond it -- so neither the load-time probe nor the fit assessment is checked there',
      platforms: ['electron', 'snap']
    }
  },
  {
    match: /^model-fit-probe-(?:audiogen|diffusion(?:-esrgan)?|upscaler)$/,
    skip: {
      reason:
        'Reading the load-time fit check needs a resident model, and both sets are too heavy to load on Device Farm devices; the assessment needs no load and still runs',
      platforms: ['mobile']
    }
  },
  {
    match: ['model-fit-probe-bci'],
    skip: {
      reason:
        'BCI is disabled on mobile until mobile support is enabled; the assessment needs no load and still runs',
      platforms: ['mobile']
    }
  },

  // ── Apple only: the leg has to be able to run Core ML ────────────────────
  {
    match: /^parakeet-transcribepsy-coreml-/,
    skip: {
      reason:
        'The TranscribePsy Core ML distribution loads only where its Neural Engine bundles can be staged: macOS and iOS',
      platforms: [
        'desktop-linux',
        'desktop-windows',
        'desktop-python',
        'desktop-kotlin',
        'electron-linux',
        'electron-windows',
        'snap',
        'mobile-android'
      ]
    }
  },
  {
    match: ['model-fit-diffusion-flux2-coreml'],
    skip: {
      reason:
        'The FLUX.2 Core ML sidecars load only on macOS and iOS, where the fitter sizes them from their registry listings',
      platforms: [
        'desktop-linux',
        'desktop-windows',
        'desktop-python',
        'desktop-kotlin',
        'electron',
        'snap',
        'mobile-android'
      ]
    }
  },
  {
    match: /^parakeet-transcribepsy2-coreml-/,
    skip: {
      reason:
        'TranscribePsy 2 runs on Core ML only where its Neural Engine bundles can be staged: macOS and iOS',
      platforms: [
        'desktop-linux',
        'desktop-windows',
        'desktop-python',
        'desktop-kotlin',
        'electron-linux',
        'electron-windows',
        'snap',
        'mobile-android'
      ]
    }
  },
  {
    match: /^parakeet-transcribepsy-eu-coreml-/,
    skip: {
      reason:
        'Full TranscribePsy EU runs its encoder on Core ML only where its shared-weight bundle can be staged and loaded: macOS and iOS',
      platforms: [
        'desktop-linux',
        'desktop-windows',
        'desktop-python',
        'desktop-kotlin',
        'electron-linux',
        'electron-windows',
        'snap',
        'mobile-android'
      ]
    }
  },
  {
    match: ['parakeet-unified-coreml-ios'],
    skip: {
      reason:
        'The Core ML sidecar cache check is an iOS device check: it asserts the bundle landed in the app cache',
      platforms: [
        'desktop',
        'desktop-python',
        'desktop-kotlin',
        'electron',
        'snap',
        'mobile-android'
      ]
    }
  },
  {
    match: ['tts-audio8-coreml'],
    skip: {
      reason: 'Core ML runs on macOS and iOS only',
      platforms: [
        'desktop-linux',
        'desktop-windows',
        'desktop-python',
        'desktop-kotlin',
        'electron-linux',
        'electron-windows',
        'snap',
        'mobile-android'
      ]
    }
  },

  // ── the Python client ────────────────────────────────────────────────────
  // Skipped because the claim belongs to the JS client rather than to the SDK: the same
  // test id on Python would be asserting something else. This is not the place to record
  // a body that is merely still to be written -- that one reports `incomplete`, which is
  // the number the release matrix exists to shrink.
  {
    match: /^(no-lingering-bare-|worker-restart-)/,
    skip: {
      reason:
        "Asserts on the Bare worker processes the JS client spawns, by reading this process's own child table. The Python client spawns its own worker with its own lifecycle, so a body here would be testing a different thing under the same name; the JS leg is where this claim lives",
      platforms: ['desktop-python']
    }
  },
  {
    match: /^worker-crash-/,
    skip: {
      reason:
        "Ends the worker process the JS client spawned and asserts that the JS client's next call starts another. After a crash the Python client keeps raising WorkerCrashedError until the app connects again, which its own unit tests cover, so a body here would be testing a different thing under the same name",
      platforms: ['desktop-python']
    }
  },
  {
    match: ['error-invalid-response-type', 'error-structured-error-code'],
    skip: {
      reason:
        "Reads the JS package's exported error-code tables, which are a property of one client's module surface rather than of the shared contract. The equivalent claim for Python is covered by its own unit tests",
      platforms: ['desktop-python']
    }
  },
  {
    match: ['model-load-llm-cache-checkpoints-out-of-range-rejected'],
    skip: {
      reason:
        "Asserts 50010, the code the JS client gives a modelConfig it rejects before sending. The Python client sends the config as is, and the worker's range check rejects it with an RPC error that carries no code, so the claim belongs to the JS client",
      platforms: ['desktop-python']
    }
  },
  {
    match: /^rpc-server-device-map/,
    skip: {
      reason:
        "Exercises getRpcDeviceMap, a pure JS helper in the SDK's module surface with no RPC behind it. The Python SDK exposes the RPC server methods, not this helper",
      platforms: ['desktop-python']
    }
  },
  {
    match: /^rpc-server-(?!device-map)/,
    skip: {
      reason:
        'The worker the Python wheel ships bundles no RPC server provider, so startRpcServer has nothing to start',
      platforms: ['desktop-python']
    }
  },

  // ── the Kotlin client ────────────────────────────────────────────────────
  // As for Python: skip only claims that belong to the JS client. Both Kotlin legs run the same
  // client, so each of these names both.
  {
    match: ['model-load-llm-legacy-no-mmap-rejected'],
    skip: {
      reason:
        "Asserts 50010, the code the JS client's strict load schema gives a modelConfig with the removed no_mmap key before sending. The Kotlin client sends the config as is and the worker drops the unknown key, so the claim belongs to the JS client",
      platforms: ['kotlin-android', 'desktop-kotlin']
    }
  },
  {
    match: ['model-load-missing-type-string-src'],
    skip: {
      reason:
        "Asserts the JS client's runtime refusal of a load with no modelType. The Kotlin SDK takes the model type as a required parameter, so the same call does not compile",
      platforms: ['kotlin-android', 'desktop-kotlin']
    }
  },
  {
    match: [
      'tts-parler-invalid-emotion',
      'tts-cosyvoice3-invalid-emotion',
      'system-resources-invalid-input',
      'transcribe-stream-events-invalid'
    ],
    skip: {
      reason:
        "Asserts the message the JS client's request schema gives before sending. The Kotlin SDK's typed requests cannot hold an unknown emotion or a non-boolean sample, and admit a negative endOfTurnSilenceMs that the worker rejects later on the session, with a message that names no field",
      platforms: ['kotlin-android', 'desktop-kotlin']
    }
  },
  {
    match: /^plugin-(echo-|invoke-unknown-handler$)/,
    skip: {
      reason:
        'The echo plugin is a JS module the JS consumers register in their worker config; the Python and Kotlin legs run the worker their package ships, which bundles only the built-in plugins',
      platforms: ['desktop-python', 'kotlin-android', 'desktop-kotlin']
    }
  },
  {
    match: /^(no-lingering-bare-|worker-restart-)/,
    skip: {
      reason:
        "Asserts on the Bare worker processes the JS client spawns, by reading this process's own child table. The Kotlin desktop client runs its worker in-process as a BareKit worklet, so there is no child process to check",
      platforms: ['desktop-kotlin']
    }
  },
  {
    match: /^worker-crash-/,
    skip: {
      reason:
        'The Kotlin desktop and Swift macOS clients run the worker in-process as a Bare Kit worklet, so ending the worker ends the consumer',
      platforms: ['desktop-kotlin', 'swift-macos']
    }
  },
  {
    match: ['worker-crash-native-fault'],
    skip: {
      reason:
        'Windows cannot send a process SIGSEGV; worker-crash-memory-kill covers a worker that ends without warning there',
      platforms: ['desktop-windows', 'electron-windows']
    }
  },
  {
    match: /^qvac-rag-.*-bare$/,
    skip: {
      reason:
        'Runs @qvac/rag in the rag-e2e-plugin worker fixture, which the JS consumers register in their worker config; the Python and Kotlin legs run the worker their package ships, which bundles only the built-in plugins, and the mobile consumer has no step interpreter',
      platforms: ['desktop-python', 'kotlin-android', 'desktop-kotlin', 'mobile']
    }
  },
  {
    match: /^qvac-rag-.*-node$/,
    skip: {
      reason:
        'Runs @qvac/rag in the JS consumer process through the ragLocal binding, which only the desktop and Electron consumers have',
      platforms: ['desktop-python', 'kotlin-android', 'desktop-kotlin', 'mobile']
    }
  },

  // ── the Swift client ─────────────────────────────────────────────────────
  // As for Python and Kotlin: skip only claims that belong to the JS client.
  {
    match: ['model-load-llm-legacy-no-mmap-rejected'],
    skip: {
      reason:
        "Asserts 50010, the code the JS client's strict load schema gives a modelConfig with the removed no_mmap key before sending. The Swift client sends the config as is and the worker drops the unknown key, so the claim belongs to the JS client",
      platforms: ['swift-macos', 'swift-ios']
    }
  },
  {
    match: [
      'tts-parler-invalid-emotion',
      'tts-cosyvoice3-invalid-emotion',
      'system-resources-invalid-input',
      'transcribe-stream-events-invalid'
    ],
    skip: {
      reason:
        "Asserts the message the JS client's request schema gives before sending. The Swift client sends an unknown emotion, a non-boolean sample or a negative endOfTurnSilenceMs as is, and the worker rejects it later or with a message that names no field",
      platforms: ['swift-macos', 'swift-ios']
    }
  },

  // ── every leg but the JS desktop ─────────────────────────────────────────
  {
    match: /^native-packaging-/,
    skip: {
      reason:
        'Runs the build-time commands of @qvac/sdk/commands on the worker bundle the JS desktop consumer builds in its checkout, and bundles a second worker beside it. The packaged Electron app and the Snap hold no bundler, a phone app cannot run the Node commands, and the Python, Kotlin and Swift clients start the worker their own package ships',
      platforms: [
        'electron',
        'snap',
        'mobile',
        'desktop-python',
        'desktop-kotlin',
        'kotlin-android',
        'swift-macos',
        'swift-ios'
      ]
    }
  },

  // ── one desktop OS only ──────────────────────────────────────────────────
  {
    match: /^world-/,
    skip: {
      reason:
        'ABot-World runs on the Linux JS leg and the Python leg only: its 12.7 GiB model set is not worth pulling on every JS desktop OS',
      platforms: ['desktop-macos', 'desktop-windows']
    }
  },
  {
    match: /^diffusion-moss-/,
    skip: {
      reason:
        'MOSS-Image runs on the Linux JS leg only: its 15 GiB model set is not worth pulling on every desktop leg',
      platforms: ['desktop-macos', 'desktop-windows', 'desktop-python']
    }
  },
  {
    match: ['tools-simple-function-gemma4'],
    skip: {
      reason:
        'The Gemma4 tool dialect is checked on the Linux JS leg and the Python leg only: the parse does not depend on the OS, and its model is 3.22 GiB',
      platforms: ['desktop-macos', 'desktop-windows']
    }
  },
  {
    match: ['tools-simple-function-pythonic'],
    skip: {
      reason:
        'The pythonic tool dialect is checked once per client (Linux JS, Python, Kotlin desktop): the parse does not depend on the OS',
      platforms: ['desktop-macos', 'desktop-windows']
    }
  },

  {
    match: /^tts-moss-sfx-/,
    skip: {
      reason:
        'MOSS-SoundEffect runs on the Linux GPU leg only: its 3.25 GiB model has no smaller build',
      platforms: ['desktop-macos', 'desktop-windows']
    }
  },

  // ── one mobile OS only ───────────────────────────────────────────────────
  {
    match: ['parakeet-stream-eou', 'parakeet-stream-iterator-throw'],
    skip: {
      reason: 'Parakeet streaming EOU/iterator recovery is flaky on Android',
      platforms: ['mobile-android']
    }
  },
  {
    // The whole family: the app was jetsammed at 1892 MB, and evicting the model did not bring
    // the footprint down, so listing ids individually only moved where the leg died.
    match: /^(ocr-|addon-logging-ocr$)/,
    skip: { reason: 'OCR disabled on iOS (ONNX/CoreML OOM)', platforms: ['mobile-ios'] }
  },
  {
    // ocr-large-image peaks near 7 GB (a lower canvasSize does not lower it), and a 12 GB
    // Device Farm phone kills the app; the rest of the run then fails with it.
    match: /^(ocr-|addon-logging-ocr$)/,
    skip: {
      reason:
        'OCR disabled on Android: ocr-large-image peaks near 7 GB and 12 GB phones kill the app',
      platforms: ['mobile-android']
    }
  }
]

/**
 * Legs that run on another leg's devices (same phones, memory and Device Farm budget) and inherit
 * its device skips. A skip that belongs to one client, not the device, goes under that client's
 * label, and a rule on the device leg's own label marks it `client`.
 */
const SAME_DEVICE: Record<string, string> = {
  'kotlin-android': 'mobile-android',
  'swift-macos': 'desktop-macos',
  'swift-ios': 'mobile-ios'
}

const CLIENT_REASONS = new Set(RULES.filter((rule) => rule.client).map((rule) => rule.skip.reason))

const OPERATING_SYSTEMS = new Set(['macos', 'linux', 'windows', 'ios', 'android'])

/** The consumer's matching rule (`ConsumerBase.getTestSkipReason`): exact, or coarse over the OS. */
function applies(entry: string, platform: string): boolean {
  if (entry === platform) return true
  const segments = platform.split('-')
  const entrySegments = entry.split('-')
  if (entrySegments.length >= segments.length) return false
  if (!entrySegments.every((segment, index) => segment === segments[index])) return false
  return segments.slice(entrySegments.length).every((segment) => OPERATING_SYSTEMS.has(segment))
}

/** Extend every device skip to the legs that share the device. */
function applySameDevice(test: TestDefinition): void {
  const skip = test.skip
  // An unconditional skip already covers every leg.
  if (!skip?.platforms?.length) return
  const platforms = new Set(skip.platforms)
  const groups = (skip.reasons ?? []).map((group) => ({
    ...group,
    platforms: [...group.platforms]
  }))
  const deviceGroups = groups.filter((group) => !CLIENT_REASONS.has(group.reason))
  const deviceEntries = skip.reasons
    ? deviceGroups.flatMap((group) => group.platforms)
    : skip.platforms
  // A leg may already be listed by its own rule while a device reason group still lacks it.
  let changed = false
  for (const [leg, device] of Object.entries(SAME_DEVICE)) {
    if (!deviceEntries.some((entry) => applies(entry, device))) continue
    if (!platforms.has(leg)) {
      platforms.add(leg)
      changed = true
    }
    for (const group of deviceGroups) {
      if (
        group.platforms.some((entry) => applies(entry, device)) &&
        !group.platforms.includes(leg)
      ) {
        group.platforms.push(leg)
        changed = true
      }
    }
  }
  if (!changed) return
  test.skip = { ...skip, platforms: [...platforms], ...(skip.reasons ? { reasons: groups } : {}) }
}

/** Attach the platform policy to the catalog. */
export function applyPlatformSkips(tests: TestDefinition[]): void {
  applyRules(tests)
  for (const test of tests) applySameDevice(test)
}

function applyRules(tests: TestDefinition[]): void {
  for (const test of tests) {
    const matched = RULES.filter((rule) =>
      Array.isArray(rule.match) ? rule.match.includes(test.testId) : rule.match.test(test.testId)
    )
    if (matched.length === 0) continue

    const existing = test.skip
    const platforms = new Set<string>(existing?.platforms ?? [])
    const reasons: string[] = []
    // The joined `reason` is what the producer logs; `groups` lets each consumer report only the
    // reasons for its own platform instead of every leg's.
    const groups: NonNullable<SkipInfo['reasons']> = []
    // Prefixed with its own platforms, like the rules below: a merged reason that names the
    // platforms for every clause but one reads as if that clause applied everywhere.
    if (existing?.reason && existing.platforms?.length) {
      reasons.push(`${existing.platforms.join(', ')}: ${existing.reason}`)
      groups.push(
        ...(existing.reasons ?? [{ platforms: existing.platforms, reason: existing.reason }])
      )
    }

    for (const rule of matched) {
      const rulePlatforms = rule.skip.platforms ?? []
      for (const platform of rulePlatforms) platforms.add(platform)
      const group = rulePlatforms.join(', ')
      reasons.push(group ? `${group}: ${rule.skip.reason}` : rule.skip.reason)
      if (rulePlatforms.length) groups.push({ platforms: rulePlatforms, reason: rule.skip.reason })
    }

    // An unconditional skip already in place stays unconditional -- the producer drops it before
    // any leg, and narrowing it to a platform list would quietly start running it everywhere else.
    if (existing && !existing.platforms?.length) continue

    test.skip = {
      ...(existing ?? {}),
      reason: reasons.join(' | '),
      platforms: [...platforms],
      reasons: groups
    }
  }
}
