import type { Tool } from '@qvac/inference/surface'
import type { JsonSchema } from '@qvac/inference/surface'
import type { McpClientInput, McpClient } from '@qvac/inference/surface'
import type { HandlersByTool, ToolHandler } from '@/utils/tool-helpers'
import { mapValues } from '@/utils/object'

export type { McpClient, McpClientInput } from '@qvac/inference/surface'

type ListedTools = Awaited<ReturnType<McpClient['listTools']>>['tools']

export type McpToolsResult = {
  tools: Tool[]
  handlers: HandlersByTool
}

const VALID_TYPES = ['string', 'number', 'integer', 'boolean', 'object', 'array', 'null'] as const

type ValidType = (typeof VALID_TYPES)[number]
type ToolParameter = Tool['parameters']['properties'][string]

function isValidType(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0 && value.every(isValidType)
  return typeof value === 'string' && VALID_TYPES.includes(value as ValidType)
}

function convertMcpToolToTool(mcpTool: {
  name: string
  description?: string | undefined
  inputSchema: JsonSchema | Record<string, unknown>
}): Tool {
  // `$defs` and other top-level keywords stay, so a nested `$ref` still resolves.
  const { $schema: _schema, title: _title, ...inputSchema } = mcpTool.inputSchema as JsonSchema
  const properties = inputSchema.properties ?? {}
  const required = inputSchema.required ?? []

  // Only an unrecognised `type` is replaced; a missing one is left alone because
  // `anyOf`/`oneOf` properties carry their types in the branches.
  const convertedProperties = mapValues(properties, (prop): ToolParameter => {
    const { type } = prop as { type?: unknown }
    return type === undefined || isValidType(type)
      ? (prop as ToolParameter)
      : { ...(prop as ToolParameter), type: 'string' }
  })

  return {
    type: 'function',
    name: mcpTool.name,
    description: mcpTool.description ?? '',
    parameters: {
      ...inputSchema,
      type: 'object',
      properties: convertedProperties,
      required: required.length > 0 ? required : undefined
    }
  }
}

function createMcpToolHandler(client: McpClient, toolName: string): ToolHandler {
  return async (args: Record<string, unknown>) => {
    return client.callTool({ name: toolName, arguments: args })
  }
}

const DEFAULT_SERVER_LABEL = 'MCP server'

type ResourceToolNames = { list: string; read: string }

// Names the engine treats as one: its tool grammar folds them together.
function foldName(name: string): string {
  return name.replace(/[^A-Za-z0-9-]+/g, '-')
}

// Names one client's resource tools, and reserves them in `taken`. With several
// resource servers each pair carries its client's `group`, or its position.
function nameResourceTools(
  taken: Set<string>,
  several: boolean,
  group: string | undefined,
  position: number
): ResourceToolNames {
  const slug = (group ?? '').replace(/[^A-Za-z0-9-]+/g, '_').replace(/^_+|_+$/g, '')
  const prefix = several && slug ? `${slug}_` : ''
  let suffix = several && !slug ? `_${position}` : ''
  let next = suffix ? position + 1 : position

  for (;;) {
    const names = {
      list: `${prefix}list_resources${suffix}`,
      read: `${prefix}read_resource${suffix}`
    }
    const folded = [foldName(names.list), foldName(names.read)]
    if (!folded.some((name) => taken.has(name))) {
      for (const name of folded) taken.add(name)
      return names
    }
    suffix = `_${next++}`
  }
}

function createResourceTools(
  client: McpClient,
  names: ResourceToolNames,
  server: string
): { tool: Tool; handler: ToolHandler }[] {
  const entries: { tool: Tool; handler: ToolHandler }[] = [
    {
      tool: {
        type: 'function',
        name: names.list,
        description: `List available resources from ${server}`,
        parameters: {
          type: 'object',
          properties: {}
        }
      },
      handler: async () => {
        if (!client.listResources) {
          return { resources: [] }
        }
        const result = await client.listResources()
        return {
          type: 'text',
          text: JSON.stringify(result.resources, null, 2)
        }
      }
    }
  ]

  if (client.readResource) {
    entries.push({
      tool: {
        type: 'function',
        name: names.read,
        description:
          server === DEFAULT_SERVER_LABEL
            ? 'Read content of a specific resource by URI'
            : `Read content of a specific resource by URI from ${server}`,
        parameters: {
          type: 'object',
          properties: {
            uri: {
              type: 'string',
              description: 'The URI of the resource to read'
            }
          },
          required: ['uri']
        }
      },
      handler: async (args) => {
        if (!client.readResource) {
          return { error: 'readResource not available' }
        }
        const result = await client.readResource({
          uri: args['uri'] as string
        })
        return result.contents[0]
      }
    })
  }

  return entries
}

// The official MCP client defines `listResources` whatever its server supports,
// so the capabilities the server declared decide when the client has them.
async function offersResources({ client, includeResources }: McpClientInput): Promise<boolean> {
  if (includeResources === false || !client.listResources) return false
  const { getServerCapabilities } = client as {
    getServerCapabilities?: () => unknown
  }
  // Awaited for clients proxied over IPC, where every method returns a promise.
  const capabilities = (await getServerCapabilities?.call(client)) as
    { resources?: unknown } | undefined
  return !capabilities || Boolean(capabilities.resources)
}

// `otherTools` are the request's own tools, whose names resource tools avoid too.
export async function getMcpToolsWithHandlers(
  clients: McpClientInput[],
  otherTools: readonly Tool[] = []
): Promise<McpToolsResult> {
  const allTools: Tool[] = []
  const handlers: HandlersByTool = new Map()

  // Every server is listed first: resource tool names must avoid all of them.
  const listings: { input: McpClientInput; mcpTools: ListedTools; resources: boolean }[] = []
  for (const input of clients) {
    const { tools: mcpTools } = await input.client.listTools()
    listings.push({ input, mcpTools, resources: await offersResources(input) })
  }
  const taken = new Set(
    [...otherTools, ...listings.flatMap(({ mcpTools }) => mcpTools)].map(({ name }) =>
      foldName(name)
    )
  )
  const several = listings.filter(({ resources }) => resources).length > 1

  for (const [index, { input, mcpTools, resources }] of listings.entries()) {
    const { client, deferLoading, group } = input
    const entries = mcpTools.map((mcpTool) => ({
      tool: convertMcpToolToTool(mcpTool),
      handler: createMcpToolHandler(client, mcpTool.name)
    }))

    if (resources) {
      const position = index + 1
      const names = nameResourceTools(taken, several, group, position)
      const server = several
        ? `${DEFAULT_SERVER_LABEL} ${group ? `"${group}"` : position}`
        : DEFAULT_SERVER_LABEL
      entries.push(...createResourceTools(client, names, server))
    }

    for (const { tool, handler } of entries) {
      const registered: Tool =
        deferLoading === true
          ? { ...tool, deferLoading: true, ...(group !== undefined && { group }) }
          : tool
      allTools.push(registered)
      handlers.set(registered, handler)
    }
  }

  return { tools: allTools, handlers }
}

export async function getMcpTools(
  clients: McpClientInput[],
  otherTools: readonly Tool[] = []
): Promise<Tool[]> {
  const { tools } = await getMcpToolsWithHandlers(clients, otherTools)
  return tools
}
