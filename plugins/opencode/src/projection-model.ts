import * as catalog from '@qvac/ai-sdk-provider/models'

const MULTIMODAL = '_MULTIMODAL'
const PROJECTION = 'MMPROJ_'
// Smallest full-precision file first.
const PREFERRED_SUFFIXES = ['F16', 'BF16', 'Q8_0']

const CATALOG_NAMES: ReadonlySet<string> = new Set(catalog.allModels.map((model) => model.name))

// Models that load another model's projection file, so the names share no stem.
const SHARED_PROJECTIONS: Readonly<Record<string, string>> = {
  TERNARY_BONSAI_2_5_27B_MULTIMODAL: 'MMPROJ_TERNARY_BONSAI_2_27B_MULTIMODAL_Q8_0'
}

// A deprecated constant keeps its old name and loads the same file as a current one.
function currentName(constant: string): string {
  const exported = (catalog as Record<string, unknown>)[constant] as { src?: unknown } | undefined
  if (typeof exported?.src !== 'string') return constant
  return catalog.allModels.find((model) => model.src === exported.src)?.name ?? constant
}

// Projection models are named after the chat model they belong to:
// `QWEN3_5_9B_MULTIMODAL_Q4_K_M` pairs with `MMPROJ_QWEN3_5_9B_MULTIMODAL_F16`.
// A variant has its own (`..._MULTIMODAL_FLASH_Q4_K_M` pairs with
// `MMPROJ_..._MULTIMODAL_FLASH_Q8_0`), so the longest shared name wins.
export function findProjectionModel(
  constant: string,
  names: ReadonlySet<string> = CATALOG_NAMES
): string | undefined {
  const model = currentName(constant)
  const end = model.indexOf(MULTIMODAL)
  if (end === -1 || model.startsWith(PROJECTION)) return undefined
  const head = model.slice(0, end + MULTIMODAL.length)
  const tokens = model
    .slice(head.length)
    .split('_')
    .filter((token) => token !== '')
  const stems: string[] = []
  for (let kept = Math.max(tokens.length - 1, 0); kept >= 0; kept--) {
    stems.push(`${PROJECTION}${[head, ...tokens.slice(0, kept)].join('_')}_`)
  }
  // A catalog that tells two same-named models apart by a trailing number
  // (`..._Q4_K_M_1`) numbers the projection model of each the same way.
  const copy = /_(\d+)$/.exec(model)?.[1]
  const endings = copy === undefined ? [''] : [`_${copy}`, '']
  for (const ending of endings) {
    for (const stem of stems) {
      for (const suffix of PREFERRED_SUFFIXES) {
        if (names.has(stem + suffix + ending)) return stem + suffix + ending
      }
    }
  }
  // Some projection models ship in a single other quantization.
  for (const stem of stems) {
    const match = [...names].filter((name) => name.startsWith(stem)).sort()[0]
    if (match !== undefined) return match
  }
  const shared = SHARED_PROJECTIONS[head]
  return shared !== undefined && names.has(shared) ? shared : undefined
}
