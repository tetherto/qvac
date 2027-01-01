import {
  ground3D,
  loadModel,
  ModelType,
  WORLDGROUND3D_2B_HEAD_F16,
  type Ground3DQuery,
  type Ground3DResult
} from '../src/index'
import type { GgmlObjectPoseConfig } from '../src/schemas/public'

void loadModel({ modelSrc: WORLDGROUND3D_2B_HEAD_F16, modelConfig: { mode: 'grounding' } })
const modelConfig: GgmlObjectPoseConfig = {
  mode: 'grounding',
  textModelSrc: 'https://example.com/text.gguf',
  projectionModelSrc: { src: '/models/mmproj.gguf' }
}
void loadModel({ modelType: ModelType.ggmlObjectPose, modelSrc: '/models/head.gguf', modelConfig })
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
