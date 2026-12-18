/**
 * TranscribePsy transcription from an audio file.
 *
 * Usage:
 *   npx tsx examples/asr/parakeet-transcribepsy-filesystem.ts <audio-file> [--eu [--language en|other|auto] | --psy2 | --psy2-0.6b] [--coreml] [--window-sec <seconds>]
 *
 * TranscribePsy-250M-EU-sub is a 254M Parakeet-TDT distilled for Dutch,
 * English, French, German, Italian, Polish, Portuguese and Spanish; the engine
 * detects the language, so there is nothing to set. The default constant
 * (`PARAKEET_TRANSCRIBEPSY_250M_Q8_0`) runs on ggml everywhere. On
 * macOS and iOS, `--coreml` loads the Core ML distribution instead
 * (`PARAKEET_TRANSCRIBEPSY_250M_COREML_Q8_0`): the SDK downloads its
 * encoder and decoder bundles with the GGUF, and both stages run on the Neural
 * Engine. Anywhere else that constant is refused at load time.
 *
 * `--eu` loads the full 25-language TranscribePsy-250M-EU instead
 * (`PARAKEET_TRANSCRIBEPSY_250M_EU_Q8_0`): one GGUF with its CAFE language
 * adapters and gate embedded, ggml on every platform. On macOS 15 and iOS 18
 * or later the SDK also stages its shared-weight Core ML encoder and its
 * decoder from the registry, with no flag to pass, and the script reports which
 * stages ran there.
 * `--language` picks its route: `en` for the English trunk, `other` for the
 * non-English adapters, or `auto` (the default) to let the gate decide from
 * the first seconds of the recording.
 *
 * `--psy2` loads TranscribePsy2-250M-EU-sub (`PARAKEET_TRANSCRIBEPSY2_250M_Q8_0`),
 * the second generation of EU-sub: the same eight languages and size, with a
 * lower word error rate. `--psy2-0.6b` loads TranscribePsy2-0.6B at Q5_0
 * (`PARAKEET_TRANSCRIBEPSY2_0_6B_Q5_0`), which covers the 25 languages of
 * Parakeet TDT 0.6B v3. Neither has a language to set. Both run on ggml
 * everywhere, and on macOS and iOS the SDK also stages their encoder and
 * decoder Core ML bundles from the registry, so the script reports which
 * stages ran on the Neural Engine.
 *
 * Long recordings are encoded in overlapping windows, so memory stays flat
 * however long the file is. Without `--window-sec` the engine uses the 60 s
 * windows with 25 % overlap the model recommends; an explicit window is sent
 * as encoder frames (12.5 per second) with a quarter of it as context, which
 * is how a phone with little memory can trade speed for a smaller footprint.
 */
import {
  loadModel,
  unloadModel,
  transcribe,
  PARAKEET_TRANSCRIBEPSY_250M_Q8_0,
  PARAKEET_TRANSCRIBEPSY_250M_COREML_Q8_0,
  PARAKEET_TRANSCRIBEPSY_250M_EU_Q8_0,
  PARAKEET_TRANSCRIBEPSY2_250M_Q8_0,
  PARAKEET_TRANSCRIBEPSY2_0_6B_Q5_0
} from '@qvac/sdk'

const ENCODER_FRAMES_PER_SECOND = 12.5
const RECOMMENDED_OVERLAP = 0.25
const EU_LANGUAGES = ['en', 'other', 'auto'] as const
type EuLanguage = (typeof EU_LANGUAGES)[number]

const USAGE =
  'Usage: npx tsx examples/asr/parakeet-transcribepsy-filesystem.ts <audio-file> ' +
  '[--eu [--language en|other|auto] | --psy2 | --psy2-0.6b] [--coreml] [--window-sec <seconds>]'

const args = process.argv.slice(2)
const valueFlags = new Set(['--window-sec', '--language'])
const audioFilePath = args.find(
  (arg, index) => !arg.startsWith('--') && !valueFlags.has(args[index - 1] ?? '')
)
const useCoreml = args.includes('--coreml')
const useEu = args.includes('--eu')
const usePsy2 = args.includes('--psy2')
const usePsy2Large = args.includes('--psy2-0.6b')
const windowIndex = args.indexOf('--window-sec')
const windowSeconds = windowIndex === -1 ? undefined : Number(args[windowIndex + 1])
const languageIndex = args.indexOf('--language')
const language = languageIndex === -1 ? undefined : args[languageIndex + 1]

function isEuLanguage(value: string | undefined): value is EuLanguage {
  return (EU_LANGUAGES as readonly string[]).includes(value ?? '')
}

if (
  !audioFilePath ||
  (windowSeconds !== undefined && !(windowSeconds > 0)) ||
  // One model at a time, and `--coreml` names the first EU-sub's distribution.
  [useEu, usePsy2, usePsy2Large].filter(Boolean).length > 1 ||
  ((useEu || usePsy2 || usePsy2Large) && useCoreml) ||
  // `--language` needs a value, and only the full EU model has a route to pick.
  (languageIndex !== -1 && (!useEu || !isEuLanguage(language)))
) {
  console.error(USAGE)
  process.exit(1)
}

// An explicit window becomes the engine's frame counts; the overlap is shared
// half and half with each neighbouring window.
const longForm =
  windowSeconds === undefined
    ? {}
    : {
        longFormWindowFrames: Math.round(windowSeconds * ENCODER_FRAMES_PER_SECOND),
        longFormContextFrames: Math.round(
          (windowSeconds * ENCODER_FRAMES_PER_SECOND * RECOMMENDED_OVERLAP) / 2
        )
      }

// The EU route only means something to the full model; EU-sub has no gate.
const route = useEu && language !== undefined ? { language } : {}

const modelSrc = useEu
  ? PARAKEET_TRANSCRIBEPSY_250M_EU_Q8_0
  : usePsy2
    ? PARAKEET_TRANSCRIBEPSY2_250M_Q8_0
    : usePsy2Large
      ? PARAKEET_TRANSCRIBEPSY2_0_6B_Q5_0
      : useCoreml
        ? PARAKEET_TRANSCRIBEPSY_250M_COREML_Q8_0
        : PARAKEET_TRANSCRIBEPSY_250M_Q8_0

const variant = useEu
  ? `EU, 25 languages, route ${language ?? 'auto'}`
  : usePsy2
    ? 'TranscribePsy 2, EU-sub'
    : usePsy2Large
      ? 'TranscribePsy 2, 0.6B, 25 languages'
      : useCoreml
        ? 'EU-sub, Core ML distribution'
        : 'EU-sub, ggml'

try {
  console.log(`▸ Loading TranscribePsy (${variant})...`)
  const modelId = await loadModel({
    modelSrc,
    modelType: 'parakeet-transcription',
    modelConfig: { ...longForm, ...route },
    onProgress: (p) => {
      const mb = (n: number) => (n / 1e6).toFixed(1)
      const line = `▸ Downloading ${p.percentage.toFixed(0)}% (${mb(p.downloaded)}/${mb(p.total)} MB)`
      process.stderr.write(process.stderr.isTTY ? `\r${line}` : `${line}\n`)
      if (p.percentage >= 100) process.stderr.write('\n')
    }
  })

  console.log(
    windowSeconds === undefined
      ? '▸ Transcribing with the windows the model recommends (60 s, 25 % overlap)...'
      : `▸ Transcribing in ${windowSeconds} s windows...`
  )
  const call = transcribe({ modelId, audioChunk: audioFilePath })
  const text = await call
  const stats = await call.stats

  console.log(text)
  if (stats) {
    const reportCoreml =
      useCoreml || ((useEu || usePsy2 || usePsy2Large) && process.platform === 'darwin')
    const coreml = (value: number | undefined) => (value === 1 ? 'yes' : 'no')
    console.log(
      `▸ ${stats.audioDuration?.toFixed(1) ?? '?'} s of audio, real-time factor ${stats.realTimeFactor?.toFixed(3) ?? '?'}` +
        (reportCoreml
          ? `, Core ML encoder: ${coreml(stats.encoderUsedCoreml)}, decoder: ${coreml(stats.decoderUsedCoreml)}`
          : '')
    )
  }

  await unloadModel({ modelId })
} catch (error) {
  console.error('✖', error)
  process.exit(1)
}
