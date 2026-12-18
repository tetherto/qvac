// Same as packages/llm-llamacpp/browser/infer-base.js. Change both together.
'use strict'

module.exports = {
  QvacResponse: require('@qvac/infer-base/src/QvacResponse'),
  createJobHandler: require('@qvac/infer-base/src/utils/createJobHandler'),
  exclusiveRunQueue: require('@qvac/infer-base/src/utils/exclusiveRunQueue')
}
