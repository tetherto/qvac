import { beforeAll, describe, expect, it } from 'vitest'
import { checkout, command, edit, temporary } from './surface-helpers'

const SOURCE = 'packages/kit/src/index.ts'
let before: string
let root: string
beforeAll(async () => {
  root = checkout()
  before = temporary()
  expect((await command(root, before, '--package', 'kit')).code).toBe(0)
}, 60_000)

/** What the report of a pull request lists, after a change. */
async function gaps(change: (root: string) => void): Promise<string[]> {
  const own = checkout()
  change(own)
  const { code, stdout, stderr } = await command(own, temporary(), '--package', 'kit', '--before', before, '--json')
  expect(code, stderr).toBe(0)
  return (JSON.parse(stdout) as { gaps: { id: string; source?: { file: string } }[] }[]).flatMap((item) => item.gaps.map(({ id, source }) => `${id} ${source?.file}`))
}

describe('what a pull request leaves with no description', () => {
  it('has a new function, its parameters and its file', async () => {
    const found = await gaps((own) => edit(own, SOURCE, '/** Closes a session. */', 'export function added(speed: number): number {\n  return speed\n}\n\n/** Closes a session. */'))
    expect(found).toEqual([`fn:added ${SOURCE}`, `fn:added.speed ${SOURCE}`])
  }, 30_000)

  it('has the parameters of a function that changes, and nothing of the ones that do not', async () => {
    const found = await gaps((own) => edit(own, SOURCE, 'export function close(id: string)', 'export function close(id: number)'))
    expect(found).toEqual([`fn:close.id ${SOURCE}`])
  }, 30_000)

  it('is empty when no public fact changes, also when the lines move', async () => {
    expect(await gaps((own) => edit(own, SOURCE, '/** Closes a session. */', '// A note.\n\n/** Closes a session. */'))).toEqual([])
  }, 30_000)

  it('never fails the command, and is in the summary of the job', async () => {
    const own = checkout()
    edit(own, SOURCE, 'export function close(id: string)', 'export function close(id: number)')
    const { code, stdout } = await command(own, temporary(), '--package', 'kit', '--before', before)
    expect(code).toBe(0)
    expect(stdout).toContain('New or changed here, with no description:\n    fn:close.id')
  }, 30_000)
})
