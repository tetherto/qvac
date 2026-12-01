import type {
  AudioEditClientParams,
  AudioGenClientParams,
  AudioGenConfig,
  BciConfig,
  DecisionConfig,
  DiffusionClientParams,
  QvacConfig,
  RerankConfig,
  TtsMossLoadConfig,
  TtsParlerLoadConfig,
  VideoClientParams
} from '@qvac/inference/surface'

// Each public request and config type takes its deprecated keys for one
// release, so code written against the previous names still compiles.

const diffusion: DiffusionClientParams = { modelId: 'm', prompt: 'p', cfg_scale: 7 }

const video: VideoClientParams = { modelId: 'm', prompt: 'p', mode: 'txt2vid', video_frames: 17 }

const audioGen: AudioGenClientParams = { modelId: 'm', caption: 'c', keyscale: 'C minor' }

const audioEdit: AudioEditClientParams = {
  modelId: 'm',
  sourceAudio: '/tmp/song.wav',
  operations: [{ type: 'repaint', caption: 'solo', start: 1, end: 2 }],
  timesignature: '4/4'
}

const decision: Partial<DecisionConfig> = { gpu_layers: 10 }
const rerank: Partial<RerankConfig> = { flash_attn: 'off' }
const bci: Partial<BciConfig> = { bciConfig: { day_idx: 1 } }
const audioGenConfig: Partial<AudioGenConfig> = { useGPU: true }
const parler: Partial<TtsParlerLoadConfig> = { useGPU: true }
const moss: Partial<TtsMossLoadConfig> = { useGPU: false }

const config: QvacConfig = {
  deviceDefaults: [
    {
      name: 'Pixel',
      match: { platform: 'android' },
      defaults: { llm: { gpu_layers: 0, 'flash-attn': 'off' } }
    }
  ]
}

// @ts-expect-error a key that never existed is still rejected
const misspelled: DiffusionClientParams = { modelId: 'm', prompt: 'p', cfgscale: 7 }

export {
  diffusion,
  video,
  audioGen,
  audioEdit,
  decision,
  rerank,
  bci,
  audioGenConfig,
  parler,
  moss,
  config,
  misspelled
}
