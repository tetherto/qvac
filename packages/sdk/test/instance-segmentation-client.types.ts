import {
  loadModel,
  ModelType,
  PLUGIN_INSTANCE_SEGMENTATION,
  RTMDET_INS_M_COCO_F16,
  segmentImage,
  type InstanceSegmentationConfig,
  type InstanceSegmentationResult,
  type InstanceSegmentationStats
} from '../src/index'
import type { GgmlInstanceSegmentationConfig } from '../src/schemas/public'

const config: InstanceSegmentationConfig = { backend: 'CPU', threads: 4 }
const schemaConfig: GgmlInstanceSegmentationConfig = config
void loadModel({ modelSrc: RTMDET_INS_M_COCO_F16, modelConfig: config })
void loadModel({
  modelType: ModelType.ggmlInstanceSegmentation,
  modelSrc: '/models/rtmdet-ins-m-coco-f16.gguf',
  modelConfig: schemaConfig
})

const call = segmentImage({
  modelId: 'm',
  image: new Uint8Array([1, 2, 3]),
  width: 1,
  height: 1,
  channels: 3,
  scoreThreshold: 0.5,
  maxInstances: 10
})
const requestId: string = call.requestId
void requestId
void call.then((result: InstanceSegmentationResult) => {
  const stats: InstanceSegmentationStats | undefined = result.stats
  void stats
  for (const instance of result.instances) {
    const box: Float32Array = instance.box
    const mask: Uint8Array = instance.mask
    void box
    void mask
  }
})
const plugin: '@qvac/sdk/ggml-instance-segmentation/plugin' = PLUGIN_INSTANCE_SEGMENTATION
void plugin

// @ts-expect-error RTMDet requires a model source.
void loadModel({ modelType: ModelType.ggmlInstanceSegmentation })
const classifierConfig: InstanceSegmentationConfig = {
  // @ts-expect-error Segmentation does not accept classification options.
  topK: 3
}
void classifierConfig
// @ts-expect-error The client accepts image bytes.
void segmentImage({ modelId: 'm', image: 'AQID' })
// @ts-expect-error The image is required.
void segmentImage({ modelId: 'm' })
