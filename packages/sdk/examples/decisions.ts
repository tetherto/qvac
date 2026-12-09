import { loadModel, decide, getLoadedModelInfo, unloadModel, close } from '@qvac/sdk'

// A GGUF with upstream decision metadata (laya, openjev, lev, kev, clef, ...).
// Fabric-format Laya files (`general.architecture` laya) do not load.
const modelSrc = process.argv[2]
if (!modelSrc) {
  console.error('Usage: decisions.ts <decision model GGUF path or URL>')
  process.exit(1)
}

let modelId: string | undefined
try {
  console.error('▸ Loading decision model')
  modelId = await loadModel({
    modelSrc,
    modelType: 'llamacpp-decision',
    modelConfig: { device: 'cpu' }
  })
  const { decision } = await getLoadedModelInfo({ modelId })
  console.error('▸ Capabilities', decision)
  const result = await decide({
    modelId,
    state: 'My payment failed twice and I was charged both times. Please refund the duplicate.',
    questions: {
      department: {
        type: 'choice',
        instructions: 'Which team should handle this ticket?',
        criteria: { billing: 'Payments and refunds', technical: 'Bugs and outages' }
      },
      urgency: {
        type: 'score',
        instructions: 'How urgent is this?',
        criteria: ['not urgent', 'somewhat urgent', 'very urgent']
      },
      refund: { type: 'noul', instructions: 'Does the customer ask for a refund?' }
    }
  })
  console.log(JSON.stringify(result, null, 2))
} catch (error) {
  console.error('✖', error)
  process.exitCode = 1
} finally {
  if (modelId) await unloadModel({ modelId })
  await close()
}
