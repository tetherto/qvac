import GGMLBert from './index.js'
import addon from './addon.js'

const { BertInterface, mapAddonEvent } = addon
const { assessFit, validateModelPath, Reranker, RerankInterface, mapRerankEvent } = GGMLBert

export default GGMLBert
export {
  assessFit,
  BertInterface,
  GGMLBert,
  mapAddonEvent,
  mapRerankEvent,
  validateModelPath,
  RerankInterface,
  Reranker
}
