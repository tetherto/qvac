import { getAppLogger } from '@/logging/index'
import type { Tool } from '@/schemas/tools'
import { getMcpToolsWithHandlers, type McpClientInput } from '@/utils/mcp-adapter'
import {
  resolveToolOwners,
  validateTools,
  type HandlersByTool,
  type ToolHandlerMap,
  type ToolInput
} from '@/utils/tool-helpers'

const logger = getAppLogger()

// Resolves a request's `tools` and `mcp` into the tools to send and their handlers.
export async function resolveRequestTools(params: {
  tools?: Tool[] | ToolInput[] | undefined
  mcp?: McpClientInput[] | undefined
}): Promise<{ tools: Tool[]; handlers: ToolHandlerMap }> {
  const local = validateTools(params.tools ?? [])
  const mcp = await getMcpToolsWithHandlers(params.mcp ?? [], local.tools)

  const registered: HandlersByTool = new Map([...mcp.handlers, ...local.handlers])
  const { tools, handlers, shadowed } = resolveToolOwners(
    [...mcp.tools, ...local.tools],
    registered
  )
  for (const { name } of shadowed) {
    logger.warn(`Ignoring deferred tool "${name}": another tool already has that name`)
  }
  return { tools, handlers }
}
