import {
  loadModel,
  estimateObjectPose,
  ModelType,
  PLUGIN_OBJECT_POSE,
  type ObjectPose,
  type ObjectPoseConfig,
  type ObjectPoseStats
} from '../src/index'

const config: ObjectPoseConfig = { backend: 'CPU', threads: 4 }
void loadModel({
  modelType: ModelType.ggmlObjectPose,
  modelSrc: '/models/cleanpose-real275-f16.gguf',
  modelConfig: config
})
void loadModel({
  modelSrc: { src: '/models/cleanpose-real275-f16.gguf', engine: ModelType.ggmlObjectPose },
  modelConfig: config
})
const depth = { points: new Float32Array(3072), pixels: new Int32Array(1024), category: 0 }
const call = estimateObjectPose({ modelId: 'm', image: new Uint8Array(150528), ...depth })
const requestId: string = call.requestId
void requestId
void call.then((pose: ObjectPose) => {
  const rotation: Float32Array = pose.rotation
  const stats: ObjectPoseStats | undefined = pose.stats
  void rotation
  void stats
})
void estimateObjectPose({
  modelId: 'm',
  rgb: new Float32Array(150528),
  bankIndices: new Int32Array(12),
  ...depth
})
const plugin: '@qvac/sdk/ggml-object-pose/plugin' = PLUGIN_OBJECT_POSE
void plugin
// @ts-expect-error CleanPose weights must have an explicit source.
void loadModel({ modelType: ModelType.ggmlObjectPose })
// @ts-expect-error The crop goes in as either image or rgb, not both.
void estimateObjectPose({
  modelId: 'm',
  image: new Uint8Array(150528),
  rgb: new Float32Array(150528),
  ...depth
})
// @ts-expect-error The crop is required.
void estimateObjectPose({ modelId: 'm', ...depth })
// @ts-expect-error The packed crop is bytes, not floats.
void estimateObjectPose({ modelId: 'm', image: new Float32Array(150528), ...depth })
