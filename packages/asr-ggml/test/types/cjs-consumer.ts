import ASRGgml = require('@qvac/asr-ggml')

const options: ASRGgml.ASRGgmlOptions = {
  files: { model: '/models/model.bin' },
  config: { engine: 'whisper' }
}
const constructor: typeof ASRGgml = ASRGgml
const backend: ASRGgml.BackendInfo = {
  backendDevice: 'CPU',
  backendId: ASRGgml.BackendId.CPU,
  backendName: 'CPU',
  backendDescription: 'CPU',
  encoderBackend: 'CPU',
  encoderOnCoreml: false
}

const cohereOptions: ASRGgml.CohereOptions = {
  decoder: '/models/decoder.gguf',
  encoder: '/models/encoder.gguf',
  tokenizer: '/models/tokenizer.json',
  audio: '/audio/sample.wav',
  mode: 'clean'
}
const transcribeCohere: (options: ASRGgml.CohereOptions) => Promise<ASRGgml.CohereChunk[]> =
  ASRGgml.transcribeCohere

void [options, constructor, backend, cohereOptions, transcribeCohere]
