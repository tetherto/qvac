import native from '../binding.cjs'

export const nativeBackend = {
  name: 'onnxruntime-cpu',
  addonPackage: 'qvac-tts-piper',
  maxPhonemeIds: 4096,
  configShape: () => ({}),
  open(modelPath, options) {
    if (
      options.speakerId ||
      (options.threads ?? 2) !== 2 ||
      (options.interOpThreads ?? 1) !== 1 ||
      (options.graphOptimization ?? 'all') !== 'all' ||
      options.memoryArena === false ||
      options.memoryPattern === false
    ) {
      throw new Error(
        'This provider supports a single speaker, two intra-op threads, one inter-op thread and the default CPU allocator'
      )
    }
    return native.load(modelPath)
  },
  inputs: () => null, // The C API validates the graph before load resolves.
  run: (handle, ids, scales, { requestId }) => native.synthesize(handle, requestId, ids, ...scales),
  cancel: (handle, requestId) => native.cancel(handle, requestId),
  close: (handle) => native.unload(handle),
  describe: () => ({ providers: ['CPUExecutionProvider'] })
}
