import type { RerankConfig as NativeRerankConfig } from '@qvac/embed-llamacpp'
import { fitTargetMiB } from '@/model-fit/margin'
import type { RerankConfig } from '@/schemas/index'
import { toNativeEmbedLlamacppConfig } from '@/plugins/ops/embed-llamacpp-config'

export function transformRerankConfig(
  config: RerankConfig,
  reserveBytes?: number
): NativeRerankConfig {
  return {
    ...toNativeEmbedLlamacppConfig(config),
    device: config.device,
    ...(reserveBytes !== undefined && { 'fit-target': String(fitTargetMiB(reserveBytes)) })
  }
}
