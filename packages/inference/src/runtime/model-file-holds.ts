import type { ModelFilesHold } from '@/utils/cache/model-links'

// The in-use marks on each loaded model's files, released once the model leaves memory.
const holds = new Map<string, ModelFilesHold[]>()

/** Keep a loaded model's marks. A model that already has them keeps its own. */
export function attachModelFileHolds(modelId: string, taken: ModelFilesHold[]): void {
  if (holds.has(modelId)) {
    for (const hold of taken) hold.release()
    return
  }
  holds.set(modelId, taken)
}

/** Release a model's marks. */
export function releaseModelFileHolds(modelId: string): void {
  const taken = holds.get(modelId) ?? []
  holds.delete(modelId)
  for (const hold of taken) hold.release()
}
