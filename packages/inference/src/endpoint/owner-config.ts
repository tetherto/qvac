import { type QvacConfig, type RuntimeContext } from '@/schemas/index'
import type RPC from 'bare-rpc'
import { setConfig, setRuntimeContext } from '@/runtime/state'
import { initialize } from '@/runtime/lifecycle'

// Internal config initialization (bypasses schema)
type InitConfigMessage = {
  type: '__init_config'
  config?: QvacConfig
  runtimeContext?: RuntimeContext
  homeDir?: string
}

export function isInitConfigMessage(data: unknown): data is InitConfigMessage {
  return (
    typeof data === 'object' && data !== null && 'type' in data && data.type === '__init_config'
  )
}

export function handleInitConfig(req: RPC.IncomingRequest, data: InitConfigMessage) {
  try {
    initialize({ homeDir: data.homeDir })
    if (data.config) {
      setConfig(data.config)
    }
    if (data.runtimeContext) {
      setRuntimeContext(data.runtimeContext)
    }
    req.reply(JSON.stringify({ success: true }), 'utf-8')
  } catch (error) {
    req.reply(
      JSON.stringify({
        success: false,
        error: error instanceof Error ? error.message : String(error)
      }),
      'utf-8'
    )
  }
}
