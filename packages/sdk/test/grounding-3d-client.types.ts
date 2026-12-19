import {
  ground3D,
  loadModel,
  ModelType,
  PLUGIN_GROUNDING_3D,
  type Ground3DQuery,
  type Ground3DResult
} from '../src/index'
import type { GgmlGrounding3DConfig } from '../src/schemas/public'

const modelConfig: GgmlGrounding3DConfig = { textModelPath: 'text.gguf', mmprojPath: 'mmproj.gguf' }
void loadModel({ modelType: ModelType.ggmlGrounding3D, modelSrc: '/models/head.gguf', modelConfig })
const plugin: '@qvac/sdk/ggml-grounding-3d/plugin' = PLUGIN_GROUNDING_3D
void plugin
const query: Ground3DQuery = {
  kind: 'visual',
  units: 'pixel',
  prompts: [{ type: 'point', x: 0, y: 0 }]
}
const image = Uint8Array.of(1, 2, 3)
const call: Promise<Ground3DResult> & { requestId: string } = ground3D({
  modelId: 'm',
  image,
  query
})
void call
// @ts-expect-error Visual queries require prompts.
void ground3D({ modelId: 'm', image, query: { kind: 'visual' } })
// @ts-expect-error The client accepts bytes.
void ground3D({ modelId: 'm', image: 'AQID', query })
// @ts-expect-error Packed RGB has exactly three channels.
void ground3D({ modelId: 'm', image, query, rawRgb: { width: 1, height: 1, channels: 4 } })
