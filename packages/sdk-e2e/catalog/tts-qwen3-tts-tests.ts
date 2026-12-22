import type { TestDefinition } from '@qvac/test-suite'

// Qwen3-TTS smoke: the catalog's smallest talker and projector pair (1.7B Base Q4_K_M with
// its Q8_0 projector) clones the voice of a short reference recording and streams the
// reply. The engine only emits 24 kHz mono, so the reported rate is pinned, not ranged.
export const ttsQwen3TtsTests: TestDefinition[] = [
  {
    testId: 'tts-qwen3-tts-streaming',
    params: { text: 'The morning train has arrived.' },
    expectation: { validation: 'type', expectedType: 'array' },
    suites: ['smoke'],
    metadata: { category: 'tts', dependency: 'tts-qwen3-tts', estimatedDurationMs: 180000 },
    steps: [
      { useModel: { deps: ['tts-qwen3-tts'], as: 'model' } },
      {
        call: {
          method: 'textToSpeech',
          collect: 'pcm',
          params: { modelId: '$model', text: '$params.text', inputType: 'text', stream: true },
          as: 'run'
        }
      },
      { project: { from: '$run', path: 'pcm', as: 'pcm' } },
      { assert: { on: '$pcm', named: 'producedAudio', with: { minSamples: 1 } } },
      { project: { from: '$run', path: 'sampleRate', as: 'sampleRate' } },
      { assert: { on: '$sampleRate', named: 'valueIn', with: { values: [24000] } } }
    ]
  }
]
