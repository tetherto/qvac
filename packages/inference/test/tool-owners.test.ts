import test from 'brittle'
import { z } from 'zod'
import { createBatchCompletionRun } from '@/api/batch-completion'
import { completionStreamRequestSchema, type BatchCompletionStreamRequest } from '@/schemas'
import type { McpClient, McpClientInput } from '@/schemas/mcp-adapter'
import type { Tool } from '@/schemas/tools'
import { getMcpToolsWithHandlers } from '@/utils/mcp-adapter'
import { resolveRequestTools } from '@/utils/request-tools'
import type { ToolInput } from '@/utils/tool-helpers'
import {
  executeToolSearch,
  resolveDeferredTools,
  resolveToolSearchSource
} from '@/utils/tools/defer'

function server(id: string, toolNames: string[], resources = false): McpClient {
  return {
    listTools: async () => ({
      tools: toolNames.map((name) => ({
        name,
        description: `from ${id}`,
        inputSchema: { type: 'object' }
      }))
    }),
    callTool: async () => ({ ranOn: id }),
    ...(resources && {
      listResources: async () => ({ resources: [{ uri: `test://${id}`, name: id }] }),
      readResource: async ({ uri }: { uri: string }) => ({ contents: [`${id} read ${uri}`] })
    })
  }
}

function localTool(extra: Partial<ToolInput> = {}): ToolInput {
  return {
    name: 'send',
    description: 'from local',
    parameters: z.object({}),
    handler: async () => ({ ranOn: 'local' }),
    ...extra
  }
}

// The declared tool as the worker resolves it, once a search has loaded it.
function declared(tools: Tool[], name: string): string[] {
  const history = [{ role: 'tool', content: executeToolSearch({ tools }, { query: name }, []) }]
  return (resolveDeferredTools(tools, history)?.toolsToRender ?? tools)
    .filter((tool) => tool.name === name)
    .map((tool) => tool.description)
}

const A = server('A', ['send'])
const B = server('B', ['send'])

const CLASHES: {
  title: string
  tools?: ToolInput[]
  mcp: McpClientInput[]
  owner: string
}[] = [
  {
    title: 'two deferred servers',
    mcp: [
      { client: A, deferLoading: true },
      { client: B, deferLoading: true }
    ],
    owner: 'A'
  },
  {
    title: 'a deferred server before an always-loaded one',
    mcp: [{ client: A, deferLoading: true }, { client: B }],
    owner: 'B'
  },
  {
    title: 'an always-loaded server before a deferred one',
    mcp: [{ client: A }, { client: B, deferLoading: true }],
    owner: 'A'
  },
  {
    title: 'one server listing a name twice',
    mcp: [{ client: server('A', ['send', 'send']), deferLoading: true }],
    owner: 'A'
  },
  {
    title: 'an always-loaded local tool and a deferred server',
    tools: [localTool()],
    mcp: [{ client: A, deferLoading: true }],
    owner: 'local'
  },
  {
    title: 'a deferred local tool and a deferred server',
    tools: [localTool({ deferLoading: true })],
    mcp: [{ client: A, deferLoading: true }],
    owner: 'A'
  }
]

for (const { title, tools: local, mcp, owner } of CLASHES) {
  test(`name clash, ${title}: the declared tool's handler runs`, async (t) => {
    const { tools, handlers } = await resolveRequestTools({ tools: local, mcp })
    t.alike(declared(tools, 'send'), [`from ${owner}`], 'the worker declares the owner')
    t.alike(await handlers.get('send')?.({}), { ranOn: owner }, 'the owner runs')
    t.is(tools.filter((tool) => tool.name === 'send').length, 1, 'the other tool is not sent')
  })
}

test('name clash: a declared tool without a handler does not borrow another one', async (t) => {
  const { tools, handlers } = await resolveRequestTools({
    tools: [{ name: 'send', description: 'from local', parameters: z.object({}) }],
    mcp: [{ client: A, deferLoading: true }]
  })
  t.alike(declared(tools, 'send'), ['from local'])
  t.absent(handlers.has('send'))
})

test('a server tool named tool_search is still rejected when something defers', async (t) => {
  const { tools } = await resolveRequestTools({
    mcp: [{ client: server('A', ['tool_search', 'send']), deferLoading: true }]
  })
  const parsed = completionStreamRequestSchema.safeParse({
    type: 'completionStream',
    modelId: 'model',
    history: [{ role: 'user', content: 'hi' }],
    stream: true,
    tools
  })
  t.is(parsed.success, false)
  t.ok(parsed.error?.message.includes('is reserved'))
})

test('name clash: always-loaded tools both stay, for the engine to reject', async (t) => {
  const { tools } = await resolveRequestTools({ mcp: [{ client: A }, { client: B }] })
  t.is(tools.length, 2)
})

test('name clash: batch prompts run the declared tool', async (t) => {
  let sent: BatchCompletionStreamRequest | undefined
  const run = createBatchCompletionRun(
    {
      modelId: 'model',
      prompts: [
        {
          id: 'p',
          history: [{ role: 'user', content: 'hi' }],
          tools: [localTool()],
          mcp: [{ client: A, deferLoading: true }]
        }
      ]
    },
    async function* (request) {
      sent = request
      yield {
        type: 'batchCompletionStream',
        done: true,
        ids: ['p'],
        events: [
          {
            id: 'p',
            event: { type: 'toolCall', seq: 0, call: { id: 'c', name: 'send', arguments: {} } }
          },
          { id: 'p', event: { type: 'completionDone', seq: 1 } }
        ]
      }
    }
  )
  const final = await run.byId('p').final
  t.alike(
    sent?.prompts[0]?.tools?.map((tool) => tool.description),
    ['from local']
  )
  t.alike(await final.toolCalls[0]?.invoke?.(), { ranOn: 'local' })
})

test('one resource server keeps the plain resource tool names', async (t) => {
  const { tools } = await getMcpToolsWithHandlers([
    { client: server('A', ['send'], true), group: 'github' },
    { client: server('B', ['fetch'], true), includeResources: false },
    { client: server('C', ['open']) }
  ])
  t.alike(
    tools.map(({ name, description }) => [name, description]),
    [
      ['send', 'from A'],
      ['list_resources', 'List available resources from MCP server'],
      ['read_resource', 'Read content of a specific resource by URI'],
      ['fetch', 'from B'],
      ['open', 'from C']
    ]
  )
})

test('a client whose server declares no resources gets no resource tools', async (t) => {
  function declaring(id: string, capabilities: object | undefined) {
    return { ...server(id, [], true), getServerCapabilities: () => capabilities }
  }
  const { tools } = await getMcpToolsWithHandlers([
    { client: declaring('A', { resources: {} }) },
    { client: declaring('B', Promise.resolve({ tools: {} })) }
  ])
  t.alike(
    tools.map(({ name }) => name),
    ['list_resources', 'read_resource'],
    'and does not count as a second resource server'
  )
  const undeclared = await getMcpToolsWithHandlers([{ client: declaring('C', undefined) }])
  t.is(undeclared.tools.length, 2, 'unknown capabilities fall back to the client methods')
})

const RESOURCE_NAMES: { title: string; groups: (string | undefined)[]; prefixes: string[] }[] = [
  {
    title: 'by group',
    groups: ['github', 'My Docs!'],
    prefixes: ['github_list_resources', 'My_Docs_list_resources']
  },
  {
    title: 'by position without a group',
    groups: [undefined, undefined],
    prefixes: ['list_resources_1', 'list_resources_2']
  },
  {
    title: 'by group and position when groups repeat, or differ only in punctuation',
    groups: ['git-hub', 'git-hub', 'git hub'],
    prefixes: ['git-hub_list_resources', 'git-hub_list_resources_2', 'git_hub_list_resources_3']
  },
  {
    title: 'by position when a group has no usable characters',
    groups: ['文档', 'github'],
    prefixes: ['list_resources_1', 'github_list_resources']
  }
]

for (const deferLoading of [false, true]) {
  for (const { title, groups, prefixes } of RESOURCE_NAMES) {
    test(`resource servers are named ${title} (deferLoading: ${deferLoading})`, async (t) => {
      const { tools, handlers } = await resolveRequestTools({
        mcp: groups.map((group, index) => ({
          client: server(`S${index}`, [], true),
          deferLoading,
          ...(group !== undefined && { group })
        }))
      })
      t.alike(
        tools.filter(({ name }) => name.includes('list_resources')).map(({ name }) => name),
        prefixes
      )
      for (const [index, list] of prefixes.entries()) {
        const read = list.replace('list_resources', 'read_resource')
        t.is(declared(tools, list).length, 1, `${list} can be declared`)
        t.is(declared(tools, read).length, 1, `${read} can be declared`)
        const listed = (await handlers.get(list)?.({})) as { text: string }
        t.ok(listed.text.includes(`test://S${index}`), `${list} lists its own server`)
        t.is(await handlers.get(read)?.({ uri: 'u' }), `S${index} read u`)
      }
    })
  }
}

test('resource tools step aside for a server tool of the same name', async (t) => {
  const { tools, handlers } = await resolveRequestTools({
    mcp: [{ client: server('A', [], true) }, { client: server('B', ['read-resource']) }]
  })
  t.alike(
    tools.map(({ name }) => name),
    ['list_resources_1', 'read_resource_1', 'read-resource']
  )
  t.alike(await handlers.get('read-resource')?.({}), { ranOn: 'B' })
})

test('resource tools step aside for a local tool of the same name', async (t) => {
  const params = {
    tools: [localTool({ name: 'list_resources' })],
    mcp: [{ client: server('A', [], true), deferLoading: true }]
  }
  const { tools, handlers } = await resolveRequestTools(params)
  const names = ['list_resources_1', 'read_resource_1', 'list_resources']
  t.alike(
    tools.map(({ name }) => name),
    names
  )
  t.alike(await handlers.get('list_resources')?.({}), { ranOn: 'local' })
  const source = await resolveToolSearchSource(params)
  t.alike(
    source.tools?.map(({ name }) => name),
    names,
    'the search source uses the same names'
  )
})
