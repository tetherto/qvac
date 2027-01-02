import { describe, expect, it } from 'vitest'
import { startsOf } from '../scripts/reference/starts'
import type { Surface } from '../scripts/surface/ir'
import { agentMap } from '../src/lib/agent-map'

const line = (version: string) => ({ version }) as never
const TOOLS = { package: '@demo/tools', path: '/tools', lines: [line('v1.3')], former: [{ path: '/front', versions: ['v1.3', 'v1.2', 'v1.1'] }] }
const FRONT = { package: '@demo/front', path: '/front', lines: [], forwards: [{ package: '@demo/tools', command: 'front tools' }] }
const STARTS = { commands: ['front tools', 'tools'], endpoints: ['/own/', '/v1/'] }

describe('what an agent has, and where it is documented', () => {
  const map = agentMap([TOOLS, FRONT], () => STARTS)

  it('says how the commands and the endpoints of a package start', () => {
    expect(map).toContain('- A command that starts with `front tools` or `tools`: `@demo/tools`, in /tools/llms.txt')
    expect(map).toContain('- An HTTP endpoint that starts with `/own/` or `/v1/`: `@demo/tools`, in /tools/llms.txt')
  })

  it('says where the commands that another package had are, and which versions are published', () => {
    expect(map).toContain('- `@demo/front` v1.3 and earlier: its commands are now in `@demo/tools`, in /tools/llms.txt. Of those versions, the documentation has only v1.3')
    expect(agentMap([{ ...TOOLS, lines: [line('v1.4')] }, FRONT], () => STARTS).at(-1)).toContain('The documentation of those versions is not published')
  })

  it('says what the values say, for a version with no generated reference', () => {
    expect(agentMap([TOOLS, FRONT], () => undefined)[0]).toBe('- A command that starts with `front tools`: `@demo/tools`, in /tools/llms.txt')
  })

  it('says nothing of a package with no published version', () => {
    expect(agentMap([FRONT], () => STARTS)).toEqual([])
  })
})

it('the starts come from the surfaces, each one once', () => {
  const symbol = (kind: string, name: string, call?: string) => ({ id: name, kind, name, exported: true, ...(call && { call }) })
  const surface = { symbols: [symbol('command', 'serve', 'tools serve'), symbol('command', 'serve old', 'tools serve old'), symbol('endpoint', 'GET /v1/models'), symbol('endpoint', 'POST /v1/models/{id}'), symbol('endpoint', 'GET /own/v1/state'), symbol('endpoint', 'GET /health')] } as unknown as Surface
  expect(startsOf([surface], [{ package: '@demo/front', command: 'front tools' }])).toEqual({ commands: ['front tools', 'tools'], endpoints: ['/health', '/own/', '/v1/'] })
})
