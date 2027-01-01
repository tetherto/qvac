import { mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { z } from 'zod'
import type { McpClient, Tool } from '@qvac/inference/surface'

type SentRequest = { type: string; tools?: Tool[]; prompts?: { tools?: Tool[] }[] }

let called = ''
let sent: SentRequest | undefined
mock.module('@/client/rpc/rpc-client', {
  namedExports: {
    stream: async function* (request: SentRequest) {
      sent = request
      const events = [
        { type: 'toolCall', seq: 0, call: { id: 'c', name: called, arguments: {} } },
        { type: 'completionDone', seq: 1 }
      ]
      yield request.type === 'completionStream'
        ? { type: 'completionStream', done: true, events }
        : {
            type: 'batchCompletionStream',
            done: true,
            ids: ['p'],
            events: events.map((event) => ({ id: 'p', event }))
          }
    }
  }
})
const { completion } = await import('@/client/api/completion-stream')
const { batchCompletion } = await import('@/client/api/batch-completion')
const { executeToolSearch } = await import('@qvac/inference/surface')
const { resolveToolSearchSource } = await import('@/utils/request-tools')

function server(id: string, resources = false): McpClient {
  return {
    listTools: async () => ({
      tools: [{ name: 'send', description: id, inputSchema: { type: 'object' } }]
    }),
    callTool: async () => ({ ranOn: id }),
    ...(resources && {
      listResources: async () => ({ resources: [] }),
      readResource: async () => ({ contents: [{ ranOn: id }] })
    })
  }
}

const local = {
  name: 'send',
  description: 'local',
  parameters: z.object({}),
  handler: async () => ({ ranOn: 'local' })
}
const history = [{ role: 'user', content: 'hi' }]

type Params = Pick<Parameters<typeof completion>[0], 'tools' | 'mcp'>

const RUNNERS = {
  completion: async (params: Params) => {
    const final = await completion({ modelId: 'm', history, stream: true, ...params }).final
    return { final, tools: sent?.tools }
  },
  batchCompletion: async (params: Params) => {
    const run = batchCompletion({ modelId: 'm', prompts: [{ id: 'p', history, ...params }] })
    return { final: await run.byId('p').final, tools: sent?.prompts?.[0]?.tools }
  }
}

for (const [name, run] of Object.entries(RUNNERS)) {
  const cases: [string, Params, string][] = [
    [
      'two deferred servers',
      {
        mcp: [
          { client: server('A'), deferLoading: true },
          { client: server('B'), deferLoading: true }
        ]
      },
      'A'
    ],
    [
      'a deferred server before an always-loaded one',
      { mcp: [{ client: server('A'), deferLoading: true }, { client: server('B') }] },
      'B'
    ],
    [
      'an always-loaded local tool and a deferred server',
      { tools: [local], mcp: [{ client: server('A'), deferLoading: true }] },
      'local'
    ]
  ]
  for (const [title, params, owner] of cases) {
    test(`${name}: ${title} that share a name run the declared tool`, async () => {
      called = 'send'
      const { final, tools } = await run(params)
      assert.deepEqual(
        tools?.map((tool) => tool.description),
        [owner]
      )
      assert.deepEqual(await final.toolCalls[0]?.invoke?.(), { ranOn: owner })
    })
  }

  test(`${name}: each resource server is read through its own tool`, async () => {
    for (const [group, id] of [
      ['github', 'A'],
      ['docs', 'B']
    ]) {
      called = `${group}_read_resource`
      const { final } = await run({
        mcp: [
          { client: server('A', true), deferLoading: true, group: 'github' },
          { client: server('B', true), deferLoading: true, group: 'docs' }
        ]
      })
      assert.deepEqual(await final.toolCalls[0]?.invoke?.(), { ranOn: id })
    }
  })
}

test('a search loads resource tools under the names completion sends', async () => {
  const params = {
    mcp: [
      { client: server('A', true), deferLoading: true, group: 'github' },
      { client: server('B', true), deferLoading: true, group: 'docs' }
    ]
  }
  await RUNNERS.completion(params)
  const source = await resolveToolSearchSource(params)
  const result = JSON.parse(executeToolSearch(source, { query: 'docs_list_resources' }, [])) as {
    tool_search: { loaded: string[] }
  }
  assert.deepEqual(result.tool_search.loaded, ['docs_list_resources'])
  assert.ok(sent?.tools?.some((tool) => tool.name === 'docs_list_resources'))
})
