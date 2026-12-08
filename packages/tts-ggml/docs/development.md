# Development

This page covers building the addon from source, testing and fuzzing,
validating MOSS on desktop GPUs, benchmarks, and troubleshooting.

## Build from source

Prerequisites: `clang` with C++20 support, CMake ≥ 3.25,
[vcpkg](https://vcpkg.io/) (set `VCPKG_ROOT`), `bare-make`.

```bash
npm install
npx bare-make generate      # configures + fetches the tts-cpp port
npx bare-make build
npx bare-make install       # copies the .bare into prebuilds/<triple>/
npm run link:platform       # stages node_modules/@qvac/tts-ggml-<host>
```

A source build becomes loadable once `npm run link:platform` wraps it as the
host's platform package; see [Source builds](installation.md#source-builds).

Speech engines are compiled into each addon from the checksum-pinned `engines/speech` tree of [`qvac-fabric-llm.cpp`](https://github.com/tetherto/qvac-fabric-llm.cpp) declared in
[`speech-source.json`](../../../cmake/qvac-addon/speech-source.json), using only
the headers shipped by `@qvac/fabric`. No speech or ggml vcpkg port is built.

The addon links the shared `@qvac/fabric` runtime instead of its own ggml;
see [The shared `@qvac/fabric` runtime](gpu-and-backends.md#the-shared-qvacfabric-runtime).

## Testing

The C++ tests run through the CI contract's `cpp:build` and `cpp:tests` targets,
with the shared vcpkg cache and two build workers. The deterministic C++ tier
remains a required gate. See [the package CI contract](../../../docs/ci/workflow-standard.md)
for cache warming and resource settings.

```bash
npm run test:unit               # mocked binding; fast
npm run test:integration        # spins up the real engine; needs models
npm run test:integration:smoke  # Supertonic suite only; the darwin-x64 CI leg runs this
npm run test                    # both
```

Integration tests scan a few candidate `models/` directories for the
required GGUFs (see `test/utils/downloadModel.js`) and skip cleanly when
files are absent.  They cover, across the engines:

* batch synthesis with full RuntimeStats,
* sentence-level streaming (`runStream` / `run({ streamOutput: true })`
  / `runStreaming` over async iterators),
* native sub-sentence chunk streaming via `streamChunkTokens`,
* sequential-run / fresh-instance / reload-stability behaviour,
* strict GPU-backend assertion via `response.stats.backendDevice` +
  `backendId` (set `NO_GPU=true` to skip on CPU-only runners,
  `QVAC_TTS_GPU_SMOKE_RELAX=1` to downgrade the strict gate to a
  warning),
* multilingual Chatterbox sweep (es/fr/de/pt) via `chatterbox-mtl.test.js`,
  whose Chinese case needs the Cangjie5_TC table. The model manifest stages
  the pinned table for `test:integration` and `test:mobile`; mobile
  preparation bundles it into the test app, so neither path downloads it at
  test time, and a missing table fails the case,
* on macOS, WER tests pass synthesized audio through Whisper in the local
  ASR addon.

For a workspace install, run `pnpm exec nx run @qvac/tts-ggml:test:integration`
from the repository root. The desktop test and benchmark targets prepare
local ASR when they run quality checks. Desktop CI stages ASR from its prebuild artifact.
TTS stages its ASR build under `packages/asr-ggml/build/tts-wer-asr` so a separate
ASR build keeps its own prebuild and platform package.

Before running the npm integration or RTF benchmark scripts directly with word
error rate checks, stage the local addon from the repository root. Use the same
workspace install and native build prerequisites as the Nx targets.

```bash
pnpm exec nx run @qvac/fabric:link:platform
pnpm exec node packages/tts-ggml/ci/build-workspace-asr.mjs --stage
```

On CPU the suite keeps to brief inference: single short syntheses, plus
Supertonic's sub-second multi-sentence checks and a few capped CPU-backend
checks (Audio8's 16-frame runs, the LavaSR denoiser composition). Tests that
synthesize more (several runs or loads, longer text, WER) run on the GPU and
are skipped when `NO_GPU=true`. So are the CosyVoice3, Chatterbox MTL and
Parler f16/large tests, where one CPU synthesis already takes about a minute;
the CPU smokes in `gpu-smoke.test.js` still run everywhere. The multi-run
Parler tests need Metal, so off Apple they are skipped too.

The MOSS, MOSS-Speech, MOSS-SoundEffect and Pocket integration tests do not
download their models. Set `QVAC_TEST_MOSS_MODEL_DIR`,
`QVAC_TEST_MOSS_SPEECH_MODEL_DIR` (the model and its codec),
`QVAC_TEST_MOSS_SFX_MODEL_DIR` (plus `QVAC_TEST_MOSS_SFX_GGUF` for the fit
test) and `QVAC_POCKET_MODEL_DIR`; without them those tests are reported as
skipped. A lane that stages one of these engines lists it in
`QVAC_TTS_GGML_REQUIRED_FIXTURES` (comma-separated: `moss`, `moss-speech`,
`moss-sfx`, `pocket`). A listed fixture whose variable is unset then fails the
run with a `<name> fixture is provisioned` test, so the lane cannot pass
without exercising the engine. No PR lane stages these models yet.

The C++ job runs the suite through `ci/cpp-run.sh`, which sets the variable of
every real-model test whose fixture the job stages: `ci/cpp-models.sh` converts Chatterbox and
Supertonic, and the `cpp:tests` entries of `test/integration/models.manifest.json`
bring Parler, CosyVoice3, Audio8, the LavaSR denoiser and MOSS-SoundEffect from
the registry. `scripts/check-cpp-skips.js` then fails the job on any skipped
test that `ci/cpp-allowed-skips.json` does not list with its reason. The
MOSS-TTS and MOSS-Speech cases (about 20 GB and 11 GB of GGUFs) and the Vulkan
Audio8 case are listed there. Locally, set `QVAC_TEST_MOSS_BACKBONE_GGUF` and
`QVAC_TEST_MOSS_DECODER_GGUF` for the MOSS synthesis cases, or
`QVAC_TEST_MOSS_SPEECH_GGUF` and `QVAC_TEST_MOSS_SPEECH_CODEC_GGUF` for a
spoken turn; `ci/cpp-run.sh` lists the rest.

`npm run check:generated` rebuilds the generated wrapper files from `src/`
and fails when the committed ones differ. It runs npm without a shell, so it
works on Windows. If the build fails, it puts the previous files back and
removes any output the failed build emitted for a source file that had none.

Mobile test preparation (`ci/prepare-mobile.mjs`) fails when
`integration.auto.cjs` is stale or when a runner is in no shard and not listed
in `test-groups.json` `excluded` with a reason. The mobile-bundle check fails on
a literal `require` of a desktop-only package reachable from a mobile entry.

To stress-test long inputs, set `INPUT_SENTENCES=medium` (or `long`)
and re-run the integration suite — `addon.test.js` reads the env var to
pick its sentence corpus from `test/data/sentences-{medium,long}.js`.

### Fuzzing

The JS-adapter config string parsers have a [Google FuzzTest][fuzztest]
target, `tts-config-parse-fuzz`. Fuzzing is Linux-only: it needs clang with
libFuzzer and AddressSanitizer, plus the [build-from-source](#build-from-source)
prerequisites. The target does not link tts-cpp, so it runs with full ASan and
LeakSanitizer.

```bash
npm run fuzz                     # bounded run of every FUZZ_TEST, as Linux CI does
npm run fuzz:continuous          # coverage-guided, one FUZZ_TEST at a time
npm run fuzz:continuous -- TtsConfigParseFuzz.ParseFloatNeverCrashes --fuzz_for=30m
```

Flags other than `--continuous` and `--build-dir` go to the fuzz binary. See
[`docs/architecture/ADDON-FUZZING.md`](../../../docs/architecture/ADDON-FUZZING.md)
for the fuzzing design, the vcpkg-supplied FuzzTest stack, and how to add a
target.

[fuzztest]: https://github.com/google/fuzztest

## MOSS GPU validation

This procedure validates MOSS, MOSS-TTSD and MOSS-Speech on desktop CUDA and
Vulkan hosts.

The combined desktop CUDA/Vulkan speech changes in
[Vulkan #308](https://github.com/tetherto/qvac-fabric-speech.cpp/pull/308),
including [CUDA #321](https://github.com/tetherto/qvac-fabric-speech.cpp/pull/321),
merged to native master at `84b02694001cfea863167776dbc185474a816656`.
The exact native dependency versions are declared in [vcpkg.json](../vcpkg.json),
and the registry configuration is declared in
[vcpkg-configuration.json](../vcpkg-configuration.json). The earlier native `f4d4c257`
passed ten smaller-model CUDA/Vulkan cases; those results do not establish GPU
validation of the final native revision or the packaged addon. Rebuild the addon
before running its GPU tests. Native desktop results also do not establish
Android support or speech-quality signoff.

From `packages/tts-ggml`, resolve the checked-in manifest without building or
downloading models (with `VCPKG_ROOT` set):

```sh
vcpkg install --dry-run --triplet x64-linux --x-feature=cuda --x-feature=vulkan
```

On a macOS host without a Linux cross-compiler, prefix that dry-run command
with `VCPKG_FEATURE_FLAGS=-compilertracking` to check registry resolution only.
For a bounded native build on a suitably provisioned Linux GPU host:

```sh
CMAKE_BUILD_PARALLEL_LEVEL=2 VCPKG_MAX_CONCURRENCY=2 npm run build
```

The normal PR workflow requires approval of the `fork-ci` environment for
external forks. Obtain that approval through the existing gate; a manual
workflow dispatch is not a substitute for fork approval.

On a desktop with those prerequisites, stage the TTS and TTSD backbones,
codec decoder/encoder and the bundled `test/reference-audio/jfk.wav`, plus
the Speech model/codec. Set
`QVAC_TEST_MOSS_MODEL_DIR` and `QVAC_TEST_MOSS_SPEECH_MODEL_DIR` to their
respective directories. Run each available backend in a fresh process:

```sh
QVAC_TEST_MOSS_FULL_GPU=true TTS_CPP_GPU_BACKEND=cuda npx --no-install brittle-bare test/integration/moss.test.js test/integration/moss-speech.test.js
QVAC_TEST_MOSS_FULL_GPU=true TTS_CPP_GPU_BACKEND=vulkan npx --no-install brittle-bare test/integration/moss.test.js test/integration/moss-speech.test.js
```

The tests check the exact pinned backend, `backendDevice` and
`gpuUnsupported` for TTS batch/streaming/cloning, TTSD dialogue, and Speech
text/audio replies. CPU control cases still require CPU even with a GPU pin.
`QVAC_TEST_MOSS_FULL_GPU=true` fails before model loading unless both model
directories, the TTS/TTSD/Speech backbones, all three codec GGUFs, and the
reference WAV exist. It also requires an explicit backend pin (case-insensitive),
rejects `NO_GPU=true` and mobile CPU-only cases, and checks that every required
case completes. Run both files together without test filters: a successful full
run has 12 passing tests, including the two completion checks, and no skips.
Preflight only checks asset presence; actual model loading and inference must
also pass. These commands cover TTS, TTSD and Speech, not MOSS-SoundEffect (SFX).

Without strict mode, developer behavior is unchanged: an unpinned run accepts
the normal GPU cascade, missing model directories skip tests, and missing
encoder/TTSD assets omit cloning/dialogue cases. Such runs are not full GPU
validation. `npm run test:node` covers backend selection and strict validation
failures without loading models. Do not load these multi-GB models on
memory-constrained hosts.

## Benchmarks

RTF, streaming-latency and optional speech-quality benchmarks
(`npm run test:benchmark:rtf`, `test:benchmark:streaming` and
`test:benchmark:rtf:matrix`) are documented in
[RTF benchmarks](../benchmarks/RTF-BENCHMARKS.md).

## Troubleshooting

**`t3 model not found` / `supertonic model not found`** — the paths in
`files` are wrong or the GGUFs weren't generated.  Run
`npm run setup-models` (creates the Python venv and converts the
upstream checkpoints into the four / five expected GGUF files).

**`VoiceEncoder forward failed`** when passing `referenceAudio`** —
the reference wav is likely < 5 s of clean speech.  Make it longer
(10–15 s gives the best similarity).

**Slower-than-expected RTF on darwin** — set `config: { useGPU: true }`
(the default is now CPU; see [Constructor](configuration.md#constructor-options)
+ [Backends & GPU acceleration](gpu-and-backends.md#backend-selection)) and
confirm the installed Fabric runtime provides Metal.  Also confirm
your reference wav's mel was baked (`Using C++ VoiceEncoder` /
`C++ S3TokenizerV2` messages in the log) — if voice conditioning
falls back to CPU, a chunk of the first-call overhead is visible in
RTF.

**Slow-but-otherwise-fine RTF on Android** — set `config: { useGPU:
true }` (the default is CPU; see
[Backends & GPU acceleration](gpu-and-backends.md#backend-selection)) and confirm
your device's GPU is on `tts-cpp`'s per-vendor allowlist.  Both Chatterbox
and Supertonic run on the GPU on Adreno, Xclipse, and Mali (Adreno uses
OpenCL; Xclipse and Mali use Vulkan).
