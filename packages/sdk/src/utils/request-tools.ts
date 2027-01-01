import type { Tool, ToolSearchSource } from '@qvac/inference/surface'
import { getClientLogger } from '@/logging'
import { getMcpToolsWithHandlers, type McpClientInput } from '@/utils/mcp-adapter'
import {
  resolveToolOwners,
  validateTools,
  type HandlersByTool,
  type ToolHandlerMap,
  type ToolInput
} from '@/utils/tool-helpers'

const logger = getClientLogger()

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

/**
 * Resolve completion params into a source `executeToolSearch` can search,
 * listing MCP tools first as `completion()` does. Needed only when the params
 * carry `mcp`; resolve once per conversation and reuse the result.
 */
// Resolved here, not in the engine, so the names match what this SDK's `completion()` sends.
export async function resolveToolSearchSource(params: ToolSearchSource): Promise<ToolSearchSource> {
  const { tools: local } = validateTools([...(params.tools ?? [])] as Tool[] | ToolInput[])
  const { tools: mcp } = await getMcpToolsWithHandlers([...(params.mcp ?? [])], local)
  return { tools: [...mcp, ...local], toolSearch: params.toolSearch }
}
