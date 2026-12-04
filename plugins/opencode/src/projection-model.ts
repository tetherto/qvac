import { allModels } from '@qvac/ai-sdk-provider/models'

const MULTIMODAL = '_MULTIMODAL'
// Smallest full-precision file first.
const PREFERRED_SUFFIXES = ['F16', 'BF16', 'Q8_0']

// Projection models are named after the chat model they belong to:
// `QWEN3_5_9B_MULTIMODAL_Q4_K_M` pairs with `MMPROJ_QWEN3_5_9B_MULTIMODAL_F16`.
export function findProjectionModel(constant: string): string | undefined {
  const end = constant.indexOf(MULTIMODAL)
  if (end === -1 || constant.startsWith('MMPROJ_')) return undefined
  const base = `MMPROJ_${constant.slice(0, end + MULTIMODAL.length)}_`
  const names = new Set<string>(allModels.map((model) => model.name))
  for (const suffix of PREFERRED_SUFFIXES) {
    if (names.has(base + suffix)) return base + suffix
  }
  // Some projection models ship in a single other quantization.
  return [...names].filter((name) => name.startsWith(base)).sort()[0]
}
