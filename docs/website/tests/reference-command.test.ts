import { existsSync, readFileSync } from 'node:fs'
import * as path from 'node:path'
import { expect, it } from 'vitest'
import { run } from '../scripts/build-reference'
import { checkout, command, temporary } from './surface-helpers'

/** The packages of the fixtures are not in this project: only their values are data. */
it('builds the reference of another package, with no change in a script', async () => {
  const root = checkout()
  const surfaces = temporary()
  const out = temporary()
  expect((await command(root, surfaces, '--package', 'rpc')).code).toBe(0)
  const result = run(['--versions', path.join(root, 'versions'), '--surfaces', surfaces, '--out', out, '--package', 'rpc'])
  expect(result.stderr).toBe('')
  expect(result.code).toBe(0)
  expect(result.stdout).toContain('1 with a page of their own, because nothing says what they are equal to\n    kotlin/class:RpcEngines.reopen')
  for (const language of ['typescript', 'python', 'kotlin', 'swift']) expect(existsSync(path.join(out, 'rpc/api/cards/open', `${language}.md`))).toBe(true)
  expect(readFileSync(path.join(out, 'rpc/api/report.txt'), 'utf-8')).toContain('with no description')
}, 60_000)

it('says which surface is missing, and how to build it', () => {
  const root = checkout()
  const result = run(['--versions', path.join(root, 'versions'), '--surfaces', temporary(), '--out', temporary(), '--package', 'kit'])
  expect(result).toMatchObject({ code: 1, stderr: expect.stringContaining('npm run docs:surface -- --package kit') })
})

it('offers only the packages that have a reference', () => {
  const root = checkout()
  expect(run(['--versions', path.join(root, 'versions'), '--package', 'other'])).toMatchObject({ code: 2, stderr: expect.stringContaining('There are: kit, rpc, tool') })
})

it('builds every package whose surface is there, and no other', async () => {
  const root = checkout()
  const surfaces = temporary()
  const out = temporary()
  expect((await command(root, surfaces, '--package', 'rpc')).code).toBe(0)
  expect(run(['--versions', path.join(root, 'versions'), '--surfaces', surfaces, '--out', out, '--built'])).toMatchObject({ code: 0, stdout: expect.stringContaining('@demo/rpc') })
  expect(existsSync(path.join(out, 'kit'))).toBe(false)
}, 60_000)
