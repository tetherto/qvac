import type { Duplex } from 'bare-stream'
import { startWorker } from '@/worker/start'
import { llmPlugin } from '@qvac/inference/llamacpp-completion/plugin'
import { decisionPlugin } from '@qvac/inference/llamacpp-decision/plugin'
import { rerankPlugin } from '@qvac/inference/llamacpp-rerank/plugin'
import { imageEmbeddingPlugin } from '@qvac/inference/ggml-image-embedding/plugin'
import { stereoDepthPlugin } from '@qvac/inference/ggml-stereo-depth/plugin'
import { objectPosePlugin } from '@qvac/inference/ggml-object-pose/plugin'
import { instanceSegmentationPlugin } from '@qvac/inference/ggml-instance-segmentation/plugin'
import { embeddingsPlugin } from '@qvac/inference/llamacpp-embedding/plugin'
import { whisperPlugin } from '@qvac/inference/whispercpp-transcription/plugin'
import { bciPlugin } from '@qvac/inference/bci-whispercpp-transcription/plugin'
import { mossTranscribePlugin } from '@qvac/inference/moss-transcribe/plugin'
import { parakeetPlugin } from '@qvac/inference/parakeet-transcription/plugin'
import { conversationPlugin } from '@qvac/inference/ggml-conversation/plugin'
import { nmtPlugin } from '@qvac/inference/nmtcpp-translation/plugin'
import { ttsPlugin } from '@qvac/inference/tts-ggml/plugin'
import { ocrPlugin } from '@qvac/inference/ggml-ocr/plugin'
import { diffusionPlugin } from '@qvac/inference/sdcpp-generation/plugin'
import { audioGenPlugin } from '@qvac/inference/audiogen-ggml/plugin'
import { vlaPlugin } from '@qvac/inference/ggml-vla/plugin'
import { classificationPlugin } from '@qvac/inference/ggml-classification/plugin'

export default function start({ ipc }: { ipc: Duplex }, ready: () => void) {
  return startWorker(ipc, ready, {
    plugins: [
      llmPlugin,
      embeddingsPlugin,
      imageEmbeddingPlugin,
      stereoDepthPlugin,
      objectPosePlugin,
      instanceSegmentationPlugin,
      decisionPlugin,
      rerankPlugin,
      whisperPlugin,
      bciPlugin,
      parakeetPlugin,
      conversationPlugin,
      mossTranscribePlugin,
      nmtPlugin,
      ttsPlugin,
      ocrPlugin,
      diffusionPlugin,
      audioGenPlugin,
      vlaPlugin,
      classificationPlugin
    ]
  })
}
