import { beforeAll, describe, expect, it } from 'vitest'
import { find } from '../scripts/surface/ids'
import { build, checkout, command, edit, signatures, symbol, temporary, type Built } from './surface-helpers'

let tool: Built
beforeAll(async () => {
  tool = await build(checkout(), 'tool', 'commands')
})

describe('a command line of Commander', () => {
  it('has its commands, without running one and without what is hidden', () => {
    expect(tool.symbols.map(({ id }) => id)).toEqual(['command:serve', 'command:serve old', 'command:store', 'command:store list', 'command:store remove'])
    expect(symbol(tool, 'command:store')).toMatchObject({ call: 'tool store', members: ['command:store list', 'command:store remove'] })
    expect(symbol(tool, 'command:store list').isDefault).toBe(true)
    expect(tool.text).not.toContain('Internal.')
  })

  it('has the arguments and the options of each one', () => {
    expect(signatures(symbol(tool, 'command:serve'))).toEqual([
      '(file: string, extras?: (string)[], port?: string = 8080, origin?: (string)[], no-cache?: boolean, mode: "fast" | "safe") => void',
    ])
    expect(signatures(symbol(tool, 'command:store remove'))).toEqual(['(kind: "all" | "one") => void'])
    expect(find(tool.index, 'command:serve#--port')?.node).toMatchObject({ in: 'option', flags: '-p, --port <number>', description: 'The port.' })
  })

  it('says when a command is deprecated', () => {
    expect(symbol(tool, 'command:serve old').deprecated).toMatchObject({ replacement: 'serve' })
  })

  it('stops with 2 when the entry starts no command line', async () => {
    const root = checkout()
    edit(root, 'packages/tool/src/index.ts', 'program.parse()', '')
    expect(await command(root, temporary(), '--package', 'tool', '--entry', 'commands')).toMatchObject({ code: 2, stderr: expect.stringContaining('does not start a command line') })
  })
})
